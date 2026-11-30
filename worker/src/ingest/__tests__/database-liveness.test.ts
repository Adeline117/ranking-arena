/**
 * @jest-environment node
 */
import type IORedis from 'ioredis'
import {
  checkPostmasterRestartOnce,
  createDatabaseLivenessWatch,
  DB_POSTMASTER_START_KEY,
  DB_UNREACHABLE_SLUG,
  recordPostmasterStart,
  startDatabaseLivenessWatch,
} from '../database-liveness'

const T0 = Date.parse('2026-11-30T10:00:00.000Z')
const RESTART_1 = Date.parse('2026-11-30T16:11:26.000Z')
const RESTART_2 = Date.parse('2026-11-30T16:29:43.000Z')

function fakeRedis(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial))
  const redis = {
    store,
    getset: jest.fn(async (key: string, value: string) => {
      const previous = store.get(key) ?? null
      store.set(key, value)
      return previous
    }),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value)
      return 'OK'
    }),
    del: jest.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  }
  return redis as typeof redis & IORedis
}

describe('recordPostmasterStart', () => {
  it('records the first value seen as a baseline without paging', async () => {
    const redis = fakeRedis()
    const send = jest.fn(async () => undefined)
    await expect(recordPostmasterStart(redis, T0, send)).resolves.toBe('baseline')
    expect(send).not.toHaveBeenCalled()
    expect(redis.store.get(DB_POSTMASTER_START_KEY)).toBe(String(T0))
  })

  it('stays quiet while the start time is unchanged', async () => {
    const redis = fakeRedis({ [DB_POSTMASTER_START_KEY]: String(T0) })
    const send = jest.fn(async () => undefined)
    await expect(recordPostmasterStart(redis, T0, send)).resolves.toBe('unchanged')
    expect(send).not.toHaveBeenCalled()
  })

  it('pages each restart under its own key so back-to-back crashes are not muted', async () => {
    const redis = fakeRedis({ [DB_POSTMASTER_START_KEY]: String(T0) })
    const send = jest.fn(async () => undefined)
    await expect(recordPostmasterStart(redis, RESTART_1, send)).resolves.toBe('restarted')
    await expect(recordPostmasterStart(redis, RESTART_2, send)).resolves.toBe('restarted')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenNthCalledWith(
      1,
      redis,
      expect.objectContaining({
        sourceSlug: 'framework:db-restarted:2026-11-30T16:11:26.000Z',
        tier: 'A',
        page: true,
        message: expect.stringContaining('2026-11-30T10:00:00.000Z'),
      })
    )
    expect(send).toHaveBeenNthCalledWith(
      2,
      redis,
      expect.objectContaining({ sourceSlug: 'framework:db-restarted:2026-11-30T16:29:43.000Z' })
    )
  })

  it('does not page a stale reading older than the recorded start, and restores the newer one', async () => {
    const redis = fakeRedis({ [DB_POSTMASTER_START_KEY]: String(RESTART_1) })
    const send = jest.fn(async () => undefined)
    await expect(recordPostmasterStart(redis, T0, send)).resolves.toBe('unchanged')
    expect(send).not.toHaveBeenCalled()
    expect(redis.store.get(DB_POSTMASTER_START_KEY)).toBe(String(RESTART_1))
  })
})

describe('createDatabaseLivenessWatch', () => {
  const unreachable = () => Promise.reject(new Error('connect ETIMEDOUT'))

  it('does not page below the consecutive-failure threshold', async () => {
    const redis = fakeRedis()
    const send = jest.fn(async () => undefined)
    const tick = createDatabaseLivenessWatch({
      redis,
      probe: unreachable,
      send,
      failureThreshold: 3,
      log: () => undefined,
    })
    await expect(tick()).resolves.toMatchObject({ state: 'failing', consecutiveFailures: 1 })
    await expect(tick()).resolves.toMatchObject({ state: 'failing', consecutiveFailures: 2 })
    expect(send).not.toHaveBeenCalled()
  })

  it('pages when the threshold of consecutive failures is reached', async () => {
    const redis = fakeRedis()
    const send = jest.fn(async () => undefined)
    const tick = createDatabaseLivenessWatch({
      redis,
      probe: unreachable,
      send,
      failureThreshold: 3,
      now: () => T0,
      log: () => undefined,
    })
    await tick()
    await tick()
    await expect(tick()).resolves.toMatchObject({ state: 'unreachable', consecutiveFailures: 3 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      redis,
      expect.objectContaining({
        sourceSlug: DB_UNREACHABLE_SLUG,
        tier: 'A',
        page: true,
        message: expect.stringContaining('connect ETIMEDOUT'),
      })
    )
  })

  it('a success in between resets the count: interleaved blips never page', async () => {
    const redis = fakeRedis()
    const send = jest.fn(async () => undefined)
    const results = [false, false, true, false, false, true]
    const tick = createDatabaseLivenessWatch({
      redis,
      probe: () => (results.shift() ? Promise.resolve(T0) : unreachable()),
      send,
      failureThreshold: 3,
      log: () => undefined,
    })
    for (let i = 0; i < 6; i++) await tick()
    expect(send).not.toHaveBeenCalled()
  })

  it('on recovery clears the page cooldown and notes it in the digest only', async () => {
    const redis = fakeRedis({ 'arena:ingest:page-cooldown:framework:db-unreachable:A': 'claim' })
    const send = jest.fn(async () => undefined)
    let up = false
    const tick = createDatabaseLivenessWatch({
      redis,
      probe: () => (up ? Promise.resolve(T0) : unreachable()),
      send,
      failureThreshold: 2,
      now: () => T0,
      log: () => undefined,
    })
    await tick()
    await tick()
    up = true
    await expect(tick()).resolves.toMatchObject({ state: 'ok', recoveredAfterFailures: 2 })
    expect(redis.store.has('arena:ingest:page-cooldown:framework:db-unreachable:A')).toBe(false)
    expect(send).toHaveBeenLastCalledWith(
      redis,
      expect.objectContaining({ sourceSlug: 'framework:db-recovered', tier: 'maint' })
    )
    expect(send.mock.calls.at(-1)?.[1]).not.toHaveProperty('page', true)
  })

  it('a healthy probe with an unchanged start time sends nothing', async () => {
    const redis = fakeRedis({ [DB_POSTMASTER_START_KEY]: String(T0) })
    const send = jest.fn(async () => undefined)
    const tick = createDatabaseLivenessWatch({ redis, probe: async () => T0, send })
    await expect(tick()).resolves.toEqual({
      state: 'ok',
      consecutiveFailures: 0,
      restart: 'unchanged',
      recoveredAfterFailures: undefined,
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('a healthy probe after a restart pages the restart', async () => {
    const redis = fakeRedis({ [DB_POSTMASTER_START_KEY]: String(T0) })
    const send = jest.fn(async () => undefined)
    const tick = createDatabaseLivenessWatch({ redis, probe: async () => RESTART_1, send })
    await expect(tick()).resolves.toMatchObject({ state: 'ok', restart: 'restarted' })
    expect(send).toHaveBeenCalledWith(
      redis,
      expect.objectContaining({ sourceSlug: expect.stringMatching(/^framework:db-restarted:/) })
    )
  })
})

describe('startDatabaseLivenessWatch', () => {
  afterEach(() => jest.useRealTimers())

  it('logs a failed tick instead of throwing, and keeps ticking', async () => {
    jest.useFakeTimers()
    const redis = fakeRedis()
    const logs: string[] = []
    const send = jest.fn(async () => {
      throw new Error('no channel')
    })
    const timer = startDatabaseLivenessWatch({
      redis,
      probe: () => Promise.reject(new Error('down')),
      send,
      failureThreshold: 1,
      intervalMs: 1000,
      log: (message) => logs.push(message),
    })
    await jest.advanceTimersByTimeAsync(2500)
    clearInterval(timer)
    expect(send).toHaveBeenCalledTimes(2)
    expect(logs.filter((line) => line.includes('watch tick failed'))).toHaveLength(2)
  })
})
