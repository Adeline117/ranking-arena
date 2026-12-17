import {
  positionsToPortfolio,
  historyToPositionHistory,
  servingToTraderProfile,
  applyServingScoresToPerformance,
} from '../legacy-adapter'

describe('serving → legacy adapter', () => {
  it('maps positions records to PortfolioItem — invested/pnl are PERCENTAGES, not USD', () => {
    const [item] = positionsToPortfolio([
      { symbol: 'BTCUSDT', side: 'SELL', size: 2, mark_price: 100, unrealized_pnl: -5, margin: 40 },
    ])
    expect(item).toEqual({
      market: 'BTCUSDT',
      direction: 'short',
      invested: 100, // sole position → 100% of Σ|notional|
      pnl: -12.5, // no roe → unrealized_pnl / margin × 100
      value: 200,
      price: 100,
    })
  })

  it('prefers exchange-reported roe for pnl%, weights by |notional| share', () => {
    const items = positionsToPortfolio([
      {
        symbol: 'BTCUSDT',
        side: 'short',
        size: -1,
        mark_price: 60000,
        notional: -60000,
        margin: 10000,
        unrealized_pnl: 10500,
        roe: 105.01,
      },
      {
        // cross-margin: margin 0, roe null → pnl% falls back to upnl/|notional|
        symbol: 'ETHUSDT',
        side: 'short',
        size: -10,
        mark_price: 2000,
        notional: -20000,
        margin: 0,
        unrealized_pnl: 400,
        roe: null,
      },
    ])
    expect(items[0].pnl).toBe(105.01)
    expect(items[0].invested).toBe(75) // 60k / 80k
    expect(items[1].pnl).toBeCloseTo(2, 5) // 400 / 20000 × 100
    expect(items[1].invested).toBe(25) // 20k / 80k
  })

  it('NaN-collapses pnl%/weight% when margin, roe AND notional are all absent', () => {
    const [item] = positionsToPortfolio([{ symbol: 'X', side: 'long', unrealized_pnl: 5 }])
    expect(Number.isNaN(item.pnl)).toBe(true) // view renders '—'
    expect(Number.isNaN(item.invested)).toBe(true)
  })

  it('maps position_history records, deriving pnlPct from notional when absent', () => {
    const [h] = historyToPositionHistory([
      {
        symbol: 'ETHUSDT',
        side: 'long',
        entry_price: 100,
        exit_price: 110,
        size: 10,
        realized_pnl: 100, // notional 100×10=1000 → 10%
        opened_at: '2026-06-01T00:00:00Z',
        closed_at: '2026-06-02T00:00:00Z',
      },
    ])
    expect(h.symbol).toBe('ETHUSDT')
    expect(h.direction).toBe('long')
    expect(h.entryPrice).toBe(100)
    expect(h.exitPrice).toBe(110)
    expect(h.pnlPct).toBeCloseTo(10, 5)
    expect(h.openTime).toBe('2026-06-01T00:00:00Z')
  })

  it('prefers an explicit realized_pnl_pct over the derived value', () => {
    const [h] = historyToPositionHistory([
      { symbol: 'X', side: 'short', entry_price: 1, exit_price: 1, size: 1, realized_pnl_pct: 42 },
    ])
    expect(h.pnlPct).toBe(42)
    expect(h.direction).toBe('short')
  })

  it('maps first-screen identity to TraderProfile', () => {
    const p = servingToTraderProfile({
      exchangeTraderId: 'abc123',
      nickname: 'Whale',
      avatarMirrorUrl: 'https://x/a.png',
      source: 'binance_futures',
      copierCount: 200,
    })
    expect(p.handle).toBe('abc123')
    expect(p.id).toBe('abc123')
    expect(p.display_name).toBe('Whale')
    expect(p.copiers).toBe(200)
    expect(p.followers).toBeUndefined()
    expect(p.source).toBe('binance_futures')
    expect(p.isRegistered).toBe(false)
  })

  it('carries the published Arena follower count into TraderProfile.followers', () => {
    const p = servingToTraderProfile({
      exchangeTraderId: 'abc123',
      nickname: 'Whale',
      avatarMirrorUrl: null,
      source: 'binance_futures',
      arenaFollowers: 12,
    })
    expect(p.followers).toBe(12)
  })

  it('attaches serving score confidence to the exact timeframe', () => {
    const perf = applyServingScoresToPerformance({}, [
      {
        season_id: '7D',
        arena_score: 10,
        arena_score_v3: null,
        profitability_score: 0,
        risk_control_score: 20,
        execution_score: null,
        score_completeness: 'partial',
        trading_style: null,
        style_confidence: null,
        avg_holding_hours: null,
      },
      {
        season_id: '30D',
        arena_score: 30,
        arena_score_v3: null,
        profitability_score: 40,
        risk_control_score: 50,
        execution_score: null,
        score_completeness: 'insufficient',
        trading_style: null,
        style_confidence: null,
        avg_holding_hours: null,
      },
      {
        season_id: '90D',
        arena_score: 60,
        arena_score_v3: null,
        profitability_score: 70,
        risk_control_score: 80,
        execution_score: 90,
        score_completeness: 'full',
        trading_style: 'swing_trader',
        style_confidence: 0.9,
        avg_holding_hours: 12,
      },
    ])

    expect(perf).toMatchObject({
      return_score_7d: 0,
      score_confidence_7d: 'partial',
      score_confidence_30d: 'insufficient',
      score_confidence: 'full',
      profitability_score: 70,
      risk_control_score: 80,
      execution_score: 90,
    })
  })

  it('keys the published win-rate basis to its own period only (#630)', () => {
    const row = {
      arena_score: 10,
      arena_score_v3: null,
      profitability_score: null,
      risk_control_score: null,
      execution_score: null,
      score_completeness: 'partial',
      trading_style: null,
      style_confidence: null,
      avg_holding_hours: null,
    }
    const perf = applyServingScoresToPerformance({}, [
      { ...row, season_id: '7D', win_rate_basis: 'profitable_days' },
      { ...row, season_id: '30D', win_rate_basis: null },
      // A basis the UI does not know is the per-trade default.
      { ...row, season_id: '90D', win_rate_basis: 'income_events' },
    ])
    expect(perf.winRateBases).toEqual({ '7D': 'profitable_days' })
    expect(applyServingScoresToPerformance({}, [{ ...row, season_id: '90D' }])).not.toHaveProperty(
      'winRateBases'
    )
  })

  it('does not promote invalid serving confidence to a timeframe', () => {
    const perf = applyServingScoresToPerformance({}, [
      {
        season_id: '7D',
        arena_score: null,
        arena_score_v3: null,
        profitability_score: null,
        risk_control_score: null,
        execution_score: null,
        score_completeness: 'corrupt',
        trading_style: null,
        style_confidence: null,
        avg_holding_hours: null,
      },
    ])

    expect(perf.score_confidence_7d).toBeUndefined()
  })

  it('ignores unknown serving score timeframes instead of treating them as 90D', () => {
    const perf = applyServingScoresToPerformance({}, [
      {
        season_id: 'ALL',
        arena_score: 99,
        arena_score_v3: 99,
        profitability_score: 99,
        risk_control_score: 99,
        execution_score: 99,
        score_completeness: 'full',
        trading_style: null,
        style_confidence: null,
        avg_holding_hours: null,
      },
    ])

    expect(perf).toEqual({})
  })
})
