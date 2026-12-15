const mockQueueAdd = jest.fn()
const mockGetRegionQueue = jest.fn((_region: string) => ({
  add: (...args: unknown[]) => mockQueueAdd(...args),
}))

jest.mock('../queues', () => ({
  getRegionQueue: (region: string) => mockGetRegionQueue(region),
  INGEST_JOB: { TIER_B: 'tierb:profiles', DERIVE_BOARDS: 'derive:boards' },
}))

import {
  PROFILE_COVERAGE_BACKFILL_STALE_MS,
  enqueueDeriveAfterCoverageBackfill,
  enqueueProfileCoverageBackfill,
  profileCoverageBackfillJobId,
} from '../coverage-backfill'

const src = { slug: 'bitget_bots_futures', fetch_region: 'local' }

describe('profile coverage backfill (#1185)', () => {
  let consoleWarn: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()
    consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => consoleWarn.mockRestore())

  it('enqueues one flagged tier-B job per source, at the scheduled tier-B priority', async () => {
    mockQueueAdd.mockResolvedValue(undefined)

    await expect(enqueueProfileCoverageBackfill(src)).resolves.toBe(true)

    expect(mockGetRegionQueue).toHaveBeenCalledWith('local')
    expect(mockQueueAdd).toHaveBeenCalledTimes(1)
    expect(mockQueueAdd).toHaveBeenCalledWith(
      'tierb:profiles',
      { sourceSlug: 'bitget_bots_futures', coverageBackfill: true },
      {
        priority: 6,
        jobId: 'tierb-coverage-bitget_bots_futures',
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      }
    )
  })

  it('uses one job id per source, so a waiting or running backfill absorbs the next request', () => {
    expect(profileCoverageBackfillJobId('okx_futures')).toBe('tierb-coverage-okx_futures')
    expect(profileCoverageBackfillJobId('okx_futures')).toBe(
      profileCoverageBackfillJobId('okx_futures')
    )
    expect(profileCoverageBackfillJobId('okx_spot')).not.toBe(
      profileCoverageBackfillJobId('okx_futures')
    )
  })

  it('never throws: a failed enqueue is logged and reported as false', async () => {
    mockQueueAdd.mockRejectedValue(new Error('redis down'))

    await expect(enqueueProfileCoverageBackfill(src)).resolves.toBe(false)
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('bitget_bots_futures: profile coverage backfill enqueue failed'),
      'redis down'
    )
  })

  it('re-crawls a member only past 36 h: below the 48 h derived bound, above any half cadence', () => {
    expect(PROFILE_COVERAGE_BACKFILL_STALE_MS).toBe(36 * 3_600_000)
  })

  it('asks for one derive per source after a backfill, at the scheduled derive priority', async () => {
    mockQueueAdd.mockResolvedValue(undefined)

    await expect(enqueueDeriveAfterCoverageBackfill(src)).resolves.toBe(true)

    expect(mockQueueAdd).toHaveBeenCalledWith(
      'derive:boards',
      { sourceSlug: 'bitget_bots_futures' },
      {
        priority: 2,
        jobId: 'derive-after-coverage-bitget_bots_futures',
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      }
    )
  })

  it('a failed derive request is logged and reported as false', async () => {
    mockQueueAdd.mockRejectedValue(new Error('redis down'))

    await expect(enqueueDeriveAfterCoverageBackfill(src)).resolves.toBe(false)
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('derive after coverage backfill enqueue failed'),
      'redis down'
    )
  })
})
