/**
 * Bridge: Convert TraderDetail -> legacy TraderPageData shape.
 * Allows server-side data fetching to use the unified layer without
 * touching the rendering component.
 */

import type { TraderDetail } from './types'
import { normalizeScoreConfidence } from './mappers'
import { quarantineLegacyPositionHistory } from './history-quarantine'
import { compositeArenaScore } from '@/lib/rankings/composite-ranking'
import type { TraderDetailPageData } from '@/lib/contracts/trader-detail'

/**
 * Convert unified TraderDetail to the legacy TraderPageData shape
 * expected by TraderProfileClient.tsx.
 */
export function toTraderPageData(detail: TraderDetail): TraderDetailPageData {
  const t = detail.trader
  const p90 = detail.periods['90D']
  const p30 = detail.periods['30D']
  const p7 = detail.periods['7D']
  // Profile (matches TraderProfile interface)
  const profile = {
    handle: t.handle || t.traderKey,
    id: t.traderKey,
    // Missing source profile counts must remain absent. Treating them as zero
    // makes an unknown public profile field look like a verified count.
    followers: t.followers ?? undefined,
    copiers: t.copiers,
    avatar_url: t.avatarUrl,
    isRegistered: false,
    source: t.platform,
    market_type: t.marketType,
    profile_url: t.profileUrl,
    bio: detail.bio && detail.bio !== 'null' && detail.bio !== 'undefined' ? detail.bio : null,
  }

  // Performance (matches TraderPerformance interface)
  // 90D-labelled fields come ONLY from the 90D period. `t` is the primary
  // period (90D → 30D → 7D fallback, queries.ts), so `?? t.*` here made a
  // 30D-only source render its 30D ROI/score under the 90D tab.
  const performance = {
    has_period_90d: p90 != null,
    roi_90d: p90?.roi ?? null,
    roi_30d: p30?.roi ?? null,
    roi_7d: p7?.roi ?? null,
    pnl: t.pnl,
    // #802: the verified settlement currency of `pnl` (same row); null = unverified.
    pnl_currency: t.pnlCurrency ?? null,
    pnl_7d: p7?.pnl ?? null,
    pnl_30d: p30?.pnl ?? null,
    // Each period's PnL keeps the currency verified for its own ranking row.
    pnl_currency_7d: p7?.pnlCurrency ?? null,
    pnl_currency_30d: p30?.pnlCurrency ?? null,
    win_rate: t.winRate,
    win_rate_7d: p7?.winRate ?? null,
    win_rate_30d: p30?.winRate ?? null,
    max_drawdown: t.maxDrawdown,
    max_drawdown_7d: p7?.maxDrawdown ?? null,
    max_drawdown_30d: p30?.maxDrawdown ?? null,
    trades_count: t.tradesCount,
    arena_score: t.arenaScore,
    arena_score_90d: p90?.arenaScore ?? null,
    arena_score_30d: p30?.arenaScore ?? null,
    arena_score_7d: p7?.arenaScore ?? null,
    // Overall composite (70/25/5): the same rule as /api/rankings?window=composite.
    // Needs a 90D score; a missing 30D/7D is never borrowed from 90D.
    overall_score: compositeArenaScore(
      p90?.arenaScore ?? null,
      p30?.arenaScore ?? null,
      p7?.arenaScore ?? null
    ),
    return_score: t.returnScore,
    return_score_7d: p7?.returnScore ?? null,
    return_score_30d: p30?.returnScore ?? null,
    pnl_score: t.pnlScore,
    pnl_score_7d: p7?.pnlScore ?? null,
    pnl_score_30d: p30?.pnlScore ?? null,
    drawdown_score: t.drawdownScore,
    drawdown_score_7d: p7?.drawdownScore ?? null,
    stability_score: t.stabilityScore,
    stability_score_7d: p7?.stabilityScore ?? null,
    score_confidence: normalizeScoreConfidence(p90?.scoreConfidence),
    score_confidence_7d: normalizeScoreConfidence(p7?.scoreConfidence),
    score_confidence_30d: normalizeScoreConfidence(p30?.scoreConfidence),
    sharpe_ratio: t.sharpeRatio ?? null,
    sharpe_ratio_30d: p30?.sharpeRatio ?? null,
    sharpe_ratio_7d: p7?.sharpeRatio ?? null,
    // Per-period trades count
    trades_count_7d: p7?.tradesCount ?? undefined,
    trades_count_30d: p30?.tradesCount ?? undefined,
    score_penalty: 0,
    // Advanced metrics
    sortinoRatio: t.sortinoRatio ?? null,
    calmarRatio: t.calmarRatio ?? null,
    profitFactor: t.profitFactor ?? null,
    profitability_score: t.profitabilityScore ?? null,
    risk_control_score: t.riskControlScore ?? null,
    execution_score: t.executionScore ?? null,
    // Trading style classification
    tradingStyle: t.tradingStyle ?? null,
  }

  // Similar traders
  const similarTraders = detail.similarTraders.map((st) => ({
    handle: st.handle || st.traderKey,
    id: st.traderKey,
    followers: st.followers ?? undefined,
    avatar_url: st.avatarUrl,
    source: st.platform,
    roi_90d: st.roi,
    arena_score: st.arenaScore,
  }))

  const pageData = {
    profile,
    performance,
    rank: t.rank ?? null,
    rank_board: t.rankBoard ?? null,
    source_trader_id: t.traderKey,
    similarTraders,
    trackedSince: detail.trackedSince,
    lastUpdated: t.lastUpdated ?? null,
  }

  // Stats, equity curve, asset breakdown, portfolio, position history and
  // position summary have no verified source: the quarantine publishes every
  // one of them as unavailable rather than as measured zeroes.
  return quarantineLegacyPositionHistory(pageData)
}
