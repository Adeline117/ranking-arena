/**
 * Trading Platform — DB ROW TYPES
 *
 * These types map directly to database table schemas.
 * For frontend/UI code, use UnifiedTrader from './unified-trader'.
 */

// ============================================
// Platform & Window Constants
// ============================================

export const SUPPORTED_PLATFORMS = [
  // CEX futures
  'binance_futures',
  'bybit',
  'bitget_futures',
  'okx_futures',
  'mexc',
  'htx_futures',
  'coinex',
  'bingx',
  'gateio',
  'xt',
  'blofin',
  'btcc',
  'bitfinex',
  'bitunix',
  'toobit',
  'weex',
  'phemex',
  'kucoin',
  // CEX spot
  'binance_spot',
  'bybit_spot',
  'okx_spot',
  // Web3 / DEX
  'binance_web3',
  'okx_web3',
  'hyperliquid',
  'gmx',
  'dydx',
  'gains',
  'jupiter_perps',
  'aevo',
  'drift',
  // Social trading
  'etoro',
  // New platforms (Wave 2)
  'woox',
  'polymarket',
  'copin',
] as const

export type Platform = (typeof SUPPORTED_PLATFORMS)[number]

export const SNAPSHOT_WINDOWS = ['7D', '30D', '90D'] as const
export type SnapshotWindow = (typeof SNAPSHOT_WINDOWS)[number]

export const JOB_TYPES = [
  'full_refresh',
  'profile_only',
  'snapshot_only',
  'timeseries_only',
] as const
export type JobType = (typeof JOB_TYPES)[number]

export const JOB_STATUSES = ['pending', 'running', 'success', 'failed', 'cancelled'] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

/** DB row type */
export interface TraderProfileRow {
  id: string
  platform: Platform
  trader_key: string
  display_name: string | null
  avatar_url: string | null
  profile_url: string | null
  bio: string | null
  /** Source of the bio: 'auto' = generated, 'manual' = user-written, 'exchange' = from exchange API */
  bio_source: 'auto' | 'manual' | 'exchange' | null
  tags: string[]
  followers: number | null
  copiers: number | null
  aum: number | null
  updated_at: string
  last_enriched_at: string | null
  created_at: string
}

export interface SnapshotMetrics {
  roi: number | null
  pnl: number | null
  win_rate: number | null
  max_drawdown: number | null
  trades_count: number | null
  followers: number | null
  copiers: number | null
  aum: number | null
  sharpe_ratio: number | null
  arena_score: number | null
  return_score: number | null
  drawdown_score: number | null
  stability_score: number | null
  score_confidence?: 'full' | 'partial' | 'minimal' | null
  rank: number | null
  // V3 Advanced Metrics
  sortino_ratio?: number | null
  calmar_ratio?: number | null
  profit_factor?: number | null
  recovery_factor?: number | null
  max_consecutive_wins?: number | null
  max_consecutive_losses?: number | null
  avg_holding_hours?: number | null
  volatility_pct?: number | null
  downside_volatility_pct?: number | null
  // Market Correlation
  beta_btc?: number | null
  beta_eth?: number | null
  alpha?: number | null
  // Classification
  trading_style?: 'hft' | 'day_trader' | 'swing' | 'trend' | 'scalping' | null
  style_confidence?: number | null
  // Arena Score V3
  arena_score_v3?: number | null
}

// ============================================
// Timeseries Data Point Types
// ============================================

export interface EquityCurvePoint {
  date: string // ISO date
  roi: number
  pnl: number
  equity?: number
}

export interface DailyPnlPoint {
  date: string
  pnl: number
  trades: number
}

export interface AssetBreakdownPoint {
  symbol: string
  weight_pct: number
  count: number
}

/** DB row type */
export interface TraderDetailResponse {
  profile: TraderProfileRow
  snapshots: Record<SnapshotWindow, SnapshotMetrics | null>
  timeseries: {
    equity_curve: EquityCurvePoint[] | null
    daily_pnl: DailyPnlPoint[] | null
    asset_breakdown: AssetBreakdownPoint[] | null
  }
  /** Oldest upstream source watermark of the published windows; null = unknown. */
  updated_at: string | null
  is_stale: boolean
  /** Age of `updated_at` in seconds; null when the watermark is unknown. */
  staleness_seconds: number | null
  refresh_job: RefreshJobSummary | null
}

export interface RefreshJobSummary {
  id: string
  status: JobStatus
  attempts: number
  last_error: string | null
  created_at: string
  updated_at: string
}
