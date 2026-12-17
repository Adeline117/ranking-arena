/**
 * serving → legacy-tab adapter (trader-detail unification, 2026-06-13).
 *
 * GOAL: every source — legacy AND arena-serving — renders the SAME rich tab
 * frontend (OverviewTab / StatsTab / PortfolioTab). Those tabs are prop-driven
 * and consume the (now @deprecated but still wired) shapes in
 * lib/data/trader-types.ts. This module maps the serving data shapes
 * (records + first-screen + leaderboard scores) onto those legacy props so the
 * serving branch of TraderProfileClient can feed the same rich tabs.
 *
 * ROADMAP
 *   Phase 1 (this file): pure mappers — records → PortfolioItem[] /
 *           PositionHistoryItem[], serving stats+first-screen → TraderProfile /
 *           TraderPerformance. New file, additive, zero wiring → zero risk.
 *   Phase 2: wire into TraderProfileClient's serving branch behind a flag;
 *           feed PortfolioTab + the position-history table first (the paginated
 *           tables users miss most). Validate in an isolated worktree (shared
 *           core file).
 *   Phase 3: Overview/Stats tabs — needs all-timeframe stats (serving fetches
 *           ONE tf at a time; TraderPerformance bundles roi_7d/30d/90d), so the
 *           wiring fetches the 3 core modules in parallel and merges here.
 *
 * Missing fields NULL-collapse (legacy components already tolerate undefined).
 */

import type { PortfolioItem, TraderProfile } from '@/lib/data/trader-types'
import type { PositionHistoryEntry } from '@/lib/data/trader-view-contracts'
import type { ExtendedPerformance } from '@/lib/data/trader-view-contracts'
import { normalizeScoreConfidence } from '@/lib/data/trader/mappers'
import { parseWinRateBasis } from '@/lib/utils/win-rate-basis'

type Row = Record<string, unknown>

export interface ServingScoreRowLike {
  season_id: string
  arena_score: number | null
  arena_score_v3: number | null
  profitability_score: number | null
  risk_control_score: number | null
  execution_score: number | null
  score_completeness: string | number | null
  trading_style: string | null
  style_confidence: number | null
  avg_holding_hours: number | null
  /** #630: published basis of this period's win rate; null/absent = per trade. */
  win_rate_basis?: string | null
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : (v as number)
  return Number.isFinite(n) ? n : 0
}
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v))

/** 'long'/'short' | 'buy'/'sell' | 'LONG' → 'long' | 'short'. */
function toDirection(v: unknown): 'long' | 'short' {
  const s = str(v).toLowerCase()
  return s === 'short' || s === 'sell' ? 'short' : 'long'
}

/** Serving `positions` records → legacy PortfolioItem (current holdings).
 *
 *  PortfolioItem.invested / .pnl are PERCENTAGES (legacy trader_portfolio
 *  weight_pct / pnl_pct semantics — PortfolioCurrentView renders `%`), while
 *  serving position rows carry USD absolutes (margin / unrealized_pnl /
 *  notional). Derive:
 *    weight% = |notional| share of Σ|notional| — NOT margin share (cross-margin
 *              rows report margin:0) — clamped to [0,100];
 *    pnl%    = exchange-reported roe, else unrealized_pnl/margin, else
 *              unrealized_pnl/|notional| (cross rows), else NaN → the view's
 *              Number.isFinite guard renders '—'. */
export function positionsToPortfolio(rows: Row[]): PortfolioItem[] {
  const notionalOf = (r: Row): number => {
    const explicit = Math.abs(num(r.notional))
    if (explicit > 0) return explicit
    return num(r.mark_price ?? r.price) * Math.abs(num(r.size))
  }
  const totalNotional = rows.reduce((sum, r) => sum + notionalOf(r), 0)
  return rows.map((r) => {
    const markPrice = num(r.mark_price ?? r.price)
    const size = num(r.size)
    const margin = num(r.margin)
    const upnl = num(r.unrealized_pnl ?? r.pnl)
    const notional = notionalOf(r)
    const pnlPct =
      r.roe != null
        ? num(r.roe)
        : margin > 0
          ? (upnl / margin) * 100
          : notional > 0
            ? (upnl / notional) * 100
            : NaN
    const weightPct =
      totalNotional > 0 ? Math.min(Math.max((notional / totalNotional) * 100, 0), 100) : NaN
    return {
      market: str(r.symbol ?? r.market),
      direction: toDirection(r.side ?? r.direction),
      invested: weightPct,
      pnl: pnlPct,
      value: markPrice && size ? markPrice * size : num(r.value),
      price: markPrice,
    }
  })
}

/** Serving `position_history` records → legacy PositionHistoryEntry (closed),
 *  the shape the StatsTab + PortfolioTab history tables consume. Fields the
 *  serving record doesn't carry (positionType / marginMode / maxPositionSize)
 *  NULL-collapse to sane defaults (the tables tolerate empty strings / 0). */
export function historyToPositionHistory(rows: Row[]): PositionHistoryEntry[] {
  return rows.map((r) => {
    const entry = num(r.entry_price ?? r.entryPrice)
    const exit = num(r.exit_price ?? r.exitPrice)
    // serving stores realized_pnl (absolute); derive % when a notional exists,
    // else fall back to a precomputed pct field if the raw row carried one.
    const realizedPnl = num(r.realized_pnl ?? r.pnl)
    const size = num(r.size ?? r.closed_size)
    const notional = entry && size ? entry * size : 0
    // Prefer the exchange-reported ROI (arena_records_page surfaces raw->>'roi'),
    // then a precomputed pct, then derive from realized_pnl / notional.
    const pnlPct =
      r.roi != null
        ? num(r.roi)
        : r.realized_pnl_pct != null
          ? num(r.realized_pnl_pct)
          : notional
            ? (realizedPnl / notional) * 100
            : 0
    return {
      symbol: str(r.symbol),
      direction: toDirection(r.side ?? r.direction),
      positionType: str(r.position_type ?? r.contract_type) || 'perpetual',
      marginMode: str(r.margin_mode),
      openTime: str(r.opened_at ?? r.openTime),
      closeTime: str(r.closed_at ?? r.closeTime),
      entryPrice: entry,
      exitPrice: exit,
      maxPositionSize: num(r.max_open_interest ?? r.max_position_size ?? r.size ?? r.closed_size),
      closedSize: size,
      pnlUsd: realizedPnl,
      pnlPct,
      status: str(r.status) || 'closed',
    }
  })
}

export interface ServingProfileInput {
  exchangeTraderId: string
  nickname: string | null
  avatarMirrorUrl: string | null
  source: string
  copierCount?: number | null
  /** Arena follower count from the published ranking row. */
  arenaFollowers?: number | null
  bio?: string | null
}

/** first-screen identity → legacy TraderProfile. */
export function servingToTraderProfile(input: ServingProfileInput): TraderProfile {
  return {
    handle: input.exchangeTraderId,
    display_name: input.nickname,
    id: input.exchangeTraderId,
    trader_key: input.exchangeTraderId,
    bio: input.bio ?? undefined,
    copiers: input.copierCount ?? undefined,
    followers: input.arenaFollowers ?? undefined,
    avatar_url: input.avatarMirrorUrl ?? undefined,
    source: input.source,
    isRegistered: false,
  }
}

/** Attach each leaderboard score row to its matching timeframe without 90D leakage. */
export function applyServingScoresToPerformance(
  performance: ExtendedPerformance,
  scores: ServingScoreRowLike[] | undefined
): ExtendedPerformance {
  const p = performance as Record<string, unknown>
  for (const row of scores ?? []) {
    if (row.season_id !== '7D' && row.season_id !== '30D' && row.season_id !== '90D') continue
    const suffix = row.season_id === '7D' ? '_7d' : row.season_id === '30D' ? '_30d' : ''
    if (row.arena_score != null) p[`arena_score${suffix || '_90d'}`] = Number(row.arena_score)
    if (row.arena_score_v3 != null)
      p[`arena_score_v3${suffix || '_90d'}`] = Number(row.arena_score_v3)
    if (row.profitability_score != null)
      p[`return_score${suffix}`] = Number(row.profitability_score)
    if (row.risk_control_score != null) p[`pnl_score${suffix}`] = Number(row.risk_control_score)

    const confidence = normalizeScoreConfidence(row.score_completeness)
    if (confidence != null) p[`score_confidence${suffix}`] = confidence

    const winRateBasis = parseWinRateBasis(row.win_rate_basis)
    if (winRateBasis) {
      performance.winRateBases = { ...performance.winRateBases, [row.season_id]: winRateBasis }
    }

    if (row.season_id === '90D') {
      if (row.arena_score != null) p.arena_score = Number(row.arena_score)
      if (row.profitability_score != null) p.profitability_score = Number(row.profitability_score)
      if (row.risk_control_score != null) p.risk_control_score = Number(row.risk_control_score)
      if (row.execution_score != null) p.execution_score = Number(row.execution_score)
      if (row.trading_style != null) p.trading_style = row.trading_style
      if (row.style_confidence != null) p.style_confidence = Number(row.style_confidence)
      if (row.avg_holding_hours != null) p.avg_holding_hours = Number(row.avg_holding_hours)
    }
  }
  return performance
}
