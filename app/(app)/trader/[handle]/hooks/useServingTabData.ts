'use client'

/**
 * P4: serving → legacy-tab data hook. Fetches the serving data the unified
 * Overview/Stats/Portfolio tabs need (3 core modules — one per TF — + the
 * positions / position-history record surfaces) and maps it onto the legacy
 * tab prop shapes via lib/data/serving/legacy-adapter. So a serving source
 * renders the SAME rich three-tab frontend as legacy, with zero on-demand
 * fetching duplicated. Missing data NULL-collapses (tabs tolerate undefined).
 *
 * Core modules: /api/traders/[handle]/core currently returns ONE static
 * structural projection for every timeframe (lib/data/serving/core-quarantine —
 * historical core evidence is not publicly sealed). Fetching it 3x per profile
 * only produced a skeleton → empty flash, so the same projection is built
 * locally (pure, client-safe) with no network. When the core publication
 * chain is restored, switch back to useTraderCore here.
 */

import { useMemo } from 'react'
import { quarantinedPublicCoreModules } from '@/lib/data/serving/core-quarantine'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'
import {
  servingToTraderProfile,
  servingStatsToPerformance,
  servingSeriesToEquityCurve,
  servingToAssetBreakdown,
  servingToStats,
  applyServingScoresToPerformance,
  positionsToPortfolio,
  historyToPositionHistory,
  type EquityCurveByTf,
  type AssetBreakdownByTf,
} from '@/lib/data/serving/legacy-adapter'
import { promoteExtrasMetrics, EXTRAS_PROMOTABLE_KEYS } from '@/lib/constants/metric-registry'
import type {
  HistoryCompleteness,
  TraderFirstScreen,
  SourceCapability,
  ServingCurrency,
} from '@/lib/data/serving/types'
import type { PortfolioItem, TraderProfile, TraderStats } from '@/lib/data/trader-types'
import type { PositionHistoryEntry } from '@/app/(app)/u/[handle]/components/types'
import type { ExtendedPerformance } from '@/app/components/trader/OverviewPerformanceCard'
import {
  readRoiModuleDisclosure,
  readGmxRealizedNetModuleDisclosure,
} from '@/lib/data/serving/pnl-contract'

export interface ServingTabData {
  traderProfile: TraderProfile
  traderPerformance: ExtendedPerformance
  traderEquityCurve: EquityCurveByTf
  traderAssetBreakdown: AssetBreakdownByTf
  traderStats: TraderStats
  traderPortfolio: PortfolioItem[]
  traderPositionHistory: PositionHistoryEntry[]
  /** Fail-closed evidence state for the exact serving history rows. */
  historyCompleteness: HistoryCompleteness | null
  /** 90d core extras + currency for the §2.3 lead-meta strip (TraderMetaStrip):
   *  last-trade / copier-cap / margin-balance etc. NULL-collapses when absent. */
  metaExtras: Record<string, unknown>
  currency: ServingCurrency
  /** 90d registry-driven superset metric grid (sharpe/sortino/mdd/risk ratios,
   *  incl. DEX Tier-0 derived). NULL-collapses; same data ServingProfilePanel's
   *  MetricGrid uses, so the default three-tab can render it too (M1/M2 unify). */
  gridStats: Record<string, number | string | null>
  gridCapabilityMetrics: string[]
  loading: boolean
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

// Module-level constants: stable identities for the memo below.
const QUARANTINED_CORE_7 = quarantinedPublicCoreModules(7)
const QUARANTINED_CORE_30 = quarantinedPublicCoreModules(30)
const QUARANTINED_CORE_90 = quarantinedPublicCoreModules(90)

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

  // Identical to what the quarantined /core route would return; null when
  // disabled (legacy sources), matching the former disabled-query shape.
  const m7 = enabled ? QUARANTINED_CORE_7 : null
  const m30 = enabled ? QUARANTINED_CORE_30 : null
  const m90 = enabled ? QUARANTINED_CORE_90 : null
  const posRows = positions.rows
  const histRows = posHistory.rows
  const historyCompleteness = posHistory.completeness

  const { nickname, avatarSrc, entries, scores } = input

  return useMemo(() => {
    // M2-2e: extras fallback-merge across TFs. 90d wins; keys captured only on
    // shorter TFs (some sources emit per-TF extras) fill in WITHOUT clobbering —
    // otherwise those fields never display (the grid/card/strip read one blob).
    const mergedExtras: Record<string, unknown> = {
      ...(m7?.extras ?? {}),
      ...(m30?.extras ?? {}),
      ...(m90?.extras ?? {}),
    }
    // M2-2e extended (2026-07-03 display audit): same cross-TF fill for TYPED
    // stat columns. Risk metrics (mdd/sharpe/win_positions) are often computed
    // only on shorter TFs, so a 90d-primary grid dashed them even though the
    // trader HAS them at 30d/7d (audit saw MDD/Sharpe "--" in the grid but
    // present in the Stats section + drawdown chart). 90d wins; a null 90d
    // column borrows the first non-null shorter-TF value — mirrors mergedExtras.
    const mergedGridStats: Record<string, number | string | null> = { ...(m90?.stats ?? {}) }
    for (const src of [m30?.stats, m7?.stats]) {
      if (!src) continue
      for (const [k, v] of Object.entries(src)) {
        if (
          (mergedGridStats[k] === null || mergedGridStats[k] === undefined) &&
          v !== null &&
          v !== undefined
        ) {
          mergedGridStats[k] = v
        }
      }
    }
    const best = entries?.find((e) => e.timeframe === 90) ?? entries?.[0]
    const copierExtra = best?.extras?.copier_count ?? best?.extras?.copiers

    const traderPerformance = servingStatsToPerformance({
      tf7: m7?.stats ?? null,
      tf30: m30?.stats ?? null,
      tf90: m90?.stats ?? null,
      // sortino/calmar live in extras (not typed columns) — the Overview
      // MetricBadgesGrid dashed them without this (audit 2026-07-03).
      extras7: m7?.extras ?? null,
      extras30: m30?.extras ?? null,
      extras90: m90?.extras ?? null,
    })
    const pnlDisclosures: NonNullable<ExtendedPerformance['pnlDisclosures']> = {}
    const disclosure7 = readGmxRealizedNetModuleDisclosure(source, 7, m7)
    const disclosure30 = readGmxRealizedNetModuleDisclosure(source, 30, m30)
    const disclosure90 = readGmxRealizedNetModuleDisclosure(source, 90, m90)
    if (disclosure7) pnlDisclosures['7D'] = disclosure7
    if (disclosure30) pnlDisclosures['30D'] = disclosure30
    if (disclosure90) pnlDisclosures['90D'] = disclosure90
    if (Object.keys(pnlDisclosures).length > 0) {
      traderPerformance.pnlDisclosures = pnlDisclosures
    }
    const roiDisclosures: NonNullable<ExtendedPerformance['roiDisclosures']> = {}
    const roiDisclosure7 = readRoiModuleDisclosure(source, 7, m7)
    const roiDisclosure30 = readRoiModuleDisclosure(source, 30, m30)
    const roiDisclosure90 = readRoiModuleDisclosure(source, 90, m90)
    if (roiDisclosure7) roiDisclosures['7D'] = roiDisclosure7
    if (roiDisclosure30) roiDisclosures['30D'] = roiDisclosure30
    if (roiDisclosure90) roiDisclosures['90D'] = roiDisclosure90
    if (Object.keys(roiDisclosures).length > 0) {
      traderPerformance.roiDisclosures = roiDisclosures
    }
    // Keep score and confidence provenance aligned to the exact serving timeframe.
    applyServingScoresToPerformance(traderPerformance, scores)
    const traderEquityCurve = servingSeriesToEquityCurve({
      tf7: m7?.series ?? null,
      tf30: m30?.series ?? null,
      tf90: m90?.series ?? null,
    })

    // U2-2: tiny-principal web3/onchain traders can report a headline ROI that
    // hits the ingest clamp (±10000%), which then contradicts the same-screen
    // equity curve (head shows >10000% while the curve ends at e.g. +62%). When a
    // headline roi sits at the clamp sentinel, prefer the curve's TERMINAL roi
    // (the exact series the chart draws) so the two agree. Serving
    // leaderboard_ranks carries no web3 roi at the clamp, so rankings + share
    // cards are unaffected — this only reconciles the detail head card.
    const ROI_CLAMP = 10000
    const reconcileClampedRoi = (
      roi: number | undefined,
      period: '7D' | '30D' | '90D'
    ): number | undefined => {
      if (typeof roi !== 'number' || Math.abs(roi) < ROI_CLAMP) return roi
      const pts = traderEquityCurve[period]
      const last = pts && pts.length ? pts[pts.length - 1] : null
      const terminal = last && typeof last.roi === 'number' ? last.roi : null
      return terminal != null && Math.abs(terminal) < ROI_CLAMP ? terminal : roi
    }
    traderPerformance.roi_7d = reconcileClampedRoi(traderPerformance.roi_7d, '7D')
    traderPerformance.roi_30d = reconcileClampedRoi(traderPerformance.roi_30d, '30D')
    traderPerformance.roi_90d = reconcileClampedRoi(traderPerformance.roi_90d, '90D')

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
      traderEquityCurve,
      traderAssetBreakdown: servingToAssetBreakdown({
        tf7: m7?.extras ?? null,
        tf30: m30?.extras ?? null,
        tf90: m90?.extras ?? null,
      }),
      traderStats: servingToStats(m90?.stats ?? null, m90?.extras ?? null),
      traderPortfolio: positionsToPortfolio(posRows ?? []),
      traderPositionHistory: historyToPositionHistory(histRows ?? []),
      historyCompleteness,
      metaExtras: mergedExtras,
      currency: m90?.currency ?? 'USD',
      gridStats: promoteExtrasMetrics(mergedGridStats, mergedExtras),
      gridCapabilityMetrics: [
        ...(capability?.metrics ?? Object.keys(m90?.stats ?? {})),
        // Extras-sourced metrics (sortino, volatility…) aren't in the capability
        // RPC's trader_stats column scan — allow them when present.
        ...EXTRAS_PROMOTABLE_KEYS,
      ],
      // Core modules are local (no network) — nothing to wait for.
      loading: false,
    }
  }, [
    exchangeTraderId,
    source,
    nickname,
    avatarSrc,
    entries,
    scores,
    m7,
    m30,
    m90,
    posRows,
    histRows,
    historyCompleteness,
    capability,
  ])
}
