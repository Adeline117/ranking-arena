/**
 * @jest-environment node
 *
 * #1621 PR-B2: the score row's style_categories (style-categories@1,
 * 20261219211736) is parsed strictly, carried to the TraderRow, and written
 * into score_factors.style_categories. It never changes a score, a rank, the
 * cohort or any other score_factors key.
 */

jest.mock('@/lib/rankings/publication/scoring-helpers', () => ({
  ...jest.requireActual('@/lib/rankings/publication/scoring-helpers'),
  applyArenaFollowers: async () => ({ applied: 0, uniqueAccounts: 0 }),
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

import {
  SourcePublicationEvidenceError,
  parseSourcePublicationEvidence,
} from '../source-publication-evidence'
import { mapArenaScoreRowToTraderRow } from '../arena-score-row-mapper'
import { scoreTraders, styleCategoriesFactor, type ScoredTrader } from '../score-traders'
import type { TraderRow } from '../trader-row'
import type { PublicRankingRowEligibility } from '@/lib/rankings/publication-policy'

const NOW = new Date('2026-07-22T00:00:00.000Z')

function scoreRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'alpha',
    market_type: 'futures',
    trader_key: 'trader-1',
    board_rank: 1,
    roi_pct: 12.5,
    pnl_usd: 250,
    win_rate: 60,
    max_drawdown: 8,
    copiers: 4,
    trades_count: 20,
    sharpe_ratio: 1.2,
    sortino_ratio: 1.4,
    calmar_ratio: 1.1,
    volatility_pct: 15,
    trader_kind: null,
    handle: 'Alpha',
    avatar_url: null,
    currency: 'USDT',
    as_of: '2026-07-21T22:30:00.000Z',
    board_as_of: '2026-07-21T23:00:00.000Z',
    ...overrides,
  }
}

const physicalBoard = {
  registry_slug: 'alpha-futures',
  filter_source: 'alpha',
  window: '30D',
  snapshot_id: 101,
  scraped_at: '2026-07-21T23:00:00.000Z',
  actual_count: 1,
  entry_count: 1,
  rank_limit: 1000,
  rank_limited_entry_count: 1,
  evidence_status: 'passed',
  latest_passed_tie_count: 1,
  latest_attempt_id: 101,
  latest_attempt_scraped_at: '2026-07-21T23:00:00.000Z',
  latest_attempt_passed: true,
}

function parse(row: Record<string, unknown>) {
  return parseSourcePublicationEvidence(
    { scoreRows: [row], physicalBoards: [physicalBoard] },
    { window: '30D', rankLimit: 1000, now: NOW, maxAgeHours: 48 }
  )
}

describe('score row style_categories', () => {
  it('accepts a row without the key (bundles older than 20261219211736)', () => {
    const [row] = parse(scoreRow()).freshScoreRows
    expect(row.style_categories).toBeUndefined()
    expect(mapArenaScoreRowToTraderRow(row).style_categories).toBeNull()
  })

  it('accepts NULL and known categories, and carries them to the TraderRow', () => {
    expect(parse(scoreRow({ style_categories: null })).freshScoreRows[0].style_categories).toBe(
      null
    )
    const categories = { holding: 'intraday', frequency: 'high_frequency', risk: 'aggressive' }
    const [row] = parse(scoreRow({ style_categories: categories })).freshScoreRows
    expect(mapArenaScoreRowToTraderRow(row).style_categories).toEqual(categories)
  })

  it.each([
    [{ holding: 'long_term' }],
    [{ holding: 'high_frequency' }],
    [{ mood: 'calm' }],
    ['short_term'],
  ])('rejects a value the database contract never emits: %j', (value) => {
    expect(() => parse(scoreRow({ style_categories: value }))).toThrow(
      SourcePublicationEvidenceError
    )
  })
})

describe('styleCategoriesFactor', () => {
  it('is empty without categories', () => {
    expect(styleCategoriesFactor({})).toEqual({})
    expect(styleCategoriesFactor({ style_categories: null })).toEqual({})
    expect(styleCategoriesFactor({ style_categories: {} })).toEqual({})
  })
  it('carries non-empty categories', () => {
    expect(styleCategoriesFactor({ style_categories: { leverage: 'low_leverage' } })).toEqual({
      style_categories: { leverage: 'low_leverage' },
    })
  })
})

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

const CATEGORIES: Record<string, TraderRow['style_categories']> = {
  a: { holding: 'short_term', risk: 'aggressive' },
  b: {},
  c: null,
  idle: { frequency: 'high_frequency' },
}

function cohort(withCategories: boolean): TraderRow[] {
  const rows = [
    traderRow('a', { roi: 40, pnl: 5_000 }),
    traderRow('b', { roi: 12, pnl: 800, max_drawdown: 30 }),
    traderRow('c', { roi: -5, pnl: -200, win_rate: 40 }),
    traderRow('d', { roi: 3, pnl: 50 }),
    // An idle window under 'roi_pnl': ROI 0 and PnL 0.
    traderRow('idle', { roi: 0, pnl: 0 }),
  ]
  return withCategories
    ? rows.map((row) =>
        row.source_trader_id in CATEGORIES
          ? { ...row, style_categories: CATEGORIES[row.source_trader_id] }
          : row
      )
    : rows
}

function withoutStyle(trader: ScoredTrader) {
  const { style_categories: _ignored, score_factors, ...rest } = trader
  const { style_categories: _alsoIgnored, ...factors } = score_factors ?? {}
  return { ...rest, score_factors: score_factors ? factors : null }
}

describe.each<PublicRankingRowEligibility>(['roi_pnl', 'four_metrics'])(
  'scoreTraders under %s',
  (rowEligibility) => {
    it('writes score_factors.style_categories and changes nothing else', async () => {
      const run = (withCategories: boolean) =>
        scoreTraders(cohort(withCategories), new Map(), new Set(), '30D', {} as never, {
          rowEligibility,
        })
      const plain = await run(false)
      const styled = await run(true)

      // Scores, ranks (the published cohort and its order), eligibility and
      // every other score_factors key are identical.
      expect(styled.scored.map(withoutStyle)).toEqual(plain.scored.map(withoutStyle))
      expect(styled.scoredFiltered.map((t) => [t.source_trader_id, t.arena_score])).toEqual(
        plain.scoredFiltered.map((t) => [t.source_trader_id, t.arena_score])
      )

      const factors = new Map(styled.scored.map((t) => [t.source_trader_id, t.score_factors]))
      expect(factors.get('a')?.style_categories).toEqual({
        holding: 'short_term',
        risk: 'aggressive',
      })
      // Empty or absent: the key is omitted.
      for (const id of ['b', 'c', 'd']) {
        expect(factors.get(id) ?? {}).not.toHaveProperty('style_categories')
      }
      for (const trader of plain.scored) {
        expect(trader.score_factors ?? {}).not.toHaveProperty('style_categories')
      }
      if (rowEligibility === 'roi_pnl') {
        // An idle-window row keeps its categories next to idle_window.
        expect(factors.get('idle')).toMatchObject({
          idle_window: true,
          style_categories: { frequency: 'high_frequency' },
        })
      }
    })
  }
)
