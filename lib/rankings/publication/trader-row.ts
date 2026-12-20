import type { StyleCategoriesByDimension } from '@/lib/rankings/trading-style-categories'

/**
 * The score-input row shape the publication scorer reads
 * (read-source-publication-bundle → score-traders). Metric refusals live in
 * score-traders, next to the policy they implement.
 */
export interface TraderRow {
  source: string
  source_trader_id: string
  roi: number | null
  pnl: number | null
  win_rate: number | null
  /** #630: basis of win_rate when it is not per trade (score rows @6). */
  win_rate_basis?: string | null
  max_drawdown: number | null
  trades_count: number | null
  followers: number | null
  copiers: number | null
  arena_score: number | null
  captured_at: string
  source_board_as_of: string
  full_confidence_at: string | null
  profitability_score: number | null
  risk_control_score: number | null
  execution_score: number | null
  score_completeness: string | null
  trading_style: string | null
  avg_holding_hours: number | null
  style_confidence: number | null
  sharpe_ratio: number | null
  sortino_ratio: number | null
  profit_factor: number | null
  calmar_ratio: number | null
  trader_type: string | null
  metrics_estimated: boolean
  /** #1621: the trader's unified style categories (score rows, style-categories@1). Never scored. */
  style_categories?: StyleCategoriesByDimension | null
}
