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
  readHostDisk,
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
