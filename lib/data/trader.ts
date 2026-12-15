/**
 * Trader Data — public API for trader detail pages.
 * Re-exports from focused modules:
 * - trader-types.ts: Type definitions
 * - trader-utils.ts: Source lookup utilities (findTraderAcrossSources)
 *
 * The browser-client query functions (trader-queries.ts) had no runtime caller
 * and read public.leaderboard_ranks with the anon key; they were removed with
 * #1258, which revokes that base-table grant. Trader detail data is served by
 * lib/data/trader/ through the server routes.
 */

// Re-export all types
export type {
  TraderSource,
  TraderSourceWithWeb3,
  TraderSourceRecord,
  TraderProfile,
  TraderPerformance,
  TraderStats,
  PortfolioItem,
  PositionHistoryItem,
  TraderFeedItem,
} from './trader-types'

// Re-export DataResult type for consumers
export type { DataResult } from '@/lib/types/result'

export { TRADER_SOURCES, TRADER_SOURCES_WITH_WEB3 } from './trader-types'

// Re-export utility functions
export {
  findTraderAcrossSources,
  findTradersAcrossSources,
  getTraderArenaFollowersCountBatch,
  clearSourceCache,
} from './trader-utils'
