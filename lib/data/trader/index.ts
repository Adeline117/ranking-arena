/**
 * lib/data/trader — focused modules for the unified data access layer.
 * Re-exports everything for a clean public API.
 */

// Legacy detail-view shapes still consumed by trader components.
export type {
  TraderProfile,
  TraderPerformance,
  TraderStats,
  PortfolioItem,
  PositionHistoryItem,
  TraderFeedItem,
} from '../trader-types'

// Types
export type {
  UnifiedTrader,
  TraderDetail,
  TradingPeriod,
  EquityPoint,
  AssetWeight,
  TraderPosition,
} from './types'

// Mappers
export { mapLeaderboardRow, normalizeWinRate, normalizePeriod } from './mappers'

// Identity resolution
export {
  resolveTraderIdentity,
  type TraderIdentity,
  type TraderIdentityResolution,
} from './resolve-identity'

// Queries (public API)
export { getLeaderboard, getTraderDetail, searchTraders, safeQuery, withTimeout } from './queries'

// Bridge
export { toTraderPageData } from './bridge'

// Similar traders
export { fetchSimilarTraders } from './similar'

// Schema mapping constants (re-export for convenience)
export { LR } from '@/lib/types/schema-mapping'
export type { Period, Platform } from '@/lib/types/schema-mapping'
