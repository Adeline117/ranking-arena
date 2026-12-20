import type { Job } from 'bullmq'
import type { SourceRow } from '@/lib/ingest/core/types'
import type { TierJobData } from '../../queues'

const mockDbQuery = jest.fn()
const mockGetSourceBySlug = jest.fn()
const mockGetLatestPassedNativeCohort = jest.fn()
const mockPublishDerivedLeaderboardSnapshot = jest.fn()
const mockRpcAvailable = jest.fn()
const mockReportRpcMissing = jest.fn()

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: () => ({ query: (...args: unknown[]) => mockDbQuery(...args) }),
}))
jest.mock('@/lib/ingest/sources', () => ({
  getSourceBySlug: (...args: unknown[]) => mockGetSourceBySlug(...args),
}))
jest.mock('@/lib/ingest/native-cohort', () => ({
  NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS: 72 * 3600,
  getLatestPassedNativeCohort: (...args: unknown[]) => mockGetLatestPassedNativeCohort(...args),
}))
const mockEnqueueProfileCoverageBackfill = jest.fn()
jest.mock('../../coverage-backfill', () => ({
  enqueueProfileCoverageBackfill: (...args: unknown[]) =>
    mockEnqueueProfileCoverageBackfill(...args),
}))
jest.mock('@/lib/ingest/serving/publish', () => {
  class DerivedLeaderboardEvidenceError extends Error {
    readonly code: string
    constructor(snapshotId: number, cause: { code?: string; message: string }) {
      super(`[publish] derived evidence for snapshot ${snapshotId} refused: ${cause.message}`)
      this.code = cause.code ?? ''
    }
  }
  return {
    DerivedLeaderboardEvidenceError,
    derivedLeaderboardEvidenceRpcAvailable: (...args: unknown[]) => mockRpcAvailable(...args),
    reportDerivedLeaderboardEvidenceRpcMissing: (...args: unknown[]) =>
      mockReportRpcMissing(...args),
    publishDerivedLeaderboardSnapshot: (...args: unknown[]) =>
      mockPublishDerivedLeaderboardSnapshot(...args),
  }
})

import {
  DERIVED_COUNT_BASELINE_GENERATION,
  DERIVED_EXCHANGE_MDD_RAW_KEY,
  DERIVED_MIN_FRESH_COVERAGE_PCT,
  processDeriveBoards as processDeriveBoardsInRegion,
} from '../derive-boards'
import { DerivedLeaderboardEvidenceError } from '@/lib/ingest/serving/publish'
import { createConsumedRegionContext } from '../../consumed-region-context'

const processDeriveBoards = (job: Parameters<typeof processDeriveBoardsInRegion>[0]) =>
  processDeriveBoardsInRegion(job, createConsumedRegionContext('local', 'local'))

const BOARD_AT = '2026-11-28 12:00:00.123456+00'

const src = {
  id: 34,
  slug: 'okx_futures',
  adapter_slug: 'okx',
  status: 'active',
  currency: 'USDT',
  timeframes_native: [90],
  timeframes_derived: [7],
  deep_profile_topn: 300,
  fetch_region: 'local',
  meta: { derived_board_sort: 'roi' },
} as SourceRow

const job = {
  id: 'repeat:derive:okx_futures:1784678400000',
  timestamp: 1_784_678_400_000,
  data: { sourceSlug: src.slug },
} as unknown as Job<TierJobData>

function cohortTraders(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    exchange_trader_id: `okx-${index + 1}`,
    meta: null,
    headline_rois: { '90': 100 - index },
  }))
}

interface StatsOverrides {
  roi?: string | null
  pnl?: string | null
  win_rate?: string | null
  mdd?: string | null
  evidence_attempt_seq?: number | null
  evidence_metrics?: string[] | null
  evidence_fresh?: boolean
}

function statsRow(index: number, overrides: StatsOverrides = {}) {
  return {
    trader_id: index + 1,
    exchange_trader_id: `okx-${index + 1}`,
    nickname: `Trader ${index + 1}`,
    avatar_url_origin: null,
    wallet_address: null,
    trader_kind: 'human' as const,
    bot_strategy: null,
    roi: String(1_000 - index),
    pnl: String(10_000 - index),
    win_rate: '55',
    mdd: null as string | null,
    as_of: '2026-11-28T11:00:00.000Z',
    evidence_attempt_seq: 5_000 + index,
    evidence_metrics: ['pnl', 'roi'],
    evidence_fresh: true,
    ...overrides,
  }
}

function statsRows(count: number, overrides: (index: number) => StatsOverrides = () => ({})) {
  return Array.from({ length: count }, (_, index) => statsRow(index, overrides(index)))
}

function arrange(
  eligibleCount: number,
  rows: ReturnType<typeof statsRows>,
  {
    cohortInBound = 1,
    registeredTimeframes = [7],
  }: { cohortInBound?: number; registeredTimeframes?: number[] } = {}
): void {
  mockGetLatestPassedNativeCohort.mockResolvedValue({
    traders: cohortTraders(eligibleCount),
    nativeTimeframes: [90],
    foundTimeframes: [90],
    missingTimeframes: [],
    snapshotScrapedAt: { '90': '2026-11-28 10:00:00+00' },
    snapshotIds: { '90': 1001 },
  })
  mockDbQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM arena.profile_capture_contracts')) {
      return { rows: registeredTimeframes.map((timeframe) => ({ timeframe })) }
    }
    if (sql.includes('statement_timestamp()::text AS board_at')) {
      return { rows: [{ board_at: BOARD_AT, cohort_in_bound: cohortInBound }] }
    }
    if (sql.includes('FROM arena.trader_stats')) return { rows }
    throw new Error(`unexpected SQL: ${sql}`)
  })
}

function publishInput() {
  return mockPublishDerivedLeaderboardSnapshot.mock.calls[0][0]
}

describe('derived-board deterministic eligibility, evidence and coverage gate', () => {
  let consoleError: jest.SpyInstance
  let consoleLog: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    mockGetSourceBySlug.mockResolvedValue(src)
    mockRpcAvailable.mockResolvedValue(true)
    mockEnqueueProfileCoverageBackfill.mockResolvedValue(true)
    mockPublishDerivedLeaderboardSnapshot.mockResolvedValue({
      snapshotId: 44,
      published: true,
      verdict: { passed: true, baselineUsed: 300, deviationPct: 10 },
      derivedEvidence: { status: 'recorded', replayed: false, entryCount: 270, eligibleCount: 300 },
    })
  })

  afterEach(() => {
    consoleError.mockRestore()
    consoleLog.mockRestore()
  })

  it('rejects a moved source before reading its cohort or publishing', async () => {
    mockGetSourceBySlug.mockResolvedValue({ ...src, fetch_region: 'vps_sg' })

    await expect(processDeriveBoards(job)).rejects.toThrow(
      'belongs to vps_sg, not consumed queue region local'
    )
    expect(mockGetLatestPassedNativeCohort).not.toHaveBeenCalled()
    expect(mockDbQuery).not.toHaveBeenCalled()
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
  })

  it('publishes at the 90% proven boundary with the evidence chain', async () => {
    arrange(300, statsRows(270))

    await expect(processDeriveBoards(job)).resolves.toEqual([
      { timeframe: 7, actualCount: 270, passed: true, snapshotId: 44, evidence: 'recorded' },
    ])

    expect(mockGetLatestPassedNativeCohort).toHaveBeenCalledWith(src)

    const [contractSql, contractParams] = mockDbQuery.mock.calls[0]
    expect(String(contractSql)).toContain('FROM arena.profile_capture_contracts')
    expect(contractParams).toEqual([
      src.id,
      'okx_futures-profile-capture@1',
      expect.stringMatching(/^[0-9a-f]{64}$/),
      'roi',
      [7],
    ])

    const [clockSql, clockParams] = mockDbQuery.mock.calls[1]
    expect(String(clockSql)).toContain('statement_timestamp()::text AS board_at')
    expect(clockParams).toEqual([[1001], 72 * 3600])

    const [statsSql, statsParams] = mockDbQuery.mock.calls[2]
    expect(String(statsSql)).toContain('t.id = ANY($2::bigint[])')
    expect(String(statsSql)).toContain('s.profile_evidence_attempt_seq AS evidence_attempt_seq')
    expect(String(statsSql)).toContain('s.profile_evidence_metrics AS evidence_metrics')
    expect(String(statsSql)).toContain('s.mdd::text')
    // The RPC's freshness rule, against the same board time used as scraped_at.
    expect(String(statsSql)).toContain(
      "a.recorded_started_at > $4::timestamptz - $5::numeric * interval '1 hour'"
    )
    expect(String(statsSql)).toContain('o.recorded_completed_at <= $4::timestamptz')
    expect(String(statsSql)).toContain("o.terminal_state = 'complete'")
    expect(statsParams).toEqual([src.id, cohortTraders(300).map((row) => row.id), 7, BOARD_AT, 48])

    const input = publishInput()
    expect(input).toEqual(
      expect.objectContaining({
        src,
        timeframe: 7,
        expectedCountOverride: 300,
        countBaselineGeneration: DERIVED_COUNT_BASELINE_GENERATION,
        observationCycleId: `derive:${src.slug}:${job.id}:${job.timestamp}`,
        scrapedAt: BOARD_AT,
      })
    )
    expect(input).not.toHaveProperty('rawObjectId')
    expect(input).not.toHaveProperty('isDerived')
    expect(input.rows).toHaveLength(270)
    expect(input.evidence.cohortSnapshotIds).toEqual([1001])
    expect(input.evidence.sortMetric).toBe('roi')
    expect(input.evidence.entries.size).toBe(270)
    expect(input.evidence.entries.get('okx-1')).toEqual({
      traderId: 1,
      profileAttemptSeq: 5_000,
      metrics: ['pnl', 'roi'],
    })
    expect(DERIVED_MIN_FRESH_COVERAGE_PCT).toBe(90)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('NULLs every unproven headline (win_rate is not attested for these sources)', async () => {
    arrange(
      3,
      statsRows(3, (index) => (index === 2 ? { pnl: null, evidence_metrics: ['roi'] } : {}))
    )

    await processDeriveBoards(job)

    const { rows, evidence } = publishInput()
    expect(rows.map((row: { headlineWinRate: number | null }) => row.headlineWinRate)).toEqual([
      null,
      null,
      null,
    ])
    expect(rows[0]).toEqual(
      expect.objectContaining({ headlineRoi: 1_000, headlinePnl: 10_000, rank: 1 })
    )
    expect(rows[2]).toEqual(expect.objectContaining({ headlineRoi: 998, headlinePnl: null }))
    expect(evidence.entries.get('okx-3').metrics).toEqual(['roi'])
    // A proven win_rate (a future contract) is kept.
    jest.clearAllMocks()
    mockRpcAvailable.mockResolvedValue(true)
    mockPublishDerivedLeaderboardSnapshot.mockResolvedValue({
      snapshotId: 45,
      published: true,
      verdict: { passed: true, baselineUsed: 1, deviationPct: 0 },
      derivedEvidence: { status: 'recorded', replayed: false, entryCount: 1, eligibleCount: 1 },
    })
    arrange(
      1,
      statsRows(1, () => ({ evidence_metrics: ['pnl', 'roi', 'win_rate'] }))
    )
    await processDeriveBoards(job)
    expect(publishInput().rows[0].headlineWinRate).toBe(55)
    expect(publishInput().evidence.entries.get('okx-1').metrics).toEqual(['pnl', 'roi', 'win_rate'])
  })

  it('ranks only proven rows and re-ranks densely without the unproven ones', async () => {
    arrange(
      5,
      statsRows(5, (index) => {
        if (index === 0) return { evidence_attempt_seq: null, evidence_metrics: null }
        if (index === 1) return { evidence_metrics: ['pnl'] } // sort metric unproven
        if (index === 2) return { evidence_metrics: ['roi'] } // non-NULL pnl unproven
        if (index === 3) return { evidence_fresh: false } // capture outside max age
        return {}
      }),
      { cohortInBound: 1 }
    )

    // 1/5 proven = 20% < 90%: fails closed and names both counts.
    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'P0 coverage gate okx_futures 7d: proven=1/5 (fresh=5) (20.0%, required>=90%); keeping last good'
      )
    )
    // #1185: a held window asks for one profile coverage backfill of the source.
    expect(mockEnqueueProfileCoverageBackfill).toHaveBeenCalledTimes(1)
    expect(mockEnqueueProfileCoverageBackfill).toHaveBeenCalledWith(src)
  })

  it('a published window requests no coverage backfill (#1185)', async () => {
    arrange(1, statsRows(1))

    await expect(processDeriveBoards(job)).resolves.toHaveLength(1)
    expect(mockEnqueueProfileCoverageBackfill).not.toHaveBeenCalled()
  })

  it('a held window still returns when the coverage backfill cannot be enqueued (#1185)', async () => {
    arrange(
      5,
      statsRows(5, () => ({ evidence_attempt_seq: null, evidence_metrics: null })),
      { cohortInBound: 1 }
    )
    mockEnqueueProfileCoverageBackfill.mockResolvedValue(false)

    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(mockEnqueueProfileCoverageBackfill).toHaveBeenCalledTimes(1)
    expect(consoleLog).not.toHaveBeenCalledWith(
      expect.stringContaining('requested a profile coverage backfill')
    )
  })

  it('counts coverage on proven rows only', async () => {
    // 300 fresh rows, 269 proven: fresh coverage would pass, proven fails.
    arrange(
      300,
      statsRows(300, (index) => (index >= 269 ? { evidence_fresh: false } : {}))
    )

    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('proven=269/300 (fresh=300) (89.7%, required>=90%)')
    )

    jest.clearAllMocks()
    mockRpcAvailable.mockResolvedValue(true)
    mockPublishDerivedLeaderboardSnapshot.mockResolvedValue({
      snapshotId: 46,
      published: true,
      verdict: { passed: true, baselineUsed: 300, deviationPct: 10 },
      derivedEvidence: { status: 'recorded', replayed: false, entryCount: 270, eligibleCount: 300 },
    })
    arrange(
      300,
      statsRows(300, (index) => (index % 10 === 9 ? { evidence_fresh: false } : {}))
    )
    await processDeriveBoards(job)
    const { rows } = publishInput()
    expect(rows).toHaveLength(270)
    expect(rows.map((row: { rank: number }) => row.rank)).toEqual(
      Array.from({ length: 270 }, (_, i) => i + 1)
    )
    expect(
      rows.some((row: { exchangeTraderId: string }) => row.exchangeTraderId === 'okx-10')
    ).toBe(false)
  })

  it('fails closed when a cohort board left the 72 h bound at board time', async () => {
    arrange(300, statsRows(300), { cohortInBound: 0 })

    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('native cohort [1001] left the 72 h bound; keeping last good')
    )
  })

  it('logs and keeps the last good board when the RPC refuses (publish rolled back)', async () => {
    arrange(300, statsRows(300))
    mockPublishDerivedLeaderboardSnapshot.mockRejectedValue(
      new DerivedLeaderboardEvidenceError(44, {
        code: '22023',
        message: 'derived evidence cohort snapshot(s) 1001 are not trust-bound',
      } as never)
    )

    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'P0 evidence refused okx_futures 7d (300 rows, code=22023): [publish] derived evidence ' +
          'for snapshot 44 refused: derived evidence cohort snapshot(s) 1001 are not trust-bound; ' +
          'rolled back, keeping last good'
      )
    )
  })

  it('propagates any other publish failure', async () => {
    arrange(300, statsRows(300))
    mockPublishDerivedLeaderboardSnapshot.mockRejectedValue(new Error('connection lost'))

    await expect(processDeriveBoards(job)).rejects.toThrow('connection lost')
  })

  it('falls back to the pre-#616 board when the RPC is not deployed', async () => {
    mockRpcAvailable.mockResolvedValue(false)
    mockPublishDerivedLeaderboardSnapshot.mockResolvedValue({
      snapshotId: 47,
      published: true,
      verdict: { passed: true, baselineUsed: 300, deviationPct: 10 },
    })
    // No row is proven, yet the legacy board ranks every fresh row as today.
    arrange(
      300,
      statsRows(300, () => ({ evidence_attempt_seq: null, evidence_metrics: null }))
    )

    await expect(processDeriveBoards(job)).resolves.toEqual([
      { timeframe: 7, actualCount: 300, passed: true, snapshotId: 47, evidence: 'rpc_missing' },
    ])
    expect(mockReportRpcMissing).toHaveBeenCalledWith('okx_futures derive-boards')
    const input = publishInput()
    expect(input.evidence).toBeNull()
    expect(input.rows).toHaveLength(300)
    expect(input.rows[0]).toEqual(
      expect.objectContaining({ headlineRoi: 1_000, headlinePnl: 10_000, headlineWinRate: 55 })
    )
    expect(input.rows[0].raw).toEqual({
      derived: true,
      derived_sort: 'roi',
      stats_as_of: '2026-11-28T11:00:00.000Z',
    })
  })

  describe('per-source profile capture contract gate', () => {
    const legacyPublished = {
      snapshotId: 48,
      published: true,
      verdict: { passed: true, baselineUsed: 300, deviationPct: 0 },
    }

    function expectLegacyBoard(slug: string, windows: string) {
      const input = publishInput()
      expect(input.evidence).toBeNull()
      expect(input.rows).toHaveLength(300)
      expect(input.rows[0]).toEqual(
        expect.objectContaining({ headlineRoi: 1_000, headlinePnl: 10_000, headlineWinRate: 55 })
      )
      expect(consoleLog).toHaveBeenCalledWith(
        `[derive-boards] ${slug} [${windows}]: unproven-legacy (no profile capture contract for roi)`
      )
      expect(
        consoleLog.mock.calls.filter(([line]) => String(line).includes('unproven-legacy'))
      ).toHaveLength(1)
    }

    it('keeps the legacy board for a source with no code contract (hyperliquid)', async () => {
      const hyperliquid = {
        ...src,
        id: 20,
        slug: 'hyperliquid',
        adapter_slug: 'hyperliquid',
      } as SourceRow
      mockGetSourceBySlug.mockResolvedValue(hyperliquid)
      mockPublishDerivedLeaderboardSnapshot.mockResolvedValue(legacyPublished)
      // Nothing is proven; the board still ranks every fresh row as today.
      arrange(
        300,
        statsRows(300, () => ({ evidence_attempt_seq: null, evidence_metrics: null }))
      )

      await expect(
        processDeriveBoards({ ...job, data: { sourceSlug: 'hyperliquid' } } as never)
      ).resolves.toEqual([
        {
          timeframe: 7,
          actualCount: 300,
          passed: true,
          snapshotId: 48,
          evidence: 'unproven_legacy',
        },
      ])
      expectLegacyBoard('hyperliquid', '7d')
      // No registry lookup, no RPC probe, no missing-RPC report.
      expect(
        mockDbQuery.mock.calls.some(([sql]) => String(sql).includes('profile_capture_contracts'))
      ).toBe(false)
      expect(mockRpcAvailable).not.toHaveBeenCalled()
      expect(mockReportRpcMissing).not.toHaveBeenCalled()
    })

    it('keeps the legacy board while the code contract is not registered in the database', async () => {
      mockPublishDerivedLeaderboardSnapshot.mockResolvedValue(legacyPublished)
      arrange(300, statsRows(300), { registeredTimeframes: [] })

      await expect(processDeriveBoards(job)).resolves.toEqual([
        {
          timeframe: 7,
          actualCount: 300,
          passed: true,
          snapshotId: 48,
          evidence: 'unproven_legacy',
        },
      ])
      expectLegacyBoard('okx_futures', '7d')
      expect(mockRpcAvailable).not.toHaveBeenCalled()
    })

    it('keeps the legacy board when the contract does not attest the sort metric', async () => {
      mockGetSourceBySlug.mockResolvedValue({ ...src, meta: { derived_board_sort: 'win_rate' } })
      mockPublishDerivedLeaderboardSnapshot.mockResolvedValue(legacyPublished)
      arrange(300, statsRows(300))

      await expect(processDeriveBoards(job)).resolves.toEqual([
        {
          timeframe: 7,
          actualCount: 300,
          passed: true,
          snapshotId: 48,
          evidence: 'unproven_legacy',
        },
      ])
      expect(publishInput().evidence).toBeNull()
      expect(consoleLog).toHaveBeenCalledWith(
        '[derive-boards] okx_futures [7d]: unproven-legacy (no profile capture contract for win_rate)'
      )
      expect(mockRpcAvailable).not.toHaveBeenCalled()
    })

    it('gates each derived window separately', async () => {
      mockGetSourceBySlug.mockResolvedValue({ ...src, timeframes_derived: [7, 30] })
      mockPublishDerivedLeaderboardSnapshot
        .mockResolvedValueOnce({
          snapshotId: 49,
          published: true,
          verdict: { passed: true, baselineUsed: 300, deviationPct: 0 },
          derivedEvidence: {
            status: 'recorded',
            replayed: false,
            entryCount: 300,
            eligibleCount: 300,
          },
        })
        .mockResolvedValueOnce(legacyPublished)
      // Only 7D is registered: 7D proven + recorded, 30D legacy.
      arrange(300, statsRows(300), { registeredTimeframes: [7] })

      await expect(processDeriveBoards(job)).resolves.toEqual([
        { timeframe: 7, actualCount: 300, passed: true, snapshotId: 49, evidence: 'recorded' },
        {
          timeframe: 30,
          actualCount: 300,
          passed: true,
          snapshotId: 48,
          evidence: 'unproven_legacy',
        },
      ])
      const [week, month] = mockPublishDerivedLeaderboardSnapshot.mock.calls.map(([input]) => input)
      expect(week.evidence).not.toBeNull()
      expect(week.rows[0].headlineWinRate).toBeNull()
      expect(month.evidence).toBeNull()
      expect(month.rows[0].headlineWinRate).toBe(55)
      expect(mockRpcAvailable).toHaveBeenCalledTimes(1)
    })
  })

  it('legacy fallback keeps the fresh-coverage gate', async () => {
    mockRpcAvailable.mockResolvedValue(false)
    arrange(300, statsRows(269))

    await expect(processDeriveBoards(job)).resolves.toEqual([])
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'P0 coverage gate okx_futures 7d: fresh=269/300 (89.7%, required>=90%); keeping last good'
      )
    )
  })

  it('fails closed when no latest passed native board can establish eligibility', async () => {
    arrange(0, [])

    await expect(processDeriveBoards(job)).resolves.toEqual([])

    expect(mockDbQuery).not.toHaveBeenCalled()
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'no eligible traders from latest PASSED native board; keeping last good'
      )
    )
  })

  it('fails closed when one declared native timeframe has no PASSED snapshot', async () => {
    const hyperliquid = {
      ...src,
      id: 20,
      slug: 'hyperliquid',
      adapter_slug: 'hyperliquid',
      currency: 'USDC',
      timeframes_native: [7, 30],
      timeframes_derived: [90],
      deep_profile_topn: 500,
    } as SourceRow
    mockGetSourceBySlug.mockResolvedValue(hyperliquid)
    mockGetLatestPassedNativeCohort.mockResolvedValue({
      traders: cohortTraders(500),
      nativeTimeframes: [7, 30],
      foundTimeframes: [7],
      missingTimeframes: [30],
      snapshotScrapedAt: {},
      snapshotIds: { '7': 700 },
    })

    await expect(
      processDeriveBoards({ ...job, data: { sourceSlug: hyperliquid.slug } })
    ).resolves.toEqual([])

    expect(mockDbQuery).not.toHaveBeenCalled()
    expect(mockPublishDerivedLeaderboardSnapshot).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        'missing latest PASSED native board(s) [30d]; required=[7d,30d]; keeping last good'
      )
    )
  })

  describe('MEXC exchange drawdown at its 100% cap (#1671)', () => {
    const mexc = {
      ...src,
      id: 7,
      slug: 'mexc_futures',
      adapter_slug: 'mexc',
      timeframes_native: [7],
      timeframes_derived: [30, 90],
    } as SourceRow
    // Trader 1 at the exchange's 100%, trader 2 just below, the rest without one.
    const mdds = (index: number): StatsOverrides => ({
      mdd: index === 0 ? '100' : index === 1 ? '99.99' : null,
    })

    it('writes the key only at 100% or more, in both windows (evidence mode)', async () => {
      mockGetSourceBySlug.mockResolvedValue(mexc)
      arrange(300, statsRows(300, mdds), { registeredTimeframes: [30, 90] })

      const results = await processDeriveBoards({ ...job, data: { sourceSlug: mexc.slug } })
      expect(results.map((result) => [result.timeframe, result.evidence])).toEqual([
        [30, 'recorded'],
        [90, 'recorded'],
      ])
      expect(mockPublishDerivedLeaderboardSnapshot).toHaveBeenCalledTimes(2)
      for (const [input] of mockPublishDerivedLeaderboardSnapshot.mock.calls) {
        expect(input.rows[0].raw).toEqual({
          derived: true,
          derived_sort: 'roi',
          stats_as_of: '2026-11-28T11:00:00.000Z',
          profile_attempt_seq: 5_000,
          [DERIVED_EXCHANGE_MDD_RAW_KEY]: 100,
        })
        expect(input.rows[1].raw).not.toHaveProperty(DERIVED_EXCHANGE_MDD_RAW_KEY)
        expect(input.rows[2].raw).not.toHaveProperty(DERIVED_EXCHANGE_MDD_RAW_KEY)
        expect(input.rows[0].raw).not.toHaveProperty('mdd')
        // Display only: the evidence entry and the headlines are unchanged.
        expect(input.evidence.entries.get('okx-1')).toEqual({
          traderId: 1,
          profileAttemptSeq: 5_000,
          metrics: ['pnl', 'roi'],
        })
        expect(input.rows[0]).not.toHaveProperty('headlineMdd')
      }
      expect(DERIVED_EXCHANGE_MDD_RAW_KEY).toBe('exchange_mdd_pct')
    })

    it('writes it on the legacy board too (RPC not deployed)', async () => {
      mockGetSourceBySlug.mockResolvedValue(mexc)
      mockRpcAvailable.mockResolvedValue(false)
      arrange(300, statsRows(300, mdds), { registeredTimeframes: [30, 90] })

      await processDeriveBoards({ ...job, data: { sourceSlug: mexc.slug } })
      const input = publishInput()
      expect(input.evidence).toBeNull()
      expect(input.rows[0].raw).toEqual({
        derived: true,
        derived_sort: 'roi',
        stats_as_of: '2026-11-28T11:00:00.000Z',
        [DERIVED_EXCHANGE_MDD_RAW_KEY]: 100,
      })
      expect(input.rows[1].raw).not.toHaveProperty(DERIVED_EXCHANGE_MDD_RAW_KEY)
    })

    it('never writes it for another source (okx, bitget bots keep their exact raw)', async () => {
      for (const slug of ['okx_futures', 'bitget_bots']) {
        jest.clearAllMocks()
        mockRpcAvailable.mockResolvedValue(true)
        mockPublishDerivedLeaderboardSnapshot.mockResolvedValue({
          snapshotId: 44,
          published: true,
          verdict: { passed: true, baselineUsed: 300, deviationPct: 10 },
        })
        mockGetSourceBySlug.mockResolvedValue({ ...src, slug } as SourceRow)
        arrange(
          300,
          statsRows(300, () => ({ mdd: '100' }))
        )

        await processDeriveBoards({ ...job, data: { sourceSlug: slug } })
        for (const row of publishInput().rows) {
          expect(row.raw).not.toHaveProperty(DERIVED_EXCHANGE_MDD_RAW_KEY)
        }
      }
    })
  })
})
