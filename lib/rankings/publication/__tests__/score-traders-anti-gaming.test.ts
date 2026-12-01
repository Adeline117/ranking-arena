/**
 * @jest-environment node
 *
 * #785 anti-gaming options on the 'roi_pnl' publication path, through
 * scoreTraders with the real Arena Score formula. 'four_metrics' keeps the
 * signed legacy contract.
 */

jest.mock('@/lib/rankings/publication/scoring-helpers', () => ({
  ...jest.requireActual('@/lib/rankings/publication/scoring-helpers'),
  applyArenaFollowers: async () => ({ applied: 0, uniqueAccounts: 0 }),
}))

const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({
    info: (...args: unknown[]) => mockLogger.info(...args),
    warn: (...args: unknown[]) => mockLogger.warn(...args),
    error: (...args: unknown[]) => mockLogger.error(...args),
  }),
}))

import {
  PUBLICATION_DISPLAY_PCT,
  arenaScoreOptionsForRowEligibility,
  scoreTraders,
  type ScoredTrader,
} from '../score-traders'
import type { TraderRow } from '../trader-row'
import { computeArenaScoresV4 } from '@/lib/utils/arena-score'
import type { PublicRankingRowEligibility } from '@/lib/rankings/publication-policy'

function traderRow(id: string, overrides: Partial<TraderRow> = {}): TraderRow {
  return {
    source: 'bybit',
    source_trader_id: id,
    roi: 10,
    pnl: 1_000,
    win_rate: 55,
    max_drawdown: 12,
    trades_count: null,
    followers: null,
    copiers: null,
    arena_score: null,
    captured_at: '2026-11-22T10:00:00.000Z',
    source_board_as_of: '2026-11-22T10:00:00.000Z',
    full_confidence_at: null,
    profitability_score: null,
    risk_control_score: null,
    execution_score: null,
    score_completeness: null,
    trading_style: null,
    avg_holding_hours: null,
    style_confidence: null,
    sharpe_ratio: null,
    sortino_ratio: null,
    profit_factor: null,
    calmar_ratio: null,
    trader_type: null,
    metrics_estimated: false,
    ...overrides,
  }
}

async function publishedCohort(
  rows: TraderRow[],
  rowEligibility: PublicRankingRowEligibility
): Promise<ScoredTrader[]> {
  const { scoredFiltered } = await scoreTraders(rows, new Map(), new Set(), '30D', {} as never, {
    rowEligibility,
  })
  return scoredFiltered
}

const byId = (cohort: ScoredTrader[]) => new Map(cohort.map((row) => [row.source_trader_id, row]))

/** Spread-out cohort with ordinary, plausible rows. */
const filler: TraderRow[] = Array.from({ length: 30 }, (_, i) =>
  traderRow(`f${i}`, {
    roi: 5 + i * 12,
    pnl: 20_000 + i * 5_000,
    win_rate: 40 + i,
    max_drawdown: 4 + i * 2,
    trades_count: 100 + i * 10,
    sharpe_ratio: 0.5 + i * 0.05,
  })
)

describe('arenaScoreOptionsForRowEligibility (#785)', () => {
  it("turns the anti-gaming options on for 'roi_pnl' only", () => {
    expect(arenaScoreOptionsForRowEligibility('roi_pnl')).toEqual({
      zeroRiskMetricsAreKnown: true,
      missingRiskPolicy: 'zero',
      neutralDrawdownInputs: true,
      smallCapitalConfidenceCap: true,
      implausibleRoiDrawdownNeutral: true,
      displayPct: PUBLICATION_DISPLAY_PCT,
    })
    expect(arenaScoreOptionsForRowEligibility('four_metrics')).toEqual({
      zeroRiskMetricsAreKnown: false,
      missingRiskPolicy: 'renormalize',
    })
    expect(PUBLICATION_DISPLAY_PCT).toBeGreaterThanOrEqual(0.3)
    expect(PUBLICATION_DISPLAY_PCT).toBeLessThanOrEqual(0.5)
  })
})

describe("'roi_pnl' publication: anti-gaming rows (#785)", () => {
  // ROI 1472%, PnL $7.4K, drawdown 0.01%: implied capital ~$500.
  const suspicious = traderRow('sus', {
    roi: 1472,
    pnl: 7_400,
    max_drawdown: 0.01,
    win_rate: 90,
    trades_count: 400,
    sharpe_ratio: 3,
  })
  // Same shape with real capital and a real drawdown.
  const solid = traderRow('solid', {
    roi: 300,
    pnl: 300_000,
    max_drawdown: 15,
    win_rate: 70,
    trades_count: 400,
    sharpe_ratio: 2.5,
  })

  it('marks the rows, keeps their values, and never drops them', async () => {
    const cohort = byId(await publishedCohort([suspicious, solid, ...filler], 'roi_pnl'))
    const sus = cohort.get('sus')!
    expect(sus).toBeDefined()
    expect(sus.max_drawdown).toBe(0.01)
    expect(sus.score_factors).toMatchObject({
      drawdown: null,
      roi_mdd_implausible: true,
      small_capital: true,
    })
    expect(sus.arena_score).toBeGreaterThan(0)
    const solidRow = cohort.get('solid')!
    expect(solidRow.score_factors?.roi_mdd_implausible).toBeUndefined()
    expect(solidRow.score_factors?.small_capital).toBeUndefined()
  })

  it('ranks the small-capital, implausible row below the solid one', async () => {
    const cohort = byId(await publishedCohort([suspicious, solid, ...filler], 'roi_pnl'))
    expect(cohort.get('solid')!.arena_score!).toBeGreaterThan(cohort.get('sus')!.arena_score!)
  })

  it('logs the counts', async () => {
    mockLogger.info.mockClear()
    await publishedCohort([suspicious, solid, ...filler], 'roi_pnl')
    const line = mockLogger.info.mock.calls.map((c) => String(c[0])).find((m) => m.includes('#785'))
    expect(line).toContain('roi_mdd_implausible')
    expect(line).toContain('=1')
  })

  it("'four_metrics' keeps the signed contract: no markers, legacy scores", async () => {
    const rows = [suspicious, solid, ...filler]
    const cohort = await publishedCohort(rows, 'four_metrics')
    for (const row of cohort) {
      expect(row.score_factors?.roi_mdd_implausible).toBeUndefined()
      expect(row.score_factors?.small_capital).toBeUndefined()
    }
    const expected = computeArenaScoresV4(
      rows.map((t) => ({
        roi: t.roi!,
        pnl: t.pnl,
        maxDrawdown: t.max_drawdown,
        winRate: t.win_rate,
        sharpeRatio: t.sharpe_ratio,
        profitFactor: t.profit_factor,
        tradesCount: t.trades_count,
        source: t.source,
      })),
      '30D'
    )
    const got = byId(cohort)
    rows.forEach((t, i) => {
      expect(got.get(t.source_trader_id)!.arena_score).toBe(expected[i].totalScore)
    })
  })
})
