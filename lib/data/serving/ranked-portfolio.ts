/**
 * "One row per trader" disclosure (issue #584).
 *
 * bitget_cfd ranks a trader once: of the trader's portfolios on the board, the
 * best-ranked one is kept and the others are merged into it. The ingest writes
 * `merged_portfolio_count` (the number of OTHER portfolios merged away, 0 for a
 * single-portfolio trader) into that timeframe's arena.trader_stats.extras
 * (lib/ingest/adapters/bitget/index.ts, bitgetIdentityMergeExtras).
 *
 * The public /core projection is quarantined, so the only thing lifted out of
 * the stats row here is that one validated integer — a fact about how the row
 * was ranked, not a performance metric. Everything else the RPC returns is
 * discarded.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { logRpcError } from './log-rpc-error'

/** Sources whose board merges a trader's portfolios into one ranked row. */
const PORTFOLIO_MERGE_SOURCES: ReadonlySet<string> = new Set(['bitget_cfd'])

/** first-screen entries[].extras key: total portfolios behind the ranked row. */
export const RANKED_PORTFOLIO_COUNT_KEY = 'ranked_portfolio_count'

/** A count above this is not a believable portfolio count; treat as unknown. */
const MAX_PORTFOLIO_COUNT = 100

export type PortfolioTimeframe = 7 | 30 | 90

export function sourceMergesPortfolios(source: string): boolean {
  return PORTFOLIO_MERGE_SOURCES.has(source)
}

/**
 * Total number of portfolios the trader has on the board (the kept one plus
 * the merged ones), or null when the stats extras do not prove more than one.
 */
export function portfolioCountFromStatsExtras(extras: unknown): number | null {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return null
  const merged = (extras as Record<string, unknown>).merged_portfolio_count
  if (typeof merged !== 'number' || !Number.isSafeInteger(merged) || merged < 1) return null
  const total = merged + 1
  return total <= MAX_PORTFOLIO_COUNT ? total : null
}

/** Reads the count a first-screen entry carries; null when absent or invalid. */
export function rankedPortfolioCountOf(
  extras: Record<string, unknown> | null | undefined
): number | null {
  const count = extras?.[RANKED_PORTFOLIO_COUNT_KEY]
  return typeof count === 'number' &&
    Number.isSafeInteger(count) &&
    count > 1 &&
    count <= MAX_PORTFOLIO_COUNT
    ? count
    : null
}

/**
 * Per-timeframe portfolio counts for one trader. Sources that do not merge
 * portfolios cost no query. A failed or cold read yields no count for that
 * timeframe (the note is simply not shown); the RPC error is logged.
 */
export async function fetchRankedPortfolioCounts(
  supabase: SupabaseClient,
  source: string,
  exchangeTraderId: string,
  timeframes: readonly PortfolioTimeframe[] = [7, 30, 90]
): Promise<Map<PortfolioTimeframe, number>> {
  const counts = new Map<PortfolioTimeframe, number>()
  if (!sourceMergesPortfolios(source)) return counts

  await Promise.all(
    timeframes.map(async (timeframe) => {
      const { data, error } = await supabase.rpc('arena_core_modules', {
        p_source: source,
        p_trader: exchangeTraderId,
        p_timeframe: timeframe,
      })
      logRpcError('arena_core_modules', error)
      if (error || !data || typeof data !== 'object') return
      const count = portfolioCountFromStatsExtras((data as Record<string, unknown>).extras)
      if (count !== null) counts.set(timeframe, count)
    })
  )
  return counts
}
