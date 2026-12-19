import {
  applyHeaderPeriod,
  headerExchangeMdd,
  headerLegacyPnl,
  headerPublishedPnl,
  headerSupportingMetrics,
  headerWinRateBasis,
  ninetyDayHeadline,
  resolveHeadline,
  servingHeaderPerformance,
} from '../header-period'
import type { TraderHeaderAccountMetrics } from '@/app/components/trader/linked-account-view'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

const base: TraderHeaderAccountMetrics = {
  roi90d: 90,
  headlineWindow: undefined,
  arenaScore: 81,
  scoreConfidence: 'full',
  tradesCount: 300,
  rank: 5,
  platform: 'binance_futures',
  traderKey: 'k',
  tradingStyle: null,
  lastUpdated: '2026-11-12T00:00:00.000Z',
  isBot: false,
}

function entry(timeframe: 7 | 30 | 90, rank: number | null, roi: number | null) {
  return {
    timeframe,
    rank,
    rankingVisibility: 'verified',
    rankingVisibilityReason: null,
    headlineRoi: roi,
    headlinePnl: null,
    headlineWinRate: null,
    extras: {},
    provenance: { source: 'binance_futures', asOf: '2026-11-12T00:00:00.000Z' },
  } as TraderFirstScreen['entries'][number]
}

const performance = {
  roi_7d: 7,
  roi_30d: 30,
  arena_score_7d: 44,
  arena_score_30d: 66,
  score_confidence_7d: 'partial' as const,
  score_confidence_30d: 'full' as const,
  trades_count_7d: 12,
  trades_count_30d: 70,
}

describe('applyHeaderPeriod — trader header follows the selected period', () => {
  it('keeps the existing 90D headline untouched', () => {
    expect(
      applyHeaderPeriod('90D', base, {
        performance,
        entries: [entry(7, 9, 7.5)],
        accountDetailReady: true,
      })
    ).toBe(base)
  })

  it('uses the 30D score, ROI, rank and window when 30D is selected', () => {
    expect(
      applyHeaderPeriod('30D', base, {
        performance,
        entries: [entry(90, 5, 90), entry(30, 21, 31.5)],
        accountDetailReady: true,
      })
    ).toMatchObject({
      arenaScore: 66,
      roi90d: 31.5,
      rank: 21,
      headlineWindow: '30d',
      scoreConfidence: 'full',
      tradesCount: 70,
    })
  })

  it("dates the selected period with that period's capture, never another board's (#1052)", () => {
    const sevenDay = {
      ...entry(7, 9, 7.5),
      provenance: { source: 'binance_futures', asOf: '2026-11-10T06:00:00.000Z' },
    }
    const input = { performance, accountDetailReady: true }

    expect(
      applyHeaderPeriod('7D', base, { ...input, entries: [entry(30, 21, 31.5), sevenDay] })
        .lastUpdated
    ).toBe('2026-11-10T06:00:00.000Z')
    // A serving account with no 7D entry has no 7D figures and no 7D time.
    expect(
      applyHeaderPeriod('7D', base, { ...input, entries: [entry(30, 21, 31.5)] }).lastUpdated
    ).toBeUndefined()
    // An account without first-screen entries keeps its account-level time.
    expect(applyHeaderPeriod('7D', base, { ...input, entries: undefined }).lastUpdated).toBe(
      base.lastUpdated
    )
  })

  it('never borrows the 90D rank or score for 7D when that period is missing', () => {
    const result = applyHeaderPeriod('7D', base, {
      performance: { roi_30d: 30 },
      entries: [entry(90, 5, 90)],
      accountDetailReady: true,
    })
    expect(result).toMatchObject({
      arenaScore: null,
      roi90d: undefined,
      rank: null,
      headlineWindow: '7d',
      tradesCount: null,
    })
  })

  it('does not take a rank from serving entries before the account detail is ready', () => {
    const result = applyHeaderPeriod('7D', base, {
      performance,
      entries: [entry(7, 9, 7.5)],
      accountDetailReady: false,
    })
    expect(result.rank).toBeNull()
    expect(result.roi90d).toBe(7)
  })
})

describe('90D header — every 90D-labelled value comes from 90D (P1-3)', () => {
  // A 30D-only trader: the unsuffixed primary-period fields are 30D values.
  const thirtyOnly = {
    has_period_90d: false,
    arena_score: 66,
    arena_score_30d: 66,
    roi_30d: 30,
    roi_7d: 7,
    trades_count: 70,
    trades_count_30d: 70,
    score_confidence_30d: 'full' as const,
  }

  it('ninetyDayHeadline never borrows the primary-period score or a 30D/7D ROI', () => {
    const none = {
      arena_score: null,
      roi: null,
      pnl: null,
      pnl_currency: null,
      win_rate: null,
      max_drawdown: null,
    }
    // A 30D-only row's currency never travels to the (absent) 90D PnL either.
    expect(
      ninetyDayHeadline({
        ...thirtyOnly,
        pnl: 300,
        pnl_currency: 'USDT',
        win_rate: 55,
        max_drawdown: 12,
      })
    ).toEqual(none)
    expect(
      ninetyDayHeadline({
        has_period_90d: true,
        arena_score_90d: 81,
        roi_90d: 90,
        pnl: 900,
        pnl_currency: 'USDT',
        win_rate: 61,
        max_drawdown: 9,
      })
    ).toEqual({
      arena_score: 81,
      roi: 90,
      pnl: 900,
      pnl_currency: 'USDT',
      win_rate: 61,
      max_drawdown: 9,
    })
    // An unverified or malformed unit fails closed.
    expect(
      ninetyDayHeadline({ roi_90d: 90, pnl: 900, pnl_currency: 'BTC' }).pnl_currency
    ).toBeNull()
    expect(ninetyDayHeadline({ roi_90d: 90, pnl: 900 }).pnl_currency).toBeNull()
    expect(ninetyDayHeadline(null)).toEqual(none)
  })

  it('shows — (null/undefined) under the 90D label for a trader without a 90D row', () => {
    const headline = resolveHeadline({
      performance: thirtyOnly,
      headlineWindow: undefined,
      visible: ninetyDayHeadline(thirtyOnly),
      accountDetailReady: true,
    })
    expect(headline).toEqual({
      roi90d: undefined,
      headlineWindow: undefined,
      arenaScore: null,
      scoreConfidence: null,
      tradesCount: null,
    })
    // The header pipeline keeps it: 90D selection returns the base untouched.
    const header = applyHeaderPeriod(
      '90D',
      { ...base, ...headline },
      { performance: thirtyOnly, entries: [], accountDetailReady: true }
    )
    expect(header.arenaScore).toBeNull()
    expect(header.roi90d).toBeUndefined()
  })

  it('uses the 90D score, ROI, confidence and trades when the 90D row exists', () => {
    expect(
      resolveHeadline({
        performance: {
          has_period_90d: true,
          arena_score: 81,
          arena_score_90d: 81,
          roi_90d: 90,
          roi_30d: 30,
          score_confidence: 'full',
          trades_count: 300,
        },
        headlineWindow: '90d',
        visible: { roi: 90 },
        accountDetailReady: true,
      })
    ).toEqual({
      roi90d: 90,
      headlineWindow: '90d',
      arenaScore: 81,
      scoreConfidence: 'full',
      tradesCount: 300,
    })
  })

  it('a serving headline from the 30D board takes every value from 30D, not 90D', () => {
    expect(
      resolveHeadline({
        performance: { ...thirtyOnly, arena_score_90d: 99 },
        headlineWindow: '30d',
        visible: { roi: 31.5 },
        accountDetailReady: true,
      })
    ).toEqual({
      roi90d: 31.5,
      headlineWindow: '30d',
      arenaScore: 66,
      scoreConfidence: 'full',
      tradesCount: 70,
    })
  })

  it('ignores the visible headline until the account detail is ready', () => {
    expect(
      resolveHeadline({
        performance: null,
        headlineWindow: undefined,
        visible: { roi: 90, arena_score: 81 },
        accountDetailReady: false,
      })
    ).toMatchObject({ roi90d: undefined, arenaScore: null })
  })
})

describe('headerSupportingMetrics — first-screen cards share the header window (#694)', () => {
  const visible = { pnl: 2_160_000, win_rate: 55.5, max_drawdown: 12.3 }
  const perf = { pnl_7d: 1200, win_rate_7d: 40, max_drawdown_7d: null, pnl_30d: null }

  it('uses the visible headline record for 90D', () => {
    expect(
      headerSupportingMetrics('90D', { visible, performance: perf, accountDetailReady: true })
    ).toEqual({ pnl: 2_160_000, winRate: 55.5, maxDrawdown: 12.3 })
  })

  it('uses only the selected period for 7D/30D and keeps missing values null', () => {
    expect(
      headerSupportingMetrics('7D', { visible, performance: perf, accountDetailReady: true })
    ).toEqual({ pnl: 1200, winRate: 40, maxDrawdown: null })
    expect(
      headerSupportingMetrics('30D', { visible, performance: perf, accountDetailReady: true })
    ).toEqual({ pnl: null, winRate: null, maxDrawdown: null })
  })

  it('shows nothing before the account detail is ready', () => {
    expect(
      headerSupportingMetrics('90D', { visible, performance: perf, accountDetailReady: false })
    ).toEqual({ pnl: null, winRate: null, maxDrawdown: null })
  })
})

describe('servingHeaderPerformance — serving header score from the ranking rows (#799)', () => {
  // Live 2026-11-30: binance_futures 5008273081378616064, board rank 30,
  // servingScores carries 90D 92.32 but the header/card showed "—".
  const row = (season_id: string, arena_score: number | null, idle_window = false) => ({
    season_id,
    idle_window,
    arena_score,
    arena_score_v3: null,
    profitability_score: 66,
    risk_control_score: 20,
    execution_score: 68,
    score_completeness: 'full',
    trading_style: null,
    style_confidence: null,
    avg_holding_hours: null,
  })

  it('returns null when there are no ranking rows', () => {
    expect(servingHeaderPerformance(undefined)).toBeNull()
    expect(servingHeaderPerformance([])).toBeNull()
  })

  it('feeds the published 90D score into the 90D header headline', () => {
    const performance = servingHeaderPerformance([row('90D', 92.32)])
    const headline = resolveHeadline({
      performance,
      headlineWindow: '90d',
      visible: { roi: 164.1814 },
      accountDetailReady: true,
    })
    expect(headline).toMatchObject({ arenaScore: 92.32, roi90d: 164.1814, headlineWindow: '90d' })
    expect(
      applyHeaderPeriod(
        '90D',
        { ...base, ...headline },
        {
          performance,
          entries: [entry(90, 30, 164.1814)],
          accountDetailReady: true,
        }
      ).arenaScore
    ).toBe(92.32)
  })

  it('never puts the 90D score under a 7D/30D label', () => {
    const performance = servingHeaderPerformance([row('90D', 92.32)])
    const header = applyHeaderPeriod('30D', base, {
      performance,
      entries: [entry(90, 30, 164.1814)],
      accountDetailReady: true,
    })
    expect(header.arenaScore).toBeNull()
  })

  it('uses each period row for its own period', () => {
    const performance = servingHeaderPerformance([row('90D', 92.32), row('7D', 40)])
    expect(
      applyHeaderPeriod('7D', base, { performance, entries: [], accountDetailReady: true })
        .arenaScore
    ).toBe(40)
  })

  it('an idle row (null score) yields no score', () => {
    const performance = servingHeaderPerformance([row('90D', null, true)])
    expect(
      resolveHeadline({
        performance,
        headlineWindow: '90d',
        visible: { roi: 0 },
        accountDetailReady: true,
      }).arenaScore
    ).toBeNull()
  })
})

describe('first-screen 90D cards of a trader with only a 30D row (#847)', () => {
  // What the reader returns after falling back to the 30D row.
  const thirtyOnlyRow = {
    has_period_90d: false,
    arena_score: 70,
    arena_score_90d: null,
    roi_90d: null,
    roi_30d: 30,
    pnl: 300,
    pnl_currency: 'USDT',
    pnl_30d: 300,
    win_rate: 55,
    win_rate_30d: 55,
    max_drawdown: 12,
    max_drawdown_30d: 12,
  }

  it('the server headline carries no 30D win rate or drawdown under the 90D label', () => {
    expect(ninetyDayHeadline(thirtyOnlyRow)).toEqual({
      arena_score: null,
      roi: null,
      pnl: null,
      pnl_currency: null,
      win_rate: null,
      max_drawdown: null,
    })
  })

  it('the 90D cards show "—" (null) while the 30D cards show the 30D values', () => {
    const input = {
      visible: ninetyDayHeadline(thirtyOnlyRow),
      performance: thirtyOnlyRow,
      accountDetailReady: true,
    }
    expect(headerSupportingMetrics('90D', input)).toEqual({
      pnl: null,
      winRate: null,
      maxDrawdown: null,
    })
    expect(headerSupportingMetrics('30D', input)).toEqual({
      pnl: 300,
      winRate: 55,
      maxDrawdown: 12,
    })
  })

  it('a real 90D row keeps its win rate and drawdown', () => {
    expect(
      ninetyDayHeadline({ has_period_90d: true, roi_90d: 90, win_rate: 61, max_drawdown: 9 })
    ).toMatchObject({ win_rate: 61, max_drawdown: 9 })
  })
})

describe('headerLegacyPnl (#847)', () => {
  it('90D keeps the verified currency of the published row', () => {
    expect(
      headerLegacyPnl('90D', { visible: { pnl_currency: 'USDT' }, supportingPnl: 200_000 })
    ).toEqual({ pnl: 200_000, currency: 'USDT' })
  })

  it('an unverified 90D currency stays withheld', () => {
    expect(
      headerLegacyPnl('90D', { visible: { pnl_currency: null }, supportingPnl: 200_000 })
    ).toEqual({ pnl: 200_000, currency: null })
    expect(headerLegacyPnl('90D', { visible: { pnl_currency: 'BTC' }, supportingPnl: 5 })).toEqual({
      pnl: 5,
      currency: null,
    })
  })

  it('7D / 30D period stats never borrow the 90D currency', () => {
    const input = { visible: { pnl_currency: 'USDT' }, supportingPnl: 12 }
    expect(headerLegacyPnl('7D', input)).toEqual({ pnl: 12, currency: null })
    expect(headerLegacyPnl('30D', input)).toEqual({ pnl: 12, currency: null })
  })

  it('a trader with only a 30D row shows "—" under 90D, never the 30D PnL or its currency', () => {
    // The reader fell back to the 30D row: pnl / pnl_currency are 30D values.
    const thirtyOnlyRow = { has_period_90d: false, pnl: 300, pnl_currency: 'USDT', pnl_30d: 300 }
    expect(
      headerLegacyPnl('90D', {
        visible: { pnl_currency: 'USDT' },
        supportingPnl: 300,
        performance: thirtyOnlyRow,
      })
    ).toEqual({ pnl: null, currency: null })
    // The server-built 90D headline withholds both as well.
    expect(ninetyDayHeadline(thirtyOnlyRow)).toMatchObject({ pnl: null, pnl_currency: null })
    // A real 90D row still shows.
    expect(
      headerLegacyPnl('90D', {
        visible: { pnl_currency: 'USDT' },
        supportingPnl: 900,
        performance: { has_period_90d: true },
      })
    ).toEqual({ pnl: 900, currency: 'USDT' })
  })

  it('no currency without a value', () => {
    expect(
      headerLegacyPnl('90D', { visible: { pnl_currency: 'USDT' }, supportingPnl: null })
    ).toEqual({ pnl: null, currency: null })
  })
})

describe('headerPublishedPnl (#802)', () => {
  const entry = (timeframe: 7 | 30 | 90, headlinePnl: { value: number; currency: 'USDT' } | null) =>
    ({ timeframe, headlinePnl }) as unknown as TraderFirstScreen['entries'][number]
  const entries = [entry(7, { value: -20, currency: 'USDT' }), entry(30, null)]

  it('90D follows the headline PnL and its verified currency', () => {
    expect(
      headerPublishedPnl('90D', {
        visible: { pnl: 82_200, pnl_currency: 'USDT' },
        entries,
        accountDetailReady: true,
      })
    ).toEqual({ pnl: 82_200, currency: 'USDT' })
  })

  it("7D / 30D take that period's published PnL only", () => {
    const input = {
      visible: { pnl: 82_200, pnl_currency: 'USDT' },
      entries,
      accountDetailReady: true,
    }
    expect(headerPublishedPnl('7D', input)).toEqual({ pnl: -20, currency: 'USDT' })
    expect(headerPublishedPnl('30D', input)).toEqual({ pnl: null, currency: null })
  })

  it('shows nothing before the account detail is ready', () => {
    expect(
      headerPublishedPnl('90D', {
        visible: { pnl: 82_200, pnl_currency: 'USDT' },
        entries,
        accountDetailReady: false,
      })
    ).toEqual({ pnl: null, currency: null })
  })
})

describe('headerWinRateBasis (#825)', () => {
  const entry = (timeframe: number, extras: Record<string, unknown>) =>
    ({ timeframe, extras }) as unknown as TraderFirstScreen['entries'][number]

  it('labels a profitable-days win rate from the published score rows', () => {
    expect(
      headerWinRateBasis('90D', {
        headlineWindow: undefined,
        performance: { winRateBases: { '90D': 'profitable_days' } },
        entries: [],
        accountDetailReady: true,
      })
    ).toBe('profitable_days')
  })

  it('reads the headline window under 90D and falls back to the first-screen entry', () => {
    expect(
      headerWinRateBasis('90D', {
        headlineWindow: '30d',
        performance: null,
        entries: [entry(90, {}), entry(30, { win_rate_basis: 'profitable_days' })],
        accountDetailReady: true,
      })
    ).toBe('profitable_days')
  })

  it('is null for a per-trade, absent or unknown basis and before the detail is ready', () => {
    const input = {
      headlineWindow: undefined,
      performance: { winRateBases: { '7D': 'profitable_days' as const } },
      entries: [entry(90, { win_rate_basis: 'per_trade' })],
      accountDetailReady: true,
    }
    expect(headerWinRateBasis('90D', input)).toBeNull()
    expect(headerWinRateBasis('30D', input)).toBeNull()
    expect(headerWinRateBasis('7D', { ...input, accountDetailReady: false })).toBeNull()
    expect(headerWinRateBasis('7D', input)).toBe('profitable_days')
  })
})

describe('headerExchangeMdd (#1624, #1658)', () => {
  const entry = (timeframe: number, extras: Record<string, unknown>) =>
    ({ timeframe, extras }) as unknown as TraderFirstScreen['entries'][number]
  const entries = [
    entry(90, { exchange_mdd_roi_points: 208.94 }),
    entry(30, { exchange_mdd_roi_points: 150 }),
    entry(7, {}),
  ]

  it('reads the entry of the window the drawdown card shows', () => {
    const input = { headlineWindow: undefined, entries, accountDetailReady: true }
    expect(headerExchangeMdd('90D', input)).toEqual({ value: 208.94, basis: 'htx' })
    expect(headerExchangeMdd('30D', input)).toEqual({ value: 150, basis: 'htx' })
    expect(headerExchangeMdd('7D', input)).toBeNull()
    // Under 90D a 30D headline keeps its own window.
    expect(headerExchangeMdd('90D', { ...input, headlineWindow: '30d' })).toEqual({
      value: 150,
      basis: 'htx',
    })
  })

  it('is null with a published drawdown, without entries and before the detail is ready', () => {
    expect(
      headerExchangeMdd('90D', {
        headlineWindow: undefined,
        entries: [entry(90, { mdd: 42, exchange_mdd_roi_points: 208.94 })],
        accountDetailReady: true,
      })
    ).toBeNull()
    expect(
      headerExchangeMdd('90D', {
        headlineWindow: undefined,
        entries: undefined,
        accountDetailReady: true,
      })
    ).toBeNull()
    expect(
      headerExchangeMdd('90D', {
        headlineWindow: undefined,
        entries,
        accountDetailReady: false,
      })
    ).toBeNull()
  })

  it('reads Phemex’s capped value per window (#1658)', () => {
    const input = {
      headlineWindow: undefined,
      entries: [entry(90, {}), entry(30, { exchange_mdd_capped: 100 })],
      accountDetailReady: true,
    }
    expect(headerExchangeMdd('30D', input)).toEqual({ value: 100, basis: 'exchange_capped' })
    expect(headerExchangeMdd('90D', input)).toBeNull()
    expect(
      headerExchangeMdd('30D', {
        ...input,
        entries: [entry(30, { mdd: 40, exchange_mdd_capped: 100 })],
      })
    ).toBeNull()
  })
})
