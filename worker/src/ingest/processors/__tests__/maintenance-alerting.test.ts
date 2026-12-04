/**
 * @jest-environment node
 */
import type { Job } from 'bullmq'

const alertMock = jest.fn()
const ensurePartitionsMock = jest.fn()
const okStep = jest.fn(async () => 0)
const rawRetentionMock = jest.fn()
const trustRetentionMock = jest.fn()

jest.mock('../../../connection', () => ({ getConnection: () => ({}) }))
jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: () => ({ query: async () => ({ rowCount: 0 }) }),
}))
jest.mock('@/lib/ingest/raw', () => ({ cleanupRawObjects: () => okStep() }))
jest.mock('@/lib/ingest/raw-retention', () => ({
  runRawRetention: () => rawRetentionMock(),
}))
jest.mock('@/lib/ingest/serving/series', () => ({
  ensurePartitions: () => ensurePartitionsMock(),
  downsampleOldSeries: () => okStep(),
  downsampleSnapshotEntries: () => okStep(),
  pruneLeaderboardSnapshots: () => okStep(),
  pruneLongTailHistories: () => okStep(),
  retainTrustEvidence: () => trustRetentionMock(),
}))
jest.mock('@/lib/ingest/serving/trader-lifecycle-refresh', () => ({
  refreshTraderLifecycle: async () => ({ status: 'not_installed' }),
}))
jest.mock('@/lib/ingest/alerting', () => ({
  alert: (...args: unknown[]) => alertMock(...args),
}))

import { processMaintenance } from '../maintenance'

const job = {} as Job

beforeEach(() => {
  alertMock.mockReset().mockResolvedValue(undefined)
  ensurePartitionsMock.mockReset()
  okStep.mockClear()
  rawRetentionMock.mockReset().mockImplementation(() => okStep())
  trustRetentionMock.mockReset().mockImplementation(() => okStep())
  jest.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => jest.restoreAllMocks())

describe('maintenance alerting', () => {
  it('pages when partition maintenance fails and still runs the other steps', async () => {
    ensurePartitionsMock.mockRejectedValue(new Error('no month partition'))
    const report = await processMaintenance(job)
    expect(report.partitions).toBe('ERROR: no month partition')
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock.mock.calls[0][1]).toMatchObject({ tier: 'maint', page: true })
    expect(okStep).toHaveBeenCalledTimes(7)
  })

  it('keeps other step failures in the digest only', async () => {
    ensurePartitionsMock.mockResolvedValue(0)
    okStep.mockRejectedValueOnce(new Error('raw cleanup down'))
    await processMaintenance(job)
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock.mock.calls[0][1]).toMatchObject({ page: false })
  })

  it('reports a switched-off RAW retention step as disabled, without an alert', async () => {
    ensurePartitionsMock.mockResolvedValue(0)
    rawRetentionMock.mockResolvedValue('disabled')
    const report = await processMaintenance(job)
    expect(report.raw_retention).toBe('disabled')
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('reports a RAW retention run that stopped on a page timeout as a report, not an ERROR', async () => {
    ensurePartitionsMock.mockResolvedValue(0)
    rawRetentionMock.mockResolvedValue({ mode: 'count', stopped_on_timeout: true })
    const report = await processMaintenance(job)
    expect(report.raw_retention).toEqual({ mode: 'count', stopped_on_timeout: true })
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('fails the job after the remaining steps when the page reached no channel', async () => {
    ensurePartitionsMock.mockRejectedValue(new Error('no month partition'))
    const undelivered = new Error('page not delivered')
    alertMock.mockRejectedValueOnce(undelivered)
    await expect(processMaintenance(job)).rejects.toBe(undelivered)
    expect(okStep).toHaveBeenCalledTimes(7)
  })

  describe('retention throughput digest line (#750)', () => {
    const trustDelete = {
      mode: 'delete',
      run: {
        batches: 11,
        deleted_rows: 1_050_000,
        elapsed_ms: 1_130_400,
        stop_reason: 'drained',
        backlog_eligible_snapshots: 0,
        backlog_in_progress_purges: 0,
      },
    }
    const rawDelete = {
      mode: 'delete',
      pointer_gc_removed: 98_500,
      pointer_gc_batches: 197,
      gc_elapsed_ms: 600_100,
      gc_stopped_by: 'deadline',
      orphan_gc_removed: 1_000,
      census: { pointer_rows_estimate: 5_400_000, gc_queue_rows: 0 },
    }

    it('queues one non-paging digest line with what each delete loop did and what is left', async () => {
      ensurePartitionsMock.mockResolvedValue(0)
      trustRetentionMock.mockResolvedValue(trustDelete)
      rawRetentionMock.mockResolvedValue(rawDelete)
      await processMaintenance(job)
      expect(alertMock).toHaveBeenCalledTimes(1)
      const line = alertMock.mock.calls[0][1]
      expect(line).toMatchObject({ sourceSlug: 'framework:retention-throughput', tier: 'maint' })
      expect(line.page).toBeUndefined()
      expect(line.message).toBe(
        '保留删除吞吐（本次维护）：信任证据删 1050000 行 / 11 批 / 1130 秒，停止=drained，' +
          '待删快照 0，进行中 0；原始响应删 98500 个指针 / 197 批 / 600 秒，停止=deadline，' +
          '孤儿删 1000，指针表估计 5400000 行，GC 队列 0'
      )
    })

    it('stays silent when neither step ran in delete mode', async () => {
      ensurePartitionsMock.mockResolvedValue(0)
      trustRetentionMock.mockResolvedValue({ mode: 'count', run: trustDelete.run })
      rawRetentionMock.mockResolvedValue('disabled')
      await processMaintenance(job)
      expect(alertMock).not.toHaveBeenCalled()
    })

    it('does not fail the job when the digest line cannot be queued', async () => {
      ensurePartitionsMock.mockResolvedValue(0)
      trustRetentionMock.mockResolvedValue(trustDelete)
      alertMock.mockRejectedValueOnce(new Error('redis down'))
      jest.spyOn(console, 'error').mockImplementation(() => {})
      await expect(processMaintenance(job)).resolves.toMatchObject({
        trust_evidence_retention: trustDelete,
      })
    })
  })
})
