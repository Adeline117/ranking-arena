/**
 * 每日摘要里的来源总表：成功时在摘要之后单独发送；读取失败时进摘要、不吞掉。
 */
import type { Job } from 'bullmq'

const mockQuery = jest.fn()
const mockAlert = jest.fn()
const mockFlushDigest = jest.fn()
const mockSendReport = jest.fn()
const mockReadInventory = jest.fn()

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: jest.fn(() => ({ query: (...args: unknown[]) => mockQuery(...args) })),
}))
jest.mock('@/lib/ingest/alerting', () => ({
  alert: (...args: unknown[]) => mockAlert(...args),
  flushDigest: (...args: unknown[]) => mockFlushDigest(...args),
  sendReport: (...args: unknown[]) => mockSendReport(...args),
}))
jest.mock('@/lib/ingest/source-inventory-query', () => ({
  readSourceInventoryInputs: (...args: unknown[]) => mockReadInventory(...args),
}))
jest.mock('../../../connection', () => ({ getConnection: jest.fn(() => ({})) }))
jest.mock('../../probe-run-watch', () => ({ checkProbeRuns: jest.fn(async () => null) }))

import { processDailyDigest } from '../daily-digest'

const inactiveSource = {
  slug: 'coinex_futures',
  publicName: 'coinex',
  status: 'inactive',
  servingMode: 'shadow',
  traderKindScope: 'human',
  contractRegistered: true,
  legacyPlatformNullSentinel: false,
  nativeTimeframes: [7, 30, 90],
  derivedTimeframes: [],
  latestPasses: [],
  latestAttempts: [],
  published: {},
  isolations: {},
  expectedSeasons: [],
}

describe('processDailyDigest source inventory', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockQuery.mockResolvedValue({ rows: [] })
    mockAlert.mockResolvedValue(undefined)
    mockFlushDigest.mockResolvedValue(3)
    mockSendReport.mockResolvedValue('telegram')
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => jest.restoreAllMocks())

  it('queues the host free-space line (#725) before the digest flush', async () => {
    mockReadInventory.mockResolvedValue([inactiveSource])
    await processDailyDigest({} as Job)
    const diskCall = mockAlert.mock.calls.findIndex(
      (call) => (call[1] as { sourceSlug?: string }).sourceSlug === 'framework:host-disk'
    )
    expect(diskCall).toBeGreaterThanOrEqual(0)
    expect(mockAlert.mock.calls[diskCall][1]).toMatchObject({
      tier: 'maint',
      message: expect.stringMatching(/磁盘剩余 [0-9.]+ GiB/),
    })
    expect(mockAlert.mock.invocationCallOrder[diskCall]).toBeLessThan(
      mockFlushDigest.mock.invocationCallOrder[0]
    )
  })

  it('sends the inventory after the digest flush', async () => {
    mockReadInventory.mockResolvedValue([inactiveSource])
    const order: string[] = []
    mockFlushDigest.mockImplementation(async () => {
      order.push('flush')
      return 3
    })
    mockSendReport.mockImplementation(async () => {
      order.push('inventory')
      return 'telegram'
    })

    await expect(processDailyDigest({} as Job)).resolves.toEqual({
      flushed: 3,
      inventorySources: 1,
    })
    expect(order).toEqual(['flush', 'inventory'])
    const [text, title] = mockSendReport.mock.calls[0]
    expect(title).toBe('🗂 [ingest] 来源总表')
    expect(text).toContain('S4 coinex_futures（coinex） inactive/shadow/human 契约✓')
  })

  it('queues a digest line instead of swallowing a failed inventory read', async () => {
    mockReadInventory.mockRejectedValue(new Error('statement timeout'))

    await expect(processDailyDigest({} as Job)).resolves.toEqual({
      flushed: 3,
      inventorySources: null,
    })
    expect(mockSendReport).not.toHaveBeenCalled()
    expect(mockAlert).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        sourceSlug: 'framework:source-inventory',
        tier: 'maint',
        message: '来源总表生成失败：statement timeout',
      })
    )
    // the failure line is queued before the flush so it lands in today's digest
    expect(mockAlert.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      mockFlushDigest.mock.invocationCallOrder[0]
    )
  })

  it('fails the job when the inventory reaches no channel', async () => {
    mockReadInventory.mockResolvedValue([inactiveSource])
    mockSendReport.mockRejectedValue(new Error('not delivered'))
    await expect(processDailyDigest({} as Job)).rejects.toThrow('not delivered')
  })
})
