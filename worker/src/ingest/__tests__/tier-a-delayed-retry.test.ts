import {
  scheduleTierARetry,
  tierARetryConfig,
  TIER_A_RETRY_DEFAULT_DELAY_MS,
  type FailedTierAJob,
  type TierARetryConfig,
} from '../tier-a-delayed-retry'

const NOW = 1_800_000_000_000
const CONFIG: TierARetryConfig = { enabled: true, delayMs: 30 * 60_000, maxRetries: 3 }
const DB_TIMEOUT = new Error('timeout exceeded when trying to connect')

interface FakeJob {
  state: string
  getState(): Promise<string>
  remove(): Promise<void>
}

/** In-memory queue with BullMQ's add-by-id dedup and one Tier-A scheduler. */
function fakeQueue(schedulerNext: number | null = NOW + 5 * 3600_000) {
  const jobs = new Map<string, FakeJob>()
  const added: Array<{ name: string; data: unknown; opts: Record<string, unknown> }> = []
  const queue = {
    add: jest.fn(async (name: string, data: unknown, opts: Record<string, unknown>) => {
      const id = String(opts.jobId)
      const existing = jobs.get(id)
      if (existing) return existing
      const job: FakeJob = {
        state: 'delayed',
        getState: async () => job.state,
        remove: async () => {
          jobs.delete(id)
        },
      }
      jobs.set(id, job)
      added.push({ name, data, opts })
      return job
    }),
    getJobScheduler: jest.fn(async (id: string) =>
      schedulerNext === null || id !== 'tiera:bingx' ? undefined : { next: schedulerNext }
    ),
  }
  return { queue, jobs, added }
}

function failedJob(overrides: Partial<FailedTierAJob> = {}): FailedTierAJob {
  return {
    name: 'tiera:leaderboard',
    id: 'repeat:tiera:bingx:1799999000000',
    data: { sourceSlug: 'bingx' },
    opts: { priority: 1 },
    finishedOn: NOW,
    ...overrides,
  }
}

describe('scheduleTierARetry', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('re-runs a transient failure once, delayed, at the failed job priority', async () => {
    const { queue, added } = fakeQueue()
    const outcome = await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })

    expect(outcome).toEqual({
      scheduled: true,
      jobId: 'tiera-retry-bingx-1',
      delayMs: CONFIG.delayMs,
      classes: ['transient'],
    })
    expect(added).toEqual([
      {
        name: 'tiera:leaderboard',
        data: { sourceSlug: 'bingx', tierARetry: 1 },
        opts: {
          priority: 1,
          jobId: 'tiera-retry-bingx-1',
          delay: CONFIG.delayMs,
          removeOnComplete: true,
          removeOnFail: { age: 3600 },
        },
      },
    ])
  })

  it('re-runs a board shift caught by the trust gate', async () => {
    const { queue, added } = fakeQueue()
    const error = new AggregateError(
      [
        new Error('[tier-a] bingx 90d failed', {
          cause: new Error(
            'acquisition trust gate FAILED: acquisition=complete, population=unknown, ' +
              'source_run=1, exhaustion=[duplicate rows 4 > declared 0]'
          ),
        }),
      ],
      '[tier-a] bingx: 1/3 native windows failed (90d); 2 succeeded'
    )
    const outcome = await scheduleTierARetry(queue, failedJob(), error, {
      config: CONFIG,
      now: NOW,
    })
    expect(outcome).toMatchObject({ scheduled: true, classes: ['board_shift'] })
    expect(added).toHaveLength(1)
  })

  it.each([
    ['count gate', new Error('count check FAILED: actual=1 baseline=2')],
    ['403 block', new Error('[ingest] blocked upstream (403): https://example.test')],
    ['parser failure', new TypeError('[tier-a] captured parser page is not bound')],
  ])('does not re-run a %s', async (_label, error) => {
    const { queue, added } = fakeQueue()
    const outcome = await scheduleTierARetry(queue, failedJob(), error, {
      config: CONFIG,
      now: NOW,
    })
    expect(outcome).toMatchObject({ scheduled: false, reason: 'not_retryable' })
    expect(added).toHaveLength(0)
  })

  it('waits for the last BullMQ attempt before scheduling anything', async () => {
    const { queue, added } = fakeQueue()
    const outcome = await scheduleTierARetry(
      queue,
      failedJob({ finishedOn: undefined }),
      DB_TIMEOUT,
      { config: CONFIG, now: NOW }
    )
    expect(outcome).toEqual({ scheduled: false, reason: 'attempts_left' })
    expect(added).toHaveLength(0)
  })

  it('treats a stalled-limit failure as final', async () => {
    const { queue } = fakeQueue()
    const outcome = await scheduleTierARetry(
      queue,
      failedJob({ finishedOn: undefined }),
      new Error('job stalled more than allowable limit'),
      { config: CONFIG, now: NOW }
    )
    expect(outcome).toMatchObject({ scheduled: true, jobId: 'tiera-retry-bingx-1' })
  })

  it('a second failure while a re-run is pending adds nothing', async () => {
    const { queue, added, jobs } = fakeQueue()
    await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, { config: CONFIG, now: NOW })
    // e.g. a revive kick for the same source fails while the re-run waits
    await scheduleTierARetry(
      queue,
      failedJob({ id: 'revive-kick-tiera-bingx', opts: { priority: 1 } }),
      DB_TIMEOUT,
      { config: CONFIG, now: NOW + 60_000 }
    )
    expect(added).toHaveLength(1)
    expect([...jobs.keys()]).toEqual(['tiera-retry-bingx-1'])
  })

  it('replaces a finished job left under the id', async () => {
    const { queue, added, jobs } = fakeQueue()
    await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, { config: CONFIG, now: NOW })
    jobs.get('tiera-retry-bingx-1')!.state = 'failed'
    await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, { config: CONFIG, now: NOW })
    expect(added).toHaveLength(2)
    expect(jobs.get('tiera-retry-bingx-1')!.state).toBe('delayed')
  })

  it('caps re-runs per cadence window and resets on a scheduler-fired job', async () => {
    const { queue, added } = fakeQueue()
    for (const n of [1, 2]) {
      const outcome = await scheduleTierARetry(
        queue,
        failedJob({ id: `tiera-retry-bingx-${n}`, data: { sourceSlug: 'bingx', tierARetry: n } }),
        DB_TIMEOUT,
        { config: CONFIG, now: NOW }
      )
      expect(outcome).toMatchObject({ scheduled: true, jobId: `tiera-retry-bingx-${n + 1}` })
    }
    const capped = await scheduleTierARetry(
      queue,
      failedJob({ id: 'tiera-retry-bingx-3', data: { sourceSlug: 'bingx', tierARetry: 3 } }),
      DB_TIMEOUT,
      { config: CONFIG, now: NOW }
    )
    expect(capped).toMatchObject({ scheduled: false, reason: 'cap_reached' })
    expect(added.map((job) => (job.data as { tierARetry: number }).tierARetry)).toEqual([2, 3])

    // the next scheduler tick carries no tierARetry: the count starts over
    const fresh = await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })
    expect(fresh).toMatchObject({ scheduled: true, jobId: 'tiera-retry-bingx-1' })
  })

  it('keeps the lane: the re-run goes to the queue the job failed on', async () => {
    const bulk = fakeQueue()
    const fast = fakeQueue()
    await scheduleTierARetry(fast.queue, failedJob(), DB_TIMEOUT, { config: CONFIG, now: NOW })
    expect(fast.added).toHaveLength(1)
    expect(bulk.added).toHaveLength(0)
    expect(fast.queue.getJobScheduler).toHaveBeenCalledWith('tiera:bingx')
  })

  it('keeps the priority of the failed job and never raises it', async () => {
    const { queue, added } = fakeQueue()
    await scheduleTierARetry(queue, failedJob({ opts: { priority: 2 } }), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })
    expect(added[0].opts.priority).toBe(2)

    const other = fakeQueue()
    await scheduleTierARetry(other.queue, failedJob({ opts: {} }), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })
    expect(other.added[0].opts.priority).toBe(1)
  })

  it('does not re-run when the next scheduler tick comes before the delay', async () => {
    const { queue, added } = fakeQueue(NOW + 20 * 60_000)
    const outcome = await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })
    expect(outcome).toMatchObject({ scheduled: false, reason: 'next_tick_sooner' })
    expect(added).toHaveLength(0)
  })

  it('does not re-run a source whose scheduler is gone (disabled or moved lane)', async () => {
    const { queue, added } = fakeQueue(null)
    const outcome = await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, {
      config: CONFIG,
      now: NOW,
    })
    expect(outcome).toMatchObject({ scheduled: false, reason: 'not_scheduled' })
    expect(added).toHaveLength(0)
  })

  it('ignores other tiers, missing sources and a disabled switch', async () => {
    const { queue, added } = fakeQueue()
    expect(
      await scheduleTierARetry(queue, failedJob({ name: 'tierb:profiles' }), DB_TIMEOUT, {
        config: CONFIG,
      })
    ).toEqual({ scheduled: false, reason: 'not_tier_a' })
    expect(
      await scheduleTierARetry(queue, failedJob({ data: {} }), DB_TIMEOUT, { config: CONFIG })
    ).toEqual({ scheduled: false, reason: 'no_source' })
    expect(
      await scheduleTierARetry(queue, failedJob(), DB_TIMEOUT, {
        config: { ...CONFIG, enabled: false },
      })
    ).toEqual({ scheduled: false, reason: 'disabled' })
    expect(added).toHaveLength(0)
  })
})

describe('tierARetryConfig', () => {
  it('defaults to a 30 min delay and 3 re-runs, enabled', () => {
    expect(tierARetryConfig({})).toEqual({
      enabled: true,
      delayMs: TIER_A_RETRY_DEFAULT_DELAY_MS,
      maxRetries: 3,
    })
  })

  it('reads overrides and ignores invalid values', () => {
    expect(
      tierARetryConfig({
        TIER_A_RETRY_ENABLED: '0',
        TIER_A_RETRY_DELAY_MS: '600000',
        TIER_A_RETRY_MAX: 'x',
      })
    ).toEqual({ enabled: false, delayMs: 600_000, maxRetries: 3 })
  })
})
