import type {
  TraderProfile,
  TraderPerformance,
  TraderStats,
  PortfolioItem,
  TraderFeedItem,
} from '@/lib/data/trader'
import type { HistoryCompleteness } from '@/lib/data/serving/types'
import type { PositionHistoryEntry } from '@/lib/data/trader-view-contracts'

export interface ServerProfile {
  id: string
  handle: string
  bio?: string
  avatar_url?: string
  cover_url?: string
  show_followers?: boolean
  show_following?: boolean
  followers: number
  following: number
  followingTraders: number
  isRegistered: boolean
  isVerifiedTrader?: boolean
  proBadgeTier: 'pro' | null
  role?: string
  traderHandle?: string
  exp?: number
  created_at?: string
}

export interface EquityCurveData {
  '90D': Array<{ date: string; roi: number; pnl: number }>
  '30D': Array<{ date: string; roi: number; pnl: number }>
  '7D': Array<{ date: string; roi: number; pnl: number }>
}

export interface AssetBreakdownData {
  '90D': Array<{ symbol: string; weightPct: number }>
  '30D': Array<{ symbol: string; weightPct: number }>
  '7D': Array<{ symbol: string; weightPct: number }>
}

// Defined in lib so lib/data/serving can use it without importing app/.
export type { PositionHistoryEntry }

/** @deprecated Use TraderDetail from lib/types/unified-trader.ts */
export type TraderPageData = {
  profile?: TraderProfile | null
  performance?: TraderPerformance | null
  stats?: TraderStats | null
  portfolio?: PortfolioItem[]
  positionHistory?: PositionHistoryEntry[]
  historyCompleteness?: HistoryCompleteness
  feed?: TraderFeedItem[]
  similarTraders?: (TraderProfile & { roi_90d?: number; arena_score?: number })[]
  equityCurve?: EquityCurveData
  assetBreakdown?: AssetBreakdownData
  positionSummary?: {
    avgLeverage: number | null
    longPositions: number | null
    shortPositions: number | null
    totalPositions: number | null
    totalMarginUsd: number | null
    totalUnrealizedPnl: number | null
  } | null
  trackedSince?: string
  lastUpdated?: string | null
}

// Trading data (stats, portfolio) lives on /trader/[handle]; the user page
// has posts only.
export type ProfileTabKey = 'overview'

export interface UserProfileClientProps {
  handle: string
  serverProfile: ServerProfile | null
}
