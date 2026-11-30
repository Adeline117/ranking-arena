/**
 * @jest-environment node
 */
import type IORedis from 'ioredis'
import {
  alertHostDisk,
  classifyHostDisk,
  formatHostDisk,
  HOST_DISK_CRITICAL_BYTES,
  HOST_DISK_WARN_BYTES,
  queueHostDiskDigestLine,
  readHostDisk,
  reportHostDisk,
  type HostDiskReading,
} from '../host-disk'

const GIB = 1024 ** 3
const reading = (freeGiB: number): HostDiskReading => ({
  host: 'mini',
  path: '/Users/op',
  freeBytes: freeGiB * GIB,
  totalBytes: 228 * GIB,
})
const redis = {} as IORedis

describe('classifyHostDisk', () => {
  it('uses 15 GiB for warning and 10 GiB (the deploy gate) for critical', () => {
    expect(classifyHostDisk(HOST_DISK_WARN_BYTES)).toBe('ok')
    expect(classifyHostDisk(HOST_DISK_WARN_BYTES - 1)).toBe('warning')
    expect(classifyHostDisk(HOST_DISK_CRITICAL_BYTES)).toBe('warning')
    expect(classifyHostDisk(HOST_DISK_CRITICAL_BYTES - 1)).toBe('critical')
  })
})

describe('alertHostDisk', () => {
  it('sends nothing with 15 GiB or more free', async () => {
    const send = jest.fn(async () => undefined)
    await expect(alertHostDisk(redis, reading(40), send)).resolves.toBe('ok')
    await expect(alertHostDisk(redis, reading(15), send)).resolves.toBe('ok')
    expect(send).not.toHaveBeenCalled()
  })

  it('pages a warning below 15 GiB', async () => {
    const send = jest.fn(async () => undefined)
    await expect(alertHostDisk(redis, reading(12), send)).resolves.toBe('warning')
    expect(send).toHaveBeenCalledWith(
      redis,
      expect.objectContaining({
        sourceSlug: 'framework:host-disk-low:mini',
        page: true,
        message: expect.stringMatching(/^\[警告\].*12\.0 GiB/),
      })
    )
  })

  it('pages a critical alert under its own key below 10 GiB', async () => {
    const send = jest.fn(async () => undefined)
    await expect(alertHostDisk(redis, reading(6.5), send)).resolves.toBe('critical')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      redis,
      expect.objectContaining({
        sourceSlug: 'framework:host-disk-critical:mini',
        page: true,
        message: expect.stringMatching(/^\[严重\].*6\.5 GiB/),
      })
    )
  })
})

describe('readHostDisk', () => {
  it('reads real free and total bytes for a path', async () => {
    const result = await readHostDisk(process.cwd())
    expect(result.freeBytes).toBeGreaterThan(0)
    expect(result.totalBytes).toBeGreaterThanOrEqual(result.freeBytes)
    expect(formatHostDisk(result)).toContain('GiB')
  })
})

describe('reportHostDisk (freshness sentinel)', () => {
  it('logs the figure and stays quiet when there is room', async () => {
    const send = jest.fn(async () => undefined)
    const logs: string[] = []
    await expect(
      reportHostDisk(redis, { read: async () => reading(40), send, log: (m) => logs.push(m) })
    ).resolves.toEqual({ level: 'ok', freeGiB: 40 })
    expect(send).not.toHaveBeenCalled()
    expect(logs[0]).toContain('40.0 GiB')
  })

  it('pages when free space is under the threshold', async () => {
    const send = jest.fn(async () => undefined)
    await expect(
      reportHostDisk(redis, { read: async () => reading(9), send, log: () => undefined })
    ).resolves.toEqual({ level: 'critical', freeGiB: 9 })
    expect(send).toHaveBeenCalledWith(
      redis,
      expect.objectContaining({ sourceSlug: 'framework:host-disk-critical:mini', page: true })
    )
  })

  it('a failed read returns null without paging or throwing', async () => {
    const send = jest.fn(async () => undefined)
    await expect(
      reportHostDisk(redis, {
        read: async () => {
          throw new Error('EACCES')
        },
        send,
        log: () => undefined,
      })
    ).resolves.toBeNull()
    expect(send).not.toHaveBeenCalled()
  })
})

describe('queueHostDiskDigestLine (daily digest)', () => {
  it('always queues one digest-only line with the free space', async () => {
    const send = jest.fn(async () => undefined)
    await queueHostDiskDigestLine(redis, { read: async () => reading(40), send })
    expect(send).toHaveBeenCalledWith(redis, {
      sourceSlug: 'framework:host-disk',
      phase: 0,
      tier: 'maint',
      message: '主机 mini 磁盘剩余 40.0 GiB / 共 228.0 GiB（/Users/op）',
    })
  })

  it('marks a low reading in the line, still without paging', async () => {
    const send = jest.fn(async () => undefined)
    await queueHostDiskDigestLine(redis, { read: async () => reading(12), send })
    const sent = (send.mock.calls[0] as unknown[])[1] as Record<string, unknown>
    expect(sent.message).toContain('警告：低于 15 GiB')
    expect(sent).not.toHaveProperty('page')
  })

  it('reports a failed read in the digest instead of dropping it', async () => {
    const send = jest.fn(async () => undefined)
    await queueHostDiskDigestLine(redis, {
      read: async () => {
        throw new Error('EIO')
      },
      send,
    })
    expect((send.mock.calls[0] as unknown[])[1]).toMatchObject({
      message: expect.stringContaining('读取失败：EIO'),
    })
  })
})
