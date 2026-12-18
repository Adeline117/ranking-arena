import { createPgRpcClient } from '../pg-rpc-client'
import { encodeColumnarScoreBundle } from '../columnar-score-bundle'
import { SOURCE_PUBLICATION_BUNDLE_RPC } from '../read-source-publication-bundle'
import {
  SOURCE_PUBLICATION_SEGMENT_PLAN_RPC,
  SOURCE_PUBLICATION_SEGMENT_RPC,
} from '../read-segmented-publication-bundle'
import {
  classifyPublishableRow,
  exclusionAlertDetails,
  fitNumeric,
  publishLeaderboardSeason,
  RankPublicationError,
  toPublishableRow,
  type RankPublicationDatabase,
} from '../publish-season'
import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import { resolveSourcePublicationRankLimits } from '../publication-limits'
import type { ScoredTrader } from '../score-traders'
import type { PublicationExclusionGeneration } from '../publication-exclusion-details'

function scored(overrides: Partial<ScoredTrader> = {}): ScoredTrader {
  return {
    source: 'binance_futures',
    source_trader_id: 'trader-1',
    source_as_of: '2026-11-12T00:00:00.000000Z',
    arena_score: 71.234,
    arena_score_v3: 60,
    arena_score_v4: 71.234,
    score_factors: null,
    roi: 120.123456,
    pnl: 5000.555,
    win_rate: 61.239,
    max_drawdown: 12.341,
    followers: 3,
    copiers: null,
    trades_count: 40,
    handle: 'h',
    avatar_url: '/logo.png',
    profitability_score: 50,
    risk_control_score: 40,
    execution_score: null,
    score_completeness: 'full',
    trading_style: null,
    avg_holding_hours: null,
    style_confidence: null,
    sharpe_ratio: 1.5,
    sortino_ratio: 2,
    profit_factor: 1.2,
    calmar_ratio: 0.8,
    trader_type: null,
    metrics_estimated: false,
    ...overrides,
  }
}

describe('fitNumeric', () => {
  it('rounds to the column scale', () => {
    expect(fitNumeric(123.45678, 10, 4)).toBe(123.4568)
    expect(fitNumeric(1.005, 5, 2)).toBe(1)
  })

  it('returns null when the value cannot be stored in numeric(p,s)', () => {
    expect(fitNumeric(999_999.99995, 10, 4)).toBeNull()
    expect(fitNumeric(1_000_000, 10, 4)).toBeNull()
    expect(fitNumeric(999_999.9999, 10, 4)).toBe(999_999.9999)
    expect(fitNumeric(Number.NaN, 10, 4)).toBeNull()
    expect(fitNumeric(null, 10, 4)).toBeNull()
  })
})

describe('toPublishableRow', () => {
  it('projects onto the persisted codec scales', () => {
    const row = toPublishableRow(scored())
    expect(row).toMatchObject({
      arena_score: 71.23,
      roi: 120.1235,
      pnl: 5000.56,
      win_rate: 61.24,
      max_drawdown: 12.34,
      source_type: expect.any(String),
    })
  })

  it('nulls optional numeric(10,4) ratios that overflow instead of failing the season', () => {
    const row = toPublishableRow(
      scored({ sortino_ratio: 5e6, profit_factor: 1e7, calmar_ratio: -2e6, sharpe_ratio: 1e9 })
    )
    expect(row).not.toBeNull()
    expect(row?.sortino_ratio).toBeNull()
    expect(row?.profit_factor).toBeNull()
    expect(row?.calmar_ratio).toBeNull()
    expect(row?.sharpe_ratio).toBeNull()
  })

  it.each([
    ['partial completeness', { score_completeness: 'partial' as const }],
    ['estimated metrics', { metrics_estimated: true }],
    ['outlier', { is_outlier: true }],
    ['zero score', { arena_score: 0 }],
    ['score above 100', { arena_score: 100.01 }],
    ['ROI beyond the clamp', { roi: 10000.5 }],
    ['drawdown of 100%', { max_drawdown: 99.996 }],
    ['missing win rate', { win_rate: null }],
    ['untrimmed identity', { source_trader_id: ' x' }],
    ['non-canonical source', { source: 'Binance' }],
  ])('rejects rows the database seal would refuse: %s', (_label, overrides) => {
    expect(toPublishableRow(scored(overrides))).toBeNull()
  })
})

describe('classifyPublishableRow', () => {
  it.each([
    ['partial completeness', { score_completeness: 'partial' as const }, 'incomplete_or_estimated'],
    ['estimated metrics', { metrics_estimated: true }, 'incomplete_or_estimated'],
    ['outlier', { is_outlier: true }, 'outlier'],
    ['zero score', { arena_score: 0 }, 'arena_score_out_of_range'],
    ['ROI beyond the clamp', { roi: 10000.5 }, 'roi_out_of_range'],
    ['missing pnl', { pnl: null as unknown as number }, 'pnl_out_of_range'],
    ['missing win rate', { win_rate: null }, 'win_rate_missing_or_out_of_range'],
    ['missing drawdown', { max_drawdown: null }, 'max_drawdown_missing'],
    ['drawdown rounding to 100%', { max_drawdown: 99.996 }, 'max_drawdown_liquidated'],
    ['drawdown overflowing numeric(5,2)', { max_drawdown: 1500 }, 'max_drawdown_liquidated'],
    ['negative drawdown', { max_drawdown: -1 }, 'max_drawdown_negative'],
    ['untrimmed identity', { source_trader_id: ' x' }, 'invalid_identity'],
  ])('names the exclusion reason: %s', (_label, overrides, reason) => {
    expect(classifyPublishableRow(scored(overrides))).toEqual({ reason })
  })

  it('returns the row when every rule passes', () => {
    expect(classifyPublishableRow(scored())).toHaveProperty('row.source', 'binance_futures')
  })
})

describe('exclusionAlertDetails', () => {
  it('stays quiet under both thresholds', () => {
    expect(
      exclusionAlertDetails(
        { scored: 100, excluded: 10, byReason: {}, bySource: { a: { max_drawdown_missing: 10 } } },
        new Map([['a', 100]])
      )
    ).toBeNull()
  })

  it('alerts when the season-wide exclusion share is over 25%', () => {
    expect(
      exclusionAlertDetails({ scored: 100, excluded: 30, byReason: {}, bySource: {} }, new Map())
    ).toMatchObject({ seasonRatio: 0.3, sources: [] })
  })

  it('alerts on one source losing more than half of a meaningful cohort', () => {
    const details = exclusionAlertDetails(
      {
        scored: 1000,
        excluded: 30,
        byReason: {},
        bySource: { small: { max_drawdown_missing: 5 }, big: { max_drawdown_missing: 25 } },
      },
      new Map([
        ['small', 6],
        ['big', 40],
      ])
    )
    expect(details?.sources).toEqual([{ source: 'big', scored: 40, excluded: 25 }])
  })
})

describe('createPgRpcClient', () => {
  it('issues one named-argument call and encodes objects as jsonb text', async () => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = []
    const executor: RankPublicationSqlExecutor = {
      async query(text, values) {
        calls.push({ text, values })
        return { rows: [{ result: { ok: true } }] as never[], rowCount: 1 }
      },
    }
    const rpc = createPgRpcClient(executor)
    const envelope = await rpc.rpc('seal_leaderboard_rank_publication', {
      p_season_id: '90D',
      p_source_publications: [{ source: 'a' }],
    })
    expect(envelope).toEqual({ data: { ok: true }, error: null, status: 200 })
    expect(calls).toEqual([
      {
        text: 'SELECT public.seal_leaderboard_rank_publication(p_season_id => $1, p_source_publications => $2) AS result',
        values: ['90D', '[{"source":"a"}]'],
      },
    ])
  })

  it('turns a database error into a deterministic error envelope', async () => {
    const rpc = createPgRpcClient({
      async query() {
        throw Object.assign(new Error('rows were not fully written'), { code: '23514' })
      },
    })
    await expect(rpc.rpc('rerank_leaderboard_publication', {})).resolves.toEqual({
      data: null,
      error: { code: '23514', message: 'rows were not fully written' },
      status: 400,
    })
  })

  it('refuses identifiers that could inject SQL', async () => {
    const query = jest.fn()
    const rpc = createPgRpcClient({ query })
    const envelope = await rpc.rpc('x(); DROP TABLE y; --', {})
    expect(envelope.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })
})

describe('publishLeaderboardSeason gate', () => {
  const now = new Date()
  const iso = (date: Date) => date.toISOString().replace('Z', '000Z')
  // Most fixtures declare two or three sources; the expected-set floor has its
  // own tests below.
  const publish = (
    season: Parameters<typeof publishLeaderboardSeason>[0],
    deps: Parameters<typeof publishLeaderboardSeason>[1]
  ) => publishLeaderboardSeason(season, { minExpectedSources: 1, ...deps })

  function passedBoard(source: string, snapshotId: number) {
    return {
      registry_slug: source,
      filter_source: source,
      window: '90D',
      snapshot_id: snapshotId,
      scraped_at: iso(new Date(now.getTime() - 60 * 60 * 1000)),
      actual_count: 0,
      entry_count: 0,
      rank_limit: 1000,
      rank_limited_entry_count: 0,
      latest_passed_tie_count: 1,
      evidence_status: 'passed',
      latest_attempt_id: snapshotId,
      latest_attempt_scraped_at: iso(new Date(now.getTime() - 60 * 60 * 1000)),
      latest_attempt_passed: true,
    }
  }
  function missingBoard(source: string) {
    return {
      registry_slug: source,
      filter_source: source,
      window: '90D',
      snapshot_id: null,
      scraped_at: null,
      actual_count: null,
      entry_count: null,
      rank_limit: 1000,
      rank_limited_entry_count: null,
      latest_passed_tie_count: 0,
      evidence_status: 'missing',
      latest_attempt_id: null,
      latest_attempt_scraped_at: null,
      latest_attempt_passed: null,
    }
  }

  function harness(
    boards: unknown[],
    options: {
      sources?: string[]
      isolationSupported?: boolean
      trustEvidenceInstalled?: boolean
      untrustedSnapshotIds?: number[]
      /** 20261118113759 installed; `unsupported` is what its reader returns. */
      captureContractGate?: boolean
      unsupported?: string[]
      /** 20261130114329 installed; `rankBoards` maps source -> board when the split is on. */
      rankBoards?: Record<string, string>
    } = {}
  ) {
    const statements: string[] = []
    const parameters: unknown[][] = []
    const sources = options.sources ?? ['binance_futures', 'bybit']
    const unsupported = options.unsupported ?? []
    const untrusted = new Set(options.untrustedSnapshotIds ?? [])
    const executor: RankPublicationSqlExecutor = {
      async query(text, values) {
        statements.push(text)
        parameters.push([...(values ?? [])])
        if (text.includes("to_regclass('arena.leaderboard_publication_unsupported_sources')")) {
          return {
            rows: [{ supported: options.captureContractGate === true }] as never[],
            rowCount: 1,
          }
        }
        if (text.includes("to_regprocedure('public.arena_rank_board_state(text)')")) {
          return { rows: [{ installed: options.rankBoards !== undefined }] as never[], rowCount: 1 }
        }
        if (text.includes('FROM public.arena_rank_board_state($1)')) {
          const boards = Object.entries(options.rankBoards ?? {})
          return {
            rows: boards.map(([filter_source, rank_board]) => ({
              split_enabled: true,
              filter_source,
              rank_board,
            })) as never[],
            rowCount: boards.length,
          }
        }
        if (text.includes('FROM public.arena_publication_unsupported_sources()')) {
          return {
            rows: unsupported.map((source) => ({ source })) as never[],
            rowCount: unsupported.length,
          }
        }
        if (text.includes('leaderboard-rank-publication-evidence@2')) {
          return {
            rows: [{ supported: options.trustEvidenceInstalled !== false }] as never[],
            rowCount: 1,
          }
        }
        if (text.includes('FROM public.rank_publication_trust_evidence(')) {
          const ids = (values?.[0] ?? []) as number[]
          return {
            rows: ids.map((id) => ({ snapshot_id: String(id), trust_bound: !untrusted.has(id) })),
            rowCount: ids.length,
          } as never
        }
        if (text.includes('leaderboard-publication-source-isolation@1')) {
          return {
            rows: [{ supported: options.isolationSupported === true }] as never[],
            rowCount: 1,
          }
        }
        if (text.includes('DELETE FROM arena.leaderboard_publication_source_isolations')) {
          return { rows: [], rowCount: 0 }
        }
        if (text.includes('clock_timestamp()')) {
          return { rows: [{ now: iso(now) }] as never[], rowCount: 1 }
        }
        if (text.includes('arena_freshness_expected_sources')) {
          return {
            rows: sources.map((source) => ({ source })) as never[],
            rowCount: sources.length,
          }
        }
        if (text.includes(SOURCE_PUBLICATION_BUNDLE_RPC)) {
          return {
            rows: [
              { result: encodeColumnarScoreBundle({ scoreRows: [], physicalBoards: boards }) },
            ] as never[],
            rowCount: 1,
          }
        }
        return { rows: [], rowCount: 0 }
      },
    }
    let rolledBack = false
    const database: RankPublicationDatabase = {
      async transaction(work) {
        try {
          return await work(executor)
        } catch (error) {
          rolledBack = true
          throw error
        }
      },
    }
    return { statements, parameters, database, rolledBack: () => rolledBack }
  }

  it('isolates the sources of a USDx board below the minimum instead of merging them (#728)', async () => {
    const { parameters, statements, database } = harness(
      [passedBoard('binance_futures', 1), passedBoard('bybit', 2), passedBoard('gate_cfd', 3)],
      {
        sources: ['binance_futures', 'bybit', 'gate_cfd'],
        isolationSupported: true,
        rankBoards: { binance_futures: 'usd', bybit: 'usd', gate_cfd: 'usdx' },
      }
    )
    const logs: string[] = []
    // The fake expected set ignores the isolation row, so the run stops at the
    // post-isolation check; what matters is the isolation it wrote.
    await expect(
      publish('90D', { database, scoreCohort: jest.fn(), log: (line) => logs.push(line) })
    ).rejects.toMatchObject({ code: 'isolation_not_applied' })
    const insert = statements.findIndex((text) =>
      text.includes('INSERT INTO arena.leaderboard_publication_source_isolations')
    )
    expect(insert).toBeGreaterThan(-1)
    expect(JSON.parse(parameters[insert][1] as string)).toEqual([
      expect.objectContaining({ source: 'gate_cfd', reasons: ['rank_board_below_minimum'] }),
    ])
    expect(logs.some((line) => line.includes('rank boards: split on'))).toBe(true)
    expect(logs.some((line) => line.includes('usdx(0: gate_cfd)'))).toBe(true)
  })

  it('does not apply the rank board minimum while the split is off or not installed', async () => {
    const { statements, database } = harness(
      [passedBoard('binance_futures', 1), passedBoard('gate_cfd', 3)],
      { sources: ['binance_futures', 'gate_cfd'], isolationSupported: true }
    )
    await expect(publish('90D', { database, scoreCohort: jest.fn() })).rejects.toBeDefined()
    expect(
      statements.some((text) =>
        text.includes('INSERT INTO arena.leaderboard_publication_source_isolations')
      )
    ).toBe(false)
  })

  it('refuses before any isolation, claim or write when the evidence chain is not installed', async () => {
    const { statements, database } = harness(
      [passedBoard('binance_futures', 1), passedBoard('bybit', 2)],
      { isolationSupported: true, trustEvidenceInstalled: false }
    )
    const scoreCohort = jest.fn()
    await expect(publish('90D', { database, scoreCohort })).rejects.toMatchObject({
      code: 'trust_evidence_not_installed',
    })
    expect(scoreCohort).not.toHaveBeenCalled()
    expect(statements.some((text) => /leaderboard_publication_source_isolations/.test(text))).toBe(
      false
    )
    expect(statements.some((text) => /claim_leaderboard_rank_generation/.test(text))).toBe(false)
  })

  it('accepts the @2, @3 and @4 recorders; @3 and @4 store the score-input digest', async () => {
    const { statements, database } = harness([passedBoard('binance_futures', 1)], {
      isolationSupported: true,
      trustEvidenceInstalled: false,
    })
    await expect(publish('90D', { database, scoreCohort: jest.fn() })).rejects.toMatchObject({
      code: 'trust_evidence_not_installed',
    })
    const probe = statements.find((text) => text.includes('AS stores_digest'))
    expect(probe).toBeDefined()
    const [supported, storesDigest] = String(probe).split('AS supported')
    // 20261128214042 replaces @3 with @4 (derived boards); a publisher that
    // did not accept @4 would refuse every season once it is applied.
    for (const marker of ['@2', '@3', '@4']) {
      expect(supported).toContain(`'leaderboard-rank-publication-evidence${marker}'`)
    }
    expect(storesDigest).not.toContain("'leaderboard-rank-publication-evidence@2'")
    for (const marker of ['@3', '@4']) {
      expect(storesDigest).toContain(`'leaderboard-rank-publication-evidence${marker}'`)
    }
  })

  it('isolates a fresh source whose PASSED board lacks attempt-bound evidence', async () => {
    const { statements, parameters, database } = harness(
      [passedBoard('binance_futures', 1), passedBoard('bybit', 2), passedBoard('hyperliquid', 3)],
      {
        sources: ['binance_futures', 'bybit', 'hyperliquid'],
        isolationSupported: true,
        untrustedSnapshotIds: [2],
      }
    )
    // The fixture authority does not shrink, so the cross-check refuses after
    // the isolation write; what matters is the isolation reason.
    await expect(
      publish('90D', { database, scoreCohort: jest.fn(), coreSources: [] })
    ).rejects.toMatchObject({ code: 'isolation_not_applied' })
    const isolationInsert = statements.findIndex((text) =>
      /INSERT INTO arena\.leaderboard_publication_source_isolations/.test(text)
    )
    expect(isolationInsert).toBeGreaterThan(-1)
    expect(JSON.parse(String(parameters[isolationInsert][1]))).toEqual([
      expect.objectContaining({ source: 'bybit', reasons: ['untrusted'] }),
    ])
  })

  it('refuses the season when most fresh sources are untrusted', async () => {
    const { statements, database } = harness(
      [passedBoard('binance_futures', 1), passedBoard('bybit', 2), passedBoard('hyperliquid', 3)],
      {
        sources: ['binance_futures', 'bybit', 'hyperliquid'],
        isolationSupported: true,
        untrustedSnapshotIds: [2, 3],
      }
    )
    await expect(
      publish('90D', { database, scoreCohort: jest.fn(), coreSources: [] })
    ).rejects.toMatchObject({
      code: 'expected_source_not_fresh',
      message: expect.stringContaining('bybit(untrusted), hyperliquid(untrusted)'),
    })
    expect(statements.some((text) => /INSERT INTO arena\.leaderboard_publication/.test(text))).toBe(
      false
    )
  })

  it('refuses before any claim or write when an expected source has no fresh board', async () => {
    const { statements, database, rolledBack } = harness([
      passedBoard('binance_futures', 1),
      missingBoard('bybit'),
    ])
    const scoreCohort = jest.fn()
    const error = await publish('90D', { database, scoreCohort }).catch(
      (failure: unknown) => failure
    )
    expect(error).toBeInstanceOf(RankPublicationError)
    expect((error as RankPublicationError).code).toBe('expected_source_not_fresh')
    expect((error as RankPublicationError).message).toContain('bybit(missing)')
    expect(rolledBack()).toBe(true)
    expect(scoreCohort).not.toHaveBeenCalled()
    expect(statements.some((text) => /claim_leaderboard_rank_generation/.test(text))).toBe(false)
    expect(statements.some((text) => /INSERT INTO public\.leaderboard_ranks/.test(text))).toBe(
      false
    )
  })

  it('refuses (and alerts) when more than half of the expected sources would be isolated', async () => {
    const { statements, database } = harness(
      [passedBoard('binance_futures', 1), missingBoard('bybit'), missingBoard('hyperliquid')],
      { sources: ['binance_futures', 'bybit', 'hyperliquid'], isolationSupported: true }
    )
    const alerts: unknown[] = []
    const error = await publish('90D', {
      database,
      scoreCohort: jest.fn(),
      alert: (alert) => void alerts.push(alert),
    }).catch((failure: unknown) => failure)
    expect((error as RankPublicationError).code).toBe('expected_source_not_fresh')
    expect((error as RankPublicationError).message).toContain('more than 50%')
    expect(alerts).toEqual([
      expect.objectContaining({ severity: 'critical', code: 'season_publication_refused' }),
    ])
    expect(statements.some((text) => /INSERT INTO arena\.leaderboard_publication/.test(text))).toBe(
      false
    )
  })

  it('refuses when every expected core source would be isolated', async () => {
    const { database } = harness(
      [passedBoard('binance_futures', 1), missingBoard('bybit'), passedBoard('hyperliquid', 3)],
      { sources: ['binance_futures', 'bybit', 'hyperliquid'], isolationSupported: true }
    )
    await expect(
      publish('90D', {
        database,
        scoreCohort: jest.fn(),
        coreSources: ['bybit'],
      })
    ).rejects.toMatchObject({
      code: 'expected_source_not_fresh',
      message: expect.stringContaining('every core source (bybit)'),
    })
  })

  it('isolates a minority stale source instead of refusing the season', async () => {
    const { statements, database } = harness(
      [passedBoard('binance_futures', 1), missingBoard('bybit'), passedBoard('hyperliquid', 3)],
      { sources: ['binance_futures', 'bybit', 'hyperliquid'], isolationSupported: true }
    )
    // The fixture's authority does not shrink after the isolation insert, so
    // the orchestrator's post-isolation cross-check must refuse.
    await expect(
      publish('90D', { database, scoreCohort: jest.fn(), coreSources: [] })
    ).rejects.toMatchObject({ code: 'isolation_not_applied' })
    const isolationInsert = statements.findIndex((text) =>
      /INSERT INTO arena\.leaderboard_publication_source_isolations/.test(text)
    )
    const eventInsert = statements.findIndex((text) =>
      /INSERT INTO arena\.leaderboard_publication_source_isolation_events/.test(text)
    )
    expect(isolationInsert).toBeGreaterThan(-1)
    expect(eventInsert).toBeGreaterThan(isolationInsert)
    expect(statements.some((text) => /claim_leaderboard_rank_generation/.test(text))).toBe(false)
  })

  /** binance_futures with three score rows; 'unbound-win-rate' lacks ROI/PnL-grade evidence. */
  function unevidencedFixture() {
    const boardAsOf = iso(new Date(now.getTime() - 60 * 60 * 1000))
    const scoreRow = (traderKey: string, rank: number, overrides: Record<string, unknown>) => ({
      platform: 'binance_futures',
      market_type: 'futures',
      trader_key: traderKey,
      board_rank: rank,
      roi_pct: 40,
      pnl_usd: 900,
      win_rate: 55,
      max_drawdown: 12,
      copiers: null,
      trades_count: null,
      sharpe_ratio: null,
      sortino_ratio: null,
      calmar_ratio: null,
      volatility_pct: null,
      unevidenced_metrics: [],
      trader_kind: null,
      handle: null,
      avatar_url: null,
      currency: 'USDT',
      as_of: boardAsOf,
      board_as_of: boardAsOf,
      ...overrides,
    })
    const rows = [
      scoreRow('bound', 1, {}),
      scoreRow('unbound-win-rate', 2, { win_rate: null, unevidenced_metrics: ['win_rate'] }),
      // An optional metric refused for evidence does not exclude the row.
      scoreRow('unbound-sharpe', 3, { unevidenced_metrics: ['sharpe_ratio'] }),
    ]
    const board = { ...passedBoard('binance_futures', 1), actual_count: 3, entry_count: 3 }
    const { database } = harness([board, passedBoard('bybit', 2)])
    const original = database.transaction
    database.transaction = (work) =>
      original(async (tx) =>
        work({
          async query(text, values) {
            if (text.includes(SOURCE_PUBLICATION_BUNDLE_RPC)) {
              return {
                rows: [
                  {
                    result: encodeColumnarScoreBundle({
                      scoreRows: rows,
                      physicalBoards: [
                        { ...board, rank_limited_entry_count: 3 },
                        passedBoard('bybit', 2),
                      ],
                    }),
                  },
                ] as never[],
                rowCount: 1,
              }
            }
            return tx.query(text, values)
          },
        })
      )
    return { database }
  }

  it('counts rows whose required metric lacks board evidence instead of scoring them', async () => {
    const { database } = unevidencedFixture()
    const scoreCohort = jest.fn(async () => [])

    const error = await publish('90D', { database, scoreCohort }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(RankPublicationError)
    expect((error as RankPublicationError).code).toBe('no_publishable_rows')
    const scorerInput = (scoreCohort.mock.calls[0] as unknown[])[0] as Array<{
      source_trader_id: string
    }>
    expect(scorerInput.map((row) => row.source_trader_id)).toEqual(['bound', 'unbound-sharpe'])
    expect((error as RankPublicationError).details.exclusions).toEqual({
      scored: 3,
      excluded: 3,
      byReason: { score_input_evidence_missing: 1, filtered_by_scorer: 2 },
      bySource: {
        binance_futures: { score_input_evidence_missing: 1, filtered_by_scorer: 2 },
      },
    })
  })

  describe('exclusion details (#1638)', () => {
    // 'bound' comes back as an outlier, 'unbound-sharpe' is not returned,
    // 'unbound-win-rate' never reaches the scorer: nothing is publishable.
    const scoreCohort = async () => [
      scored({ source_trader_id: 'bound', is_outlier: true, roi: 9000, pnl: 12 }),
    ]

    it('hands every excluded row, with its reason and values, to the sink after the refusal', async () => {
      const { database } = unevidencedFixture()
      const generations: PublicationExclusionGeneration[] = []
      const alerts: string[] = []

      await expect(
        publish('90D', {
          database,
          scoreCohort,
          newScoreCohortId: () => '11111111-1111-4111-8111-111111111111',
          alert: (alert) => void alerts.push(alert.code),
          exclusionDetails: async (generation) => {
            // The refusal is paged before the diagnostic record is written.
            expect(alerts).toEqual(['season_publication_refused'])
            generations.push(generation)
          },
        })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })

      expect(generations).toHaveLength(1)
      const [generation] = generations
      expect(generation).toMatchObject({
        season: '90D',
        scoreCohortId: '11111111-1111-4111-8111-111111111111',
        generationSeq: null,
        published: false,
        total: 3,
      })
      expect(
        generation.details.map((detail) => [detail.sourceTraderId, detail.reason, detail.rankBoard])
      ).toEqual([
        ['unbound-win-rate', 'score_input_evidence_missing', 'usd'],
        ['bound', 'outlier', 'usd'],
        ['unbound-sharpe', 'filtered_by_scorer', 'usd'],
      ])
      expect(generation.details[1]).toMatchObject({
        source: 'binance_futures',
        roi: 9000,
        pnl: 12,
        values: { stage: 'scored', is_outlier: true, score_completeness: 'full' },
      })
      expect(generation.details[2]).toMatchObject({
        roi: 40,
        pnl: 900,
        values: { stage: 'score_input', win_rate: 55, max_drawdown: 12 },
      })
    })

    it('keeps the original outcome when the sink itself fails', async () => {
      const { database } = unevidencedFixture()
      const logs: string[] = []
      await expect(
        publish('90D', {
          database,
          scoreCohort,
          log: (line) => logs.push(line),
          exclusionDetails: async () => {
            throw new Error('sink down')
          },
        })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(logs.some((line) => line.includes('EXCLUSION DETAILS NOT RECORDED'))).toBe(true)
      expect(logs.some((line) => line.includes('sink down'))).toBe(true)
    })

    it('does not call the sink for a refusal the excluded rows do not explain', async () => {
      const { database } = harness([passedBoard('binance_futures', 1), missingBoard('bybit')])
      const exclusionDetails = jest.fn(async () => undefined)
      await expect(
        publish('90D', { database, scoreCohort: jest.fn(), exclusionDetails })
      ).rejects.toMatchObject({ code: 'expected_source_not_fresh' })
      expect(exclusionDetails).not.toHaveBeenCalled()
    })
  })

  it('refuses a season whose sources are fresh but yield no publishable row', async () => {
    const { database } = harness([passedBoard('binance_futures', 1), passedBoard('bybit', 2)])
    await expect(publish('90D', { database, scoreCohort: async () => [] })).rejects.toMatchObject({
      code: 'no_publishable_rows',
    })
  })

  describe('segmented bundle read in one snapshot (#727, 20261130113729)', () => {
    function snapshotExecutor(
      boards: Array<ReturnType<typeof passedBoard>>,
      options: { installed?: boolean; isolation?: string } = {}
    ) {
      const calls: string[] = []
      const executor: RankPublicationSqlExecutor = {
        async query(text, values) {
          calls.push(text)
          if (text.includes('arena_score_inputs_publish_bundle_segment_plan_json(text)')) {
            return { rows: [{ supported: options.installed !== false }] as never[], rowCount: 1 }
          }
          if (text.includes(SOURCE_PUBLICATION_SEGMENT_PLAN_RPC)) {
            return {
              rows: [
                {
                  result: {
                    window: '90D',
                    snapshotNow: iso(now),
                    transactionIsolation: options.isolation ?? 'repeatable read',
                    transactionReadOnly: 'on',
                    platforms: boards.map((board) => ({
                      platform: board.filter_source,
                      boardCounts: [board.actual_count],
                    })),
                  },
                },
              ] as never[],
              rowCount: 1,
            }
          }
          if (text.includes(SOURCE_PUBLICATION_SEGMENT_RPC)) {
            const platforms = values?.[3] as string | null
            const requested = platforms === null ? [] : platforms.slice(1, -1).split(',')
            const segmentBoards = boards.filter((board) =>
              requested.includes(`"${board.filter_source}"`)
            )
            return {
              rows: [
                {
                  result: encodeColumnarScoreBundle({
                    scoreRows: [],
                    physicalBoards: segmentBoards,
                  }),
                },
              ] as never[],
              rowCount: 1,
            }
          }
          return { rows: [], rowCount: 0 }
        },
      }
      return { calls, executor }
    }

    it('reads the bundle in segments before the transaction, never with the one-call RPC', async () => {
      const boards = [passedBoard('binance_futures', 1), passedBoard('bybit', 2)]
      const { statements, database } = harness(boards)
      const snapshot = snapshotExecutor(boards)
      database.readOnlySnapshot = async (work) => work(snapshot.executor)
      const logs: string[] = []
      await expect(
        publish('90D', { database, scoreCohort: async () => [], log: (line) => logs.push(line) })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(statements.some((text) => text.includes(SOURCE_PUBLICATION_BUNDLE_RPC))).toBe(false)
      // plan, one segment for both platforms, the empty remainder
      expect(
        snapshot.calls.filter((text) => text.includes('arena_score_inputs_publish_bundle_segment'))
      ).toHaveLength(4)
      expect(
        logs.some((line) =>
          /stage=read_segments segments=1 calls=3 query_ms=\d+ call_ms=\d+,\d+,\d+$/.test(line)
        )
      ).toBe(true)
    })

    it('reads in one call inside the transaction while 20261130113729 is not installed', async () => {
      const boards = [passedBoard('binance_futures', 1), passedBoard('bybit', 2)]
      const { statements, database } = harness(boards)
      const snapshot = snapshotExecutor(boards, { installed: false })
      database.readOnlySnapshot = async (work) => work(snapshot.executor)
      const logs: string[] = []
      await expect(
        publish('90D', { database, scoreCohort: async () => [], log: (line) => logs.push(line) })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(statements.some((text) => text.includes(SOURCE_PUBLICATION_BUNDLE_RPC))).toBe(true)
      expect(logs.some((line) => line.includes('reading in one call'))).toBe(true)
    })

    it('reads each source with its own rank limit and parses against it', async () => {
      const boards = [
        passedBoard('binance_futures', 1),
        { ...passedBoard('bybit', 2), rank_limit: 3000 },
      ]
      const { database } = harness(boards)
      const snapshot = snapshotExecutor(boards)
      const segmentLimits: unknown[] = []
      const query = snapshot.executor.query.bind(snapshot.executor)
      snapshot.executor.query = async (text, values) => {
        if (
          text.includes(SOURCE_PUBLICATION_SEGMENT_RPC) &&
          values !== undefined &&
          values[3] !== null
        ) {
          segmentLimits.push([values?.[3], values?.[1]])
        }
        return query(text, values)
      }
      database.readOnlySnapshot = async (work) => work(snapshot.executor)
      await expect(
        publish('90D', {
          database,
          scoreCohort: async () => [],
          rankLimits: resolveSourcePublicationRankLimits('90D', '{"sources": {"bybit": 3000}}'),
        })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(segmentLimits).toEqual([
        ['{"binance_futures"}', 1000],
        ['{"bybit"}', 3000],
      ])
    })

    it('refuses per-source limits when the bundle can only be read in one call', async () => {
      const boards = [passedBoard('binance_futures', 1), passedBoard('bybit', 2)]
      const { statements, database } = harness(boards)
      await expect(
        publish('90D', {
          database,
          scoreCohort: jest.fn(),
          rankLimits: resolveSourcePublicationRankLimits('90D', '{"sources": {"bybit": 3000}}'),
        })
      ).rejects.toMatchObject({ code: 'invalid_publication_limits' })
      expect(statements).toHaveLength(0)
    })

    it('refuses a malformed limit configuration and a row bound above the database bound', async () => {
      const boards = [passedBoard('binance_futures', 1), passedBoard('bybit', 2)]
      const previous = process.env.SOURCE_PUBLICATION_RANK_LIMITS
      process.env.SOURCE_PUBLICATION_RANK_LIMITS = '{"default": 0}'
      try {
        await expect(
          publish('90D', { database: harness(boards).database, scoreCohort: jest.fn() })
        ).rejects.toMatchObject({ code: 'invalid_publication_limits' })
      } finally {
        if (previous === undefined) delete process.env.SOURCE_PUBLICATION_RANK_LIMITS
        else process.env.SOURCE_PUBLICATION_RANK_LIMITS = previous
      }
      await expect(
        publish('90D', {
          database: harness(boards).database,
          scoreCohort: jest.fn(),
          maxRowsPerGeneration: 64_001,
        })
      ).rejects.toMatchObject({ code: 'invalid_publication_limits' })
    })

    it('refuses the season when the snapshot is not REPEATABLE READ', async () => {
      const boards = [passedBoard('binance_futures', 1), passedBoard('bybit', 2)]
      const { statements, database } = harness(boards)
      const snapshot = snapshotExecutor(boards, { isolation: 'read committed' })
      database.readOnlySnapshot = async (work) => work(snapshot.executor)
      await expect(publish('90D', { database, scoreCohort: jest.fn() })).rejects.toMatchObject({
        code: 'snapshot_required',
      })
      expect(statements).toHaveLength(0)
    })
  })

  describe('capture-contract expected set (20261118113759)', () => {
    const registered = [
      'binance_futures',
      'bybit',
      'okx_futures',
      'gate_futures',
      'htx_futures',
      'blofin_futures',
      'coinex_futures',
      'lbank_futures',
    ]
    const uncontracted = [
      'bingx_futures',
      'bitfinex',
      'bitget_futures',
      'bitmart_futures',
      'gmx',
      'gtrade',
      'hyperliquid',
      'mexc_futures',
      'phemex_futures',
      'xt_spot',
    ]
    const boards = (fresh: readonly string[], missing: readonly string[] = []) => [
      ...fresh.map((source, index) => passedBoard(source, index + 1)),
      ...missing.map((source) => missingBoard(source)),
    ]
    const unsupportedInsert = (statements: string[]) =>
      statements.findIndex((text) =>
        /INSERT INTO arena\.leaderboard_publication_unsupported_sources/.test(text)
      )

    it('does not count unsupported sources against the fresh ratio and records them', async () => {
      const { statements, parameters, database } = harness(boards(registered), {
        sources: registered,
        unsupported: uncontracted,
        captureContractGate: true,
        isolationSupported: true,
      })
      const logs: string[] = []
      // Before the gate, 10 uncontracted of 18 expected (>50%) refused the
      // season; now the 8 registered sources are all fresh and it proceeds.
      await expect(
        publishLeaderboardSeason('90D', {
          database,
          scoreCohort: async () => [],
          log: (message) => void logs.push(message),
        })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      const insert = unsupportedInsert(statements)
      expect(insert).toBeGreaterThan(-1)
      expect(parameters[insert][0]).toBe('90D')
      expect(parameters[insert][2]).toEqual([...uncontracted].sort())
      expect(
        logs.some((line) => line.includes('unsupported') && line.includes('hyperliquid'))
      ).toBe(true)
      // The read stage is also logged split into the RPC and the parsing after it.
      expect(
        logs.filter((line) => /^\[90D\] stage=read query_ms=\d+ parse_ms=\d+$/.test(line))
      ).toHaveLength(1)
      expect(
        statements.some((text) =>
          /INSERT INTO arena\.leaderboard_publication_source_isolations/.test(text)
        )
      ).toBe(false)
    })

    it('records an empty unsupported list too', async () => {
      const { statements, parameters, database } = harness(boards(registered), {
        sources: registered,
        captureContractGate: true,
        isolationSupported: true,
      })
      await expect(
        publishLeaderboardSeason('90D', { database, scoreCohort: async () => [] })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(parameters[unsupportedInsert(statements)][2]).toEqual([])
    })

    it('still applies the >50% rule to the reduced expected set', async () => {
      const fresh = registered.slice(0, 3)
      const missing = registered.slice(3)
      const { statements, database } = harness(boards(fresh, missing), {
        sources: registered,
        unsupported: uncontracted,
        captureContractGate: true,
        isolationSupported: true,
      })
      const error = await publishLeaderboardSeason('90D', {
        database,
        scoreCohort: jest.fn(),
      }).catch((failure: unknown) => failure)
      expect(error).toMatchObject({
        code: 'expected_source_not_fresh',
        message: expect.stringContaining('5/8 expected source(s)'),
      })
      expect((error as RankPublicationError).message).toContain('more than 50%')
      expect((error as RankPublicationError).details.unsupportedSources).toEqual(
        [...uncontracted].sort()
      )
      expect(statements.some((text) => /claim_leaderboard_rank_generation/.test(text))).toBe(false)
    })

    it('treats an unsupported core source as down for the every-core-source rule', async () => {
      // binance_futures, bybit and okx_futures are stale; hyperliquid and
      // bitget_futures are unsupported. 3/8 stale stays under the ratio, but
      // every core source is down, so the season is refused.
      const stale = ['binance_futures', 'bybit', 'okx_futures']
      const { database } = harness(
        boards(
          registered.filter((source) => !stale.includes(source)),
          stale
        ),
        {
          sources: registered,
          unsupported: uncontracted,
          captureContractGate: true,
          isolationSupported: true,
        }
      )
      await expect(
        publishLeaderboardSeason('90D', { database, scoreCohort: jest.fn() })
      ).rejects.toMatchObject({
        code: 'expected_source_not_fresh',
        message: expect.stringContaining(
          'every core source (binance_futures, bitget_futures(unsupported), bybit, hyperliquid(unsupported), okx_futures)'
        ),
      })
    })

    it('refuses when every core source is unsupported even with no stale expected source', async () => {
      // A passed (e.g. legacy) board of an unsupported source is never core
      // evidence.
      const { database } = harness(boards([...registered, 'hyperliquid']), {
        sources: registered,
        unsupported: uncontracted,
        captureContractGate: true,
        isolationSupported: true,
      })
      await expect(
        publishLeaderboardSeason('90D', {
          database,
          scoreCohort: jest.fn(),
          coreSources: ['hyperliquid', 'bitget_futures'],
        })
      ).rejects.toMatchObject({
        code: 'expected_source_not_fresh',
        message: expect.stringContaining(
          'every core source (bitget_futures(unsupported), hyperliquid(unsupported))'
        ),
      })
    })

    it('keeps one fresh core source enough, as before', async () => {
      const stale = ['bybit', 'okx_futures']
      const { statements, database } = harness(
        boards(
          registered.filter((source) => !stale.includes(source)),
          stale
        ),
        {
          sources: registered,
          unsupported: uncontracted,
          captureContractGate: true,
          isolationSupported: true,
        }
      )
      // Isolation proceeds (the fixture authority does not shrink, so the
      // post-isolation cross-check is what refuses here).
      await expect(
        publishLeaderboardSeason('90D', { database, scoreCohort: jest.fn() })
      ).rejects.toMatchObject({ code: 'isolation_not_applied' })
      expect(
        statements.some((text) =>
          /INSERT INTO arena\.leaderboard_publication_source_isolations/.test(text)
        )
      ).toBe(true)
    })

    it('refuses below the expected-set floor with an explicit reason', async () => {
      const seven = registered.slice(0, 7)
      const { statements, database } = harness(boards(seven), {
        sources: seven,
        unsupported: uncontracted,
        captureContractGate: true,
        isolationSupported: true,
      })
      const alerts: unknown[] = []
      const error = await publishLeaderboardSeason('90D', {
        database,
        scoreCohort: jest.fn(),
        alert: (alert) => void alerts.push(alert),
      }).catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(RankPublicationError)
      expect((error as RankPublicationError).code).toBe('expected_set_below_floor')
      expect((error as RankPublicationError).message).toContain('below the floor of 8')
      expect((error as RankPublicationError).details).toMatchObject({
        expectedSources: [...seven].sort(),
        floor: 8,
      })
      expect(alerts).toEqual([
        expect.objectContaining({ severity: 'critical', code: 'season_publication_refused' }),
      ])
      expect(
        statements.some((text) => /INSERT INTO arena\.leaderboard_publication/.test(text))
      ).toBe(false)
    })

    it('never passes an emptied contract registry as 0/0', async () => {
      const { database } = harness([], {
        sources: [],
        unsupported: [...registered, ...uncontracted],
        captureContractGate: true,
        isolationSupported: true,
      })
      await expect(
        publishLeaderboardSeason('90D', { database, scoreCohort: jest.fn() })
      ).rejects.toMatchObject({
        code: 'expected_set_below_floor',
        message: expect.stringContaining('expected set has 0 source(s)'),
      })
    })

    it('reads and records nothing before the migration is installed', async () => {
      const { statements, database } = harness(boards(registered), {
        sources: registered,
        captureContractGate: false,
        isolationSupported: true,
      })
      await expect(
        publishLeaderboardSeason('90D', { database, scoreCohort: async () => [] })
      ).rejects.toMatchObject({ code: 'no_publishable_rows' })
      expect(
        statements.some((text) =>
          text.includes('FROM public.arena_publication_unsupported_sources()')
        )
      ).toBe(false)
      expect(unsupportedInsert(statements)).toBe(-1)
    })
  })
})
