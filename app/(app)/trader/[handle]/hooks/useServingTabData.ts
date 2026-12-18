'use client'

/**
 * P4: serving → legacy-tab data hook. Maps what a serving source publicly
 * carries onto the legacy Overview/Portfolio/Stats tab prop shapes via
 * lib/data/serving/legacy-adapter: first-screen identity, the leaderboard
 * scores, and the positions / position-history record surfaces.
 *
 * Historical core modules (stats / series / extras) have no public publication
 * chain (lib/data/serving/core-quarantine), so nothing here reads them. When
 * that chain exists, fetch /core per timeframe again (the removed useTraderCore
 * hook and the stats/series mappers are in git history).
 */

import { useMemo } from 'react'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'
import {
  servingToTraderProfile,
  applyServingScoresToPerformance,
  positionsToPortfolio,
  historyToPositionHistory,
} from '@/lib/data/serving/legacy-adapter'
import type {
  HistoryCompleteness,
  TraderFirstScreen,
  SourceCapability,
} from '@/lib/data/serving/types'
import type { PortfolioItem, TraderProfile } from '@/lib/data/trader-types'
import type { PositionHistoryEntry } from '@/app/(app)/u/[handle]/components/types'
import type { ExtendedPerformance } from '@/app/components/trader/OverviewPerformanceCard'

export interface ServingTabData {
  traderProfile: TraderProfile
  traderPerformance: ExtendedPerformance
  traderPortfolio: PortfolioItem[]
  traderPositionHistory: PositionHistoryEntry[]
  /** Fail-closed evidence state for the exact serving history rows. */
  historyCompleteness: HistoryCompleteness | null
  /** The source declined current positions as not public; stored ones are hidden (#843). */
  positionsNotPublic: boolean
}

/** Minimal identity the hook needs (subset of TraderFirstScreen) — lets the
 *  caller invoke it unconditionally (hooks rule) for legacy sources too, with
 *  `enabled=false` gating every fetch. */
export interface ServingTabInput {
  source: string
  exchangeTraderId: string
  nickname: string | null
  avatarSrc: string | null
  entries?: TraderFirstScreen['entries']
  /** Per-TF sub-scores + trading style from leaderboard_ranks (server-fetched,
   *  2026-07-09): the /core path carries raw stats only, so ScoreBreakdownSection
   *  and the header style tag rendered empty in serving mode. */
  scores?: import('../TraderProfileClient').ServingScoreRow[]
}

export function useServingTabData(
  input: ServingTabInput,
  capability: SourceCapability | null,
  enabled: boolean
): ServingTabData {
  const { source, exchangeTraderId } = input

  const positions = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'positions',
    tf: 90,
    enabled: enabled && Boolean(capability?.surfaces?.positions),
  })
  const posHistory = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'position_history',
    tf: 90,
    enabled: enabled && Boolean(capability?.surfaces?.position_history),
  })

  const posRows = positions.rows
  const histRows = posHistory.rows
  const historyCompleteness = posHistory.completeness
  const positionsNotPublic = positions.availability?.reason === 'not_public'

  const { nickname, avatarSrc, entries, scores } = input

  return useMemo(() => {
    const best = entries?.find((e) => e.timeframe === 90) ?? entries?.[0]
    const copierExtra = best?.extras?.copier_count ?? best?.extras?.copiers
    // Keep score and confidence provenance aligned to the exact serving timeframe.
    const traderPerformance = applyServingScoresToPerformance({}, scores)

    return {
      traderProfile: servingToTraderProfile({
        exchangeTraderId,
        nickname,
        avatarMirrorUrl: avatarSrc,
        source,
        copierCount: typeof copierExtra === 'number' ? copierExtra : null,
        // Account-level, the same in every period, but only present on a period
        // whose ranking is verified: take it from whichever entry carries it.
        arenaFollowers:
          entries?.find((e) => typeof e.arenaFollowers === 'number')?.arenaFollowers ?? null,
      }),
      traderPerformance,
      traderPortfolio: positionsToPortfolio(posRows ?? []),
      traderPositionHistory: historyToPositionHistory(histRows ?? []),
      historyCompleteness,
      positionsNotPublic,
    }
  }, [
    exchangeTraderId,
    source,
    nickname,
    avatarSrc,
    entries,
    scores,
    posRows,
    histRows,
    historyCompleteness,
    positionsNotPublic,
  ])
}
