import type { PoolClient } from 'pg'
import type { ParsedLeaderboardRow, SourceRow } from '../../core/types'

const mockPrepareTrust = jest.fn()
const mockReconcileTrust = jest.fn()
const mockWriteTrust = jest.fn()
const mockFenceCommit = jest.fn()

jest.mock('../../db', () => ({
  getIngestPool: jest.fn(() => {
    throw new Error('trusted publisher baseline must not use the pool')
  }),
  ingestClientConnect: jest.fn(() => {
    throw new Error('trusted transaction body must not open a connection')
  }),
}))

jest.mock('../metric-trust-publish', () => ({
  snapshotLeaderboardTrustValue: (value: unknown) => JSON.parse(JSON.stringify(value)),
  fenceAttemptBoundLeaderboardPublicationCommit: (...args: unknown[]) => mockFenceCommit(...args),
  prepareLeaderboardMetricTrust: (...args: unknown[]) => mockPrepareTrust(...args),
  reconcileLeaderboardMetricTrust: (...args: unknown[]) => mockReconcileTrust(...args),
  writeLeaderboardMetricTrust: (...args: unknown[]) => mockWriteTrust(...args),
}))

import {
  publishAttemptBoundV4LeaderboardSnapshotInTransaction,
  publishTrustedLeaderboardSnapshotInTransaction,
} from '../publish'

const src = {
  id: 1,
  slug: 'binance_futures',
  adapter_slug: 'binance',
  currency: 'USDT',
  expected_count: 1,
  meta: {},
} as SourceRow

const row: ParsedLeaderboardRow = {
  exchangeTraderId: 'portfolio-1',
  rank: 1,
  nickname: 'One',
  avatarUrlOrigin: null,
  walletAddress: null,
  traderKind: 'human',
  botStrategy: null,
  headlineRoi: 10,
  headlinePnl: 100,
  headlineWinRate: null,
  headlineMetricSources: {
    roi: { fieldPath: 'data.list[].roi' },
    pnl: { fieldPath: 'data.list[].pnl' },
  },
  raw: {},
}

const prepared = {
  src: { ...src, meta: {} },
  timeframe: 30,
  rows: [
    {
      ...row,
      headlineMetricSources: {
        roi: { fieldPath: 'data.list[].roi' },
        pnl: { fieldPath: 'data.list[].pnl' },
      },
      raw: {},
    },
  ],
  sourceRunId: 'a'.repeat(64),
  artifacts: {
    sourcePayload: { id: 101, contentHash: 'b'.repeat(64), storagePath: 'source' },
    populationManifest: { id: 102, contentHash: 'a'.repeat(64), storagePath: 'manifest' },
  },
  manifest: {
    completed_at: '2026-07-21T10:00:03.000Z',
    data_contract: 'arena.ingest.leaderboard-acquisition-manifest@2',
    observation_cycle_id: 'tier-a:binance_futures:job-1:1784628000000',
  },
  sourceAsOf: '2026-07-21T10:00:01.000Z',
  windowStart: '2026-06-21T10:00:01.000Z',
  expectedFields: [{ maxFreshnessMs: 6 * 60 * 60 * 1000 }],
} as never

const preparedV3 = {
  ...prepared,
  manifest: {
    completed_at: '2026-07-21T10:00:03.000Z',
    data_contract: 'arena.ingest.leaderboard-acquisition-manifest@3',
    observation_cycle_id: 'tier-a:binance_futures:job-1:1784628000000',
    acquisition_attempt: {
      binding_contract: 'arena.ingest.leaderboard-acquisition-attempt-binding@1',
      attempt_id: '00000000-0000-4000-8000-000000000001',
      attempt_seq: 41,
    },
  },
} as never

async function emulateAttemptBoundCommitFence(
  client: PoolClient,
  attemptBoundPrepared: { src: SourceRow; timeframe: number }
): Promise<void> {
  await client.query(
    `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))`,
    [
      `arena.leaderboard-acquisition-source:${attemptBoundPrepared.src.id}:${attemptBoundPrepared.timeframe}`,
    ]
  )
  await client.query(
    `SELECT terminal.attempt_seq::text
       FROM arena.latest_terminal_leaderboard_acquisitions AS terminal`
  )
}

interface HarnessOptions {
  commitError?: Error
  rollbackError?: Error
  entryRowCount?: number
  databaseNow?: string
  latestPassedAt?: string
  traderRows?: Array<{ exchange_trader_id: string; id: number }>
  /** Successive results of the count-baseline reads (passing, then quorum). */
  observationReads?: unknown[][]
}

function clientHarness(options: HarnessOptions = {}) {
  const release = jest.fn()
  const query = jest.fn(async (sqlInput: unknown, _params?: unknown[]) => {
    const sql = String(sqlInput)
    if (
      sql.startsWith('BEGIN') ||
      sql.startsWith('SET LOCAL') ||
      sql.includes('pg_advisory_xact_lock') ||
      sql.includes('arena.latest_terminal_leaderboard_acquisitions')
    ) {
      return { rows: [], rowCount: 0 }
    }
    if (sql.includes('FROM arena.sources')) {
      return {
        rows: [{ fetch_region: 'local', id: src.id, slug: src.slug, status: 'active' }],
        rowCount: 1,
      }
    }
    if (sql.includes('statement_timestamp()::text AS database_now')) {
      return {
        rows: [
          {
            database_now: options.databaseNow ?? '2026-07-21T10:00:04.000Z',
            latest_scraped_at: options.latestPassedAt ?? null,
          },
        ],
        rowCount: 1,
      }
    }
    if (sql.includes('WITH observations AS')) {
      const rows = options.observationReads?.shift() ?? []
      return { rows, rowCount: rows.length }
    }
    if (sql.includes('INSERT INTO arena.leaderboard_snapshots')) {
      return {
        rows: [{ id: 77, scraped_at: '2026-07-21 10:00:03.000000+00' }],
        rowCount: 1,
      }
    }
    if (sql.includes('INSERT INTO arena.traders')) {
      const rows = options.traderRows ?? [{ id: 1_001, exchange_trader_id: row.exchangeTraderId }]
      return { rows, rowCount: rows.length }
    }
    if (sql.includes('INSERT INTO arena.leaderboard_entries')) {
      return { rows: [], rowCount: options.entryRowCount ?? 1 }
    }
    if (sql.includes('INSERT INTO arena.trader_stats')) return { rows: [], rowCount: 1 }
    if (sql === 'COMMIT') {
      if (options.commitError) throw options.commitError
      return { rows: [], rowCount: 0 }
    }
    if (sql === 'ROLLBACK') {
      if (options.rollbackError) throw options.rollbackError
      return { rows: [], rowCount: 0 }
    }
    throw new Error(`unexpected SQL: ${sql}`)
  })
  return { client: { query, release } as unknown as PoolClient, query, release }
}

function trustedInput() {
  return {
    src,
    timeframe: 30 as const,
    rows: [row],
    rejects: [],
    observationCycleId: 'tier-a:binance_futures:job-1:1784628000000',
    trust: {} as never,
  }
}

describe('atomic trusted leaderboard publication', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPrepareTrust.mockReturnValue(prepared)
    mockReconcileTrust.mockResolvedValue(null)
    mockFenceCommit.mockImplementation(emulateAttemptBoundCommitFence)
    mockWriteTrust.mockResolvedValue({
      sourceRunId: 'a'.repeat(64),
      observationsWritten: 2,
      artifactRefsWritten: 4,
    })
  })

  it('keeps the fenced v3 body query-only with source authority between its two locks', async () => {
    const harness = clientHarness()
    mockPrepareTrust.mockReturnValue(preparedV3)
    const sourceAuthorityGuard = jest.fn(async (transaction: PoolClient) => {
      await transaction.query(
        'SELECT source.id FROM arena.sources AS source WHERE source.id = $1::smallint FOR SHARE OF source',
        [src.id]
      )
    })

    await expect(
      publishTrustedLeaderboardSnapshotInTransaction(
        harness.client,
        trustedInput(),
        sourceAuthorityGuard
      )
    ).resolves.toEqual(
      expect.objectContaining({
        published: true,
        trust: expect.objectContaining({ replayed: false }),
      })
    )

    const statements = harness.query.mock.calls.map(([sql]) => String(sql))
    const publicationLockIndex = harness.query.mock.calls.findIndex(
      ([, params]) => (params as string[] | undefined)?.[0] === 'arena.publish-board-series:1'
    )
    const sourceAuthorityIndex = statements.findIndex((sql) => sql.includes('FROM arena.sources'))
    const baselineIndex = statements.findIndex((sql) => sql.includes('WITH observations AS'))
    const acquisitionLockIndex = harness.query.mock.calls.findIndex(
      ([, params]) =>
        (params as string[] | undefined)?.[0] === 'arena.leaderboard-acquisition-source:1:30'
    )
    const terminalCheckIndex = statements.findIndex((sql) =>
      sql.includes('arena.latest_terminal_leaderboard_acquisitions AS terminal')
    )
    expect(sourceAuthorityGuard).toHaveBeenCalledWith(harness.client)
    expect(publicationLockIndex).toBe(0)
    expect(sourceAuthorityIndex).toBe(publicationLockIndex + 1)
    expect(baselineIndex).toBeGreaterThan(sourceAuthorityIndex)
    expect(acquisitionLockIndex).toBeGreaterThan(baselineIndex)
    expect(terminalCheckIndex).toBe(acquisitionLockIndex + 1)
    expect(terminalCheckIndex).toBe(statements.length - 1)
    expect(statements.some((sql) => /^(?:BEGIN|COMMIT|ROLLBACK|SET)\b/i.test(sql.trim()))).toBe(
      false
    )
  })
})

describe('count gate exhaustion proof', () => {
  const exhaustedManifest = {
    ...(preparedV3 as { manifest: Record<string, unknown> }).manifest,
    capture_evidence_state: 'verified',
    caller_limited: false,
    safety_limited: false,
    termination_reason: 'reported_page_count_reached',
    source_pages: [],
    assessment: { acquisition_state: 'complete', population_state: 'verified' },
    completeness: { declaration: { completeness_mode: 'exhausted' } },
  }
  // No population block: it cannot carry the reported-total proof either
  // (see verifiedReportedTotalManifest below for one that does).
  const reportedTotalManifest = { ...exhaustedManifest, completeness: undefined }
  const withManifest = (manifest: Record<string, unknown>) =>
    ({ ...(preparedV3 as object), manifest }) as never
  // Three passing cycles at 2 rows; the current crawl and two earlier ones
  // read 1 row: a sustained 50% drop.
  const passingAtTwo = ['p-c', 'p-b', 'p-a'].map((cycle_id) => ({
    actual_count: 2,
    cycle_id,
    explicit_cycle: true,
  }))
  const quorumAtOne = (proof: string | null) =>
    ['q-b', 'q-a'].map((cycle_id) => ({
      actual_count: 1,
      cycle_id,
      explicit_cycle: true,
      population_proof: proof,
    }))
  const guard = jest.fn(async () => undefined)

  function snapshotMeta(query: jest.Mock): Record<string, unknown> {
    const call = query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO arena.leaderboard_snapshots')
    )
    return JSON.parse(String((call?.[1] as unknown[])[9]))
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockReconcileTrust.mockResolvedValue(null)
    mockFenceCommit.mockImplementation(emulateAttemptBoundCommitFence)
    mockWriteTrust.mockResolvedValue({
      sourceRunId: 'a'.repeat(64),
      observationsWritten: 2,
      artifactRefsWritten: 4,
    })
  })

  it('records the proof on every exhausted capture, and never on a reported-total one', async () => {
    for (const [manifest, expected] of [
      [exhaustedManifest, 'exhausted'],
      [reportedTotalManifest, undefined],
    ] as const) {
      mockPrepareTrust.mockReturnValue(withManifest(manifest))
      const harness = clientHarness()
      await publishTrustedLeaderboardSnapshotInTransaction(harness.client, trustedInput(), guard)
      expect(snapshotMeta(harness.query).count_population_proof).toBe(expected)
    }
  })

  const corroboratedManifest = {
    ...exhaustedManifest,
    completeness: {
      declaration: { completeness_mode: 'exhausted' },
      board_version: { kind: 'reported_total_drift', reported_totals: { min: 1, max: 1, last: 1 } },
    },
  }

  it('marks an exhausted capture as corroborated only when the exchange total checked it (#893)', async () => {
    for (const [manifest, expected] of [
      [corroboratedManifest, true],
      // Exhausted by a re-read or without a version block: no exchange-stated size.
      [
        {
          ...exhaustedManifest,
          completeness: {
            declaration: { completeness_mode: 'exhausted' },
            board_version: { kind: 'first_page_reread', reread: null },
          },
        },
        undefined,
      ],
      [exhaustedManifest, undefined],
      [reportedTotalManifest, undefined],
    ] as const) {
      mockPrepareTrust.mockReturnValue(withManifest(manifest))
      const harness = clientHarness()
      await publishTrustedLeaderboardSnapshotInTransaction(harness.client, trustedInput(), guard)
      expect(snapshotMeta(harness.query).count_reported_total_corroborated).toBe(expected)
    }
  })

  it('adopts a corroborated drop on two crawls and records the shorter quorum (#893)', async () => {
    mockPrepareTrust.mockReturnValue(withManifest(corroboratedManifest))
    // Only ONE earlier cycle saw the smaller board; the one before it is the old level.
    const pair = [
      {
        actual_count: 1,
        cycle_id: 'q-a',
        explicit_cycle: true,
        population_proof: 'exhausted',
        reported_total_corroborated: true,
      },
      {
        actual_count: 2,
        cycle_id: 'p-c',
        explicit_cycle: true,
        population_proof: 'exhausted',
        reported_total_corroborated: true,
      },
    ]
    const harness = clientHarness({ observationReads: [passingAtTwo, pair] })

    const result = await publishTrustedLeaderboardSnapshotInTransaction(
      harness.client,
      trustedInput(),
      guard
    )

    expect(result).toEqual(
      expect.objectContaining({
        published: true,
        baselineShifted: true,
        baselineShiftProvenExhausted: true,
      })
    )
    expect(result.verdict.baselineUsed).toBe(1)
    expect(snapshotMeta(harness.query)).toEqual(
      expect.objectContaining({
        count_population_proof: 'exhausted',
        count_reported_total_corroborated: true,
        count_shift_adopted: 1,
        count_shift_proven_exhausted: true,
        count_shift_corroborated_quorum: true,
      })
    )
  })

  it('adopts a sustained drop the whole quorum proved exhausted, and says so', async () => {
    mockPrepareTrust.mockReturnValue(withManifest(exhaustedManifest))
    const harness = clientHarness({ observationReads: [passingAtTwo, quorumAtOne('exhausted')] })

    const result = await publishTrustedLeaderboardSnapshotInTransaction(
      harness.client,
      trustedInput(),
      guard
    )

    expect(result).toEqual(
      expect.objectContaining({
        published: true,
        baselineShifted: true,
        baselineShiftProvenExhausted: true,
      })
    )
    expect(result.verdict.baselineUsed).toBe(1)
    expect(snapshotMeta(harness.query)).toEqual(
      expect.objectContaining({
        count_population_proof: 'exhausted',
        count_shift_adopted: 1,
        count_shift_proven_exhausted: true,
      })
    )
  })

  it('holds the same drop for acknowledgement when the current capture is not exhaustion-proven', async () => {
    mockPrepareTrust.mockReturnValue(withManifest(reportedTotalManifest))
    const harness = clientHarness({ observationReads: [passingAtTwo, quorumAtOne('exhausted')] })

    const result = await publishTrustedLeaderboardSnapshotInTransaction(
      harness.client,
      trustedInput(),
      guard
    )

    expect(result.published).toBe(false)
    expect(result.baselineShifted).toBeUndefined()
    expect(result.baselineShiftProvenExhausted).toBeUndefined()
    const meta = snapshotMeta(harness.query)
    expect(meta.count_shift_pending).toEqual({ proposed_baseline: 1, current_baseline: 2 })
    expect(meta).not.toHaveProperty('count_population_proof')
    expect(meta).not.toHaveProperty('count_shift_proven_exhausted')
  })

  describe('reported-total population proof', () => {
    // A phemex/kucoin-shaped capture: the exchange reported 1 on every page
    // and the crawl accepted exactly that one row (the published row).
    const verifiedReportedTotalManifest = {
      ...reportedTotalManifest,
      termination_reason: 'reported_population_reached',
      population: {
        observed_row_count: 1,
        accepted_population: 1,
        rejected_row_count: 0,
        deduplicated_row_count: 0,
        reports: {
          population: { state: 'consistent', value: 1 },
          page_count: { state: 'consistent', value: 1 },
        },
      },
    }
    const withPopulation = (patch: Record<string, unknown>) => ({
      ...verifiedReportedTotalManifest,
      population: { ...verifiedReportedTotalManifest.population, ...patch },
    })
    const withReport = (report: Record<string, unknown>) =>
      withPopulation({
        reports: { ...verifiedReportedTotalManifest.population.reports, population: report },
      })

    it('records reported_population_verified only when the reported total is the published board', async () => {
      for (const [manifest, expected] of [
        [verifiedReportedTotalManifest, 'reported_population_verified'],
        // A lost page: the exchange reported 2 but one row arrived.
        [withReport({ state: 'consistent', value: 2 }), undefined],
        [withPopulation({ accepted_population: 2 }), undefined],
        [withPopulation({ rejected_row_count: 1 }), undefined],
        [withPopulation({ deduplicated_row_count: 1 }), undefined],
        // The total moved between pages (phemex 224 -> 223 mid-crawl).
        [withReport({ state: 'conflicting', value: null }), undefined],
        [withReport({ state: 'unknown', value: null }), undefined],
        [
          {
            ...verifiedReportedTotalManifest,
            assessment: { acquisition_state: 'complete', population_state: 'partial' },
          },
          undefined,
        ],
        [{ ...verifiedReportedTotalManifest, safety_limited: true }, undefined],
        [{ ...verifiedReportedTotalManifest, caller_limited: true }, undefined],
        [{ ...verifiedReportedTotalManifest, capture_evidence_state: 'unavailable' }, undefined],
      ] as const) {
        mockPrepareTrust.mockReturnValue(withManifest(manifest))
        const harness = clientHarness()
        await publishTrustedLeaderboardSnapshotInTransaction(harness.client, trustedInput(), guard)
        expect(snapshotMeta(harness.query).count_population_proof).toBe(expected)
      }
    })

    describe('V4 (partitioned) attempt-bound publication (#946)', () => {
      // bitget_bots shape: no prepared metric trust; the board-level
      // population block sums the partitions (spot_grid + spot_martingale).
      const v4Manifest = {
        ...verifiedReportedTotalManifest,
        data_contract: 'arena.ingest.leaderboard-acquisition-manifest@4',
        source: { id: src.id },
        timeframe: 30,
      }
      const v4Input = (rows = [row]) => ({
        src,
        timeframe: 30 as const,
        rows,
        rejects: [],
        rawObjectId: 501,
        isDerived: false,
        observationCycleId: 'tier-a:bitget_bots_spot:job-1:1796417980261',
      })
      const publishV4 = (manifest: unknown) => {
        const harness = clientHarness()
        return publishAttemptBoundV4LeaderboardSnapshotInTransaction(
          harness.client,
          v4Input(),
          { manifest, src, timeframe: 30 } as never,
          guard
        ).then(() => snapshotMeta(harness.query))
      }

      it('records the proof a V3 publication would record for the same manifest facts', async () => {
        expect((await publishV4(v4Manifest)).count_population_proof).toBe(
          'reported_population_verified'
        )
        expect(mockPrepareTrust).not.toHaveBeenCalled()
        expect(mockWriteTrust).not.toHaveBeenCalled()
      })

      it.each([
        [
          'the reported total is not the accepted population',
          withReport({ state: 'consistent', value: 2 }),
        ],
        [
          'a partition total moved between pages',
          withReport({ state: 'conflicting', value: null }),
        ],
        ['a row was rejected', withPopulation({ rejected_row_count: 1 })],
        ['a row was deduplicated', withPopulation({ deduplicated_row_count: 1 })],
        [
          'the caller limited the crawl',
          { ...verifiedReportedTotalManifest, caller_limited: true },
        ],
        [
          'a safety limit ended the crawl',
          { ...verifiedReportedTotalManifest, safety_limited: true },
        ],
        [
          'the assessment is not verified',
          {
            ...verifiedReportedTotalManifest,
            assessment: { acquisition_state: 'complete', population_state: 'unknown' },
          },
        ],
      ])('records no proof when %s', async (_label, patch) => {
        expect(await publishV4({ ...v4Manifest, ...patch })).not.toHaveProperty(
          'count_population_proof'
        )
      })

      it('binds the proof to the published row count', async () => {
        // A failing count verdict (baseline 10) keeps the harness to the
        // snapshot row, which is all this test inspects.
        const harness = clientHarness({
          observationReads: [
            passingAtTwo.map((observation) => ({ ...observation, actual_count: 10 })),
          ],
        })
        await publishAttemptBoundV4LeaderboardSnapshotInTransaction(
          harness.client,
          v4Input([row, { ...row, exchangeTraderId: 'p-2', rank: 2 }]),
          { manifest: v4Manifest, src, timeframe: 30 } as never,
          guard
        )
        expect(snapshotMeta(harness.query)).not.toHaveProperty('count_population_proof')
      })

      it('refuses a manifest of another source or window', async () => {
        const harness = clientHarness()
        for (const prepared of [
          { manifest: { ...v4Manifest, source: { id: 2 } }, src, timeframe: 30 },
          { manifest: { ...v4Manifest, timeframe: 7 }, src, timeframe: 30 },
          { manifest: v4Manifest, src: { ...src, id: 2 }, timeframe: 30 },
        ]) {
          await expect(
            publishAttemptBoundV4LeaderboardSnapshotInTransaction(
              harness.client,
              v4Input(),
              prepared as never,
              guard
            )
          ).rejects.toThrow('V4 publication does not match its acquisition manifest')
        }
        expect(harness.query).not.toHaveBeenCalled()
      })
    })

    it('binds the proof to the published row count, not only to the manifest', async () => {
      const preparedRows = (preparedV3 as { rows: unknown[] }).rows
      mockPrepareTrust.mockReturnValue({
        ...(preparedV3 as object),
        manifest: verifiedReportedTotalManifest,
        rows: [...preparedRows, { ...(preparedRows[0] as object), exchangeTraderId: 'p-2' }],
      } as never)
      // A failing count verdict (baseline 10) keeps the harness to the
      // snapshot row, which is all this test inspects.
      const harness = clientHarness({
        observationReads: [
          passingAtTwo.map((observation) => ({ ...observation, actual_count: 10 })),
        ],
      })
      const result = await publishTrustedLeaderboardSnapshotInTransaction(
        harness.client,
        trustedInput(),
        guard
      )
      expect(result.published).toBe(false)
      const insert = harness.query.mock.calls.find(([sql]) =>
        String(sql).includes('INSERT INTO arena.leaderboard_snapshots')
      )
      expect((insert?.[1] as unknown[])[4]).toBe(2)
      expect(snapshotMeta(harness.query)).not.toHaveProperty('count_population_proof')
    })

    it('adopts a sustained drop every quorum crawl proved by the reported total, and says so', async () => {
      mockPrepareTrust.mockReturnValue(withManifest(verifiedReportedTotalManifest))
      const harness = clientHarness({
        observationReads: [passingAtTwo, quorumAtOne('reported_population_verified')],
      })

      const result = await publishTrustedLeaderboardSnapshotInTransaction(
        harness.client,
        trustedInput(),
        guard
      )

      expect(result).toEqual(
        expect.objectContaining({
          published: true,
          baselineShifted: true,
          baselineShiftProvenReportedPopulation: true,
        })
      )
      expect(result.baselineShiftProvenExhausted).toBeUndefined()
      expect(result.verdict.baselineUsed).toBe(1)
      expect(snapshotMeta(harness.query)).toEqual(
        expect.objectContaining({
          count_population_proof: 'reported_population_verified',
          count_shift_adopted: 1,
          count_shift_proven_reported_population: true,
        })
      )
    })

    it('holds the drop for acknowledgement when one quorum crawl carries no proof', async () => {
      mockPrepareTrust.mockReturnValue(withManifest(verifiedReportedTotalManifest))
      const quorum = quorumAtOne('reported_population_verified')
      const harness = clientHarness({
        // The newest other cycle is the unproven one, so neither the two-crawl
        // quorum (#938) nor the three-crawl proof applies.
        observationReads: [passingAtTwo, [{ ...quorum[0], population_proof: null }, quorum[1]]],
      })

      const result = await publishTrustedLeaderboardSnapshotInTransaction(
        harness.client,
        trustedInput(),
        guard
      )

      expect(result.published).toBe(false)
      expect(result.baselineShifted).toBeUndefined()
      expect(result.baselineShiftProvenReportedPopulation).toBeUndefined()
      const meta = snapshotMeta(harness.query)
      expect(meta.count_shift_pending).toEqual({ proposed_baseline: 1, current_baseline: 2 })
      expect(meta.count_population_proof).toBe('reported_population_verified')
      expect(meta).not.toHaveProperty('count_shift_proven_reported_population')
    })
  })
})
