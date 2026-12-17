'use client'

/**
 * OverviewTab — extracted from TraderProfileClient.tsx to isolate
 * reconciliation scope. SWR revalidations on stats/portfolio no longer
 * trigger a re-render of this subtree (and vice-versa).
 */

import React from 'react'
import dynamic from 'next/dynamic'
import { tokens, alpha } from '@/lib/design-tokens'
import { SectionErrorBoundary } from '@/app/components/utils/ErrorBoundary'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { Box, Text } from '@/app/components/base'
import OverviewPerformanceCard, {
  type ExtendedPerformance,
} from '@/app/components/trader/OverviewPerformanceCard'
import { ChartSkeleton } from '@/app/components/ui/Skeleton'
import type { TraderProfile, TraderPerformance } from '@/lib/data/trader'
import type { EquityCurveData } from '@/app/(app)/u/[handle]/components/types'
import type { UnregisteredTraderData } from '@/app/(app)/trader/[handle]/TraderProfileClient'
import { buildTraderClaimLoginHref } from '@/lib/auth/trader-claim-login'
import { claimMethodForSource } from '@/lib/constants/trader-claim-platforms'
import type { VerifiedTraderProfileData } from '@/app/components/trader/VerifiedTraderEditor'
import HistoryVerificationNotice from '@/app/components/trader/HistoryVerificationNotice'
import PublishedPeriodMetrics from '@/app/components/trader/PublishedPeriodMetrics'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import RecentActivityCard from '@/app/components/trader/serving/RecentActivityCard'

/** Valid equity curve period keys. */
type EquityCurvePeriod = keyof EquityCurveData

export function deriveDailyRoiPointChanges(
  curve: Array<{ date: string; roi: number }>
): Array<{ date: string; returnPct: number }> {
  const changes: Array<{ date: string; returnPct: number }> = []
  for (let index = 1; index < curve.length; index += 1) {
    const current = curve[index]
    const previous = curve[index - 1]
    if (!Number.isFinite(current.roi) || !Number.isFinite(previous.roi)) continue
    changes.push({ date: current.date, returnPct: current.roi - previous.roi })
  }
  return changes
}

const AdvancedMetricsCard = dynamic(() => import('@/app/components/trader/AdvancedMetricsCard'), {
  ssr: false,
})
const DailyReturnsChart = dynamic(
  () =>
    import('@/app/components/trader/charts/DailyReturnsChart').then((m) => ({
      default: m.DailyReturnsChart,
    })),
  {
    ssr: false,
    loading: () => <ChartSkeleton variant="bar" />,
  }
)
const DrawdownChart = dynamic(
  () =>
    import('@/app/components/trader/charts/DrawdownChart').then((m) => ({
      default: m.DrawdownChart,
    })),
  {
    ssr: false,
    loading: () => <ChartSkeleton />,
  }
)
const EquityCurveSection = dynamic(
  () =>
    import('@/app/components/trader/stats/components/EquityCurveSection').then((m) => ({
      default: m.EquityCurveSection,
    })),
  {
    ssr: false,
    loading: () => <ChartSkeleton />,
  }
)
const TradingStyleRadar = dynamic(() => import('@/app/components/trader/TradingStyleRadar'), {
  ssr: false,
  loading: () => <ChartSkeleton showTitle={false} height={260} />,
})
const SimilarTraders = dynamic(() => import('@/app/components/trader/SimilarTraders'), {
  ssr: false,
})
const CopyTradeSimulator = dynamic(() => import('@/app/components/trader/CopyTradeSimulator'), {
  ssr: false,
})
const ClaimTraderButton = dynamic(() => import('@/app/components/trader/ClaimTraderButton'), {
  ssr: false,
})
const VerifiedTraderEditor = dynamic(() => import('@/app/components/trader/VerifiedTraderEditor'), {
  ssr: false,
})
const AggregatedStats = dynamic(() => import('@/app/components/trader/AggregatedStats'), {
  ssr: false,
})

// Re-use the exact types from useLinkedAccounts / AggregatedStats to avoid
// conversion errors at the call-site.
import type { LinkedAccountData, AggregatedData } from '@/lib/hooks/useLinkedAccounts'

export interface OverviewTabProps {
  // From server/initial data
  data: UnregisteredTraderData

  // From SWR trader data (memoized slices)
  traderProfile: TraderProfile | null
  traderPerformance: TraderPerformance | null
  traderEquityCurve: EquityCurveData | undefined
  traderSimilar: (TraderProfile & { roi_90d?: number; arena_score?: number })[]
  positionSummary:
    | { avgLeverage: number | null; longPositions: number | null; shortPositions: number | null }
    | null
    | undefined

  // Period
  selectedPeriod: string

  // Multi-account
  hasMultipleAccounts: boolean
  activeAccount: string
  aggregatedData: AggregatedData | null
  linkedAccounts: LinkedAccountData[]
  /** Prevents primary-account modules from appearing as aggregate or unresolved data. */
  suppressAccountContent: boolean
  accountContentStatus: 'checking' | 'unavailable'

  // Auth/claim state
  currentUserId: string | null
  isVerifiedClaimOwner: boolean
  isVerifiedTrader: boolean
  verifiedTraderProfile: VerifiedTraderProfileData | null
  claimedUser: { handle: string } | null | undefined

  /**
   * Historical performance is quarantined (public /core projection). When
   * true, the performance card + history charts are not rendered and the tab
   * becomes one column: recent trades, similar traders as a grid, then a
   * single "under verification" line (#874 — the sidebar next to a lone
   * notice left ~500px blank). Rank and ROI are not repeated: the header and
   * the metric cards above already show them (#825).
   */
  historyUnderVerification?: boolean
  /**
   * The sealed ranking's figures for the 7/30/90 day boards (first-screen
   * entries). Shown while the history is not published, so the tab is not
   * just a notice (#954).
   */
  publishedEntries?: TraderFirstScreen['entries']
  /** Windows ('7D'…) the trader did not trade in; those columns show no figures. */
  publishedIdleWindows?: readonly string[] | null
  /** Public names of the source (serving slug + aliases), as the header uses. */
  publishedSourceNames?: readonly (string | null | undefined)[]
  /** The source publishes order records: show the recent-trades preview. */
  recentTradesEnabled?: boolean
  /** Opens another tab (the recent-trades preview links to Stats). */
  onTabChange?: (tab: 'stats') => void
}

export const OverviewTab = React.memo(function OverviewTab({
  data,
  traderProfile,
  traderPerformance,
  traderEquityCurve,
  traderSimilar,
  positionSummary,
  selectedPeriod,
  hasMultipleAccounts,
  activeAccount,
  aggregatedData,
  linkedAccounts,
  suppressAccountContent,
  accountContentStatus,
  currentUserId,
  isVerifiedClaimOwner,
  isVerifiedTrader,
  verifiedTraderProfile,
  claimedUser,
  historyUnderVerification = false,
  publishedEntries,
  publishedIdleWindows,
  publishedSourceNames,
  recentTradesEnabled = false,
  onTabChange,
}: OverviewTabProps) {
  const { t, language } = useLanguage()
  const isAggregateView = hasMultipleAccounts && activeAccount === 'all'
  const showSimilarTraders = !suppressAccountContent && traderSimilar.length > 0
  // With no charts the main column is short, so similar traders move into it
  // as a grid instead of standing alone in a sidebar beside blank space.
  const similarInMainColumn = showSimilarTraders && historyUnderVerification
  const showSidebar = showSimilarTraders && !similarInMainColumn
  const openStats = React.useCallback(() => onTabChange?.('stats'), [onTabChange])

  return (
    <Box
      className="profile-grid"
      style={{
        display: 'grid',
        gridTemplateColumns: showSidebar ? '1fr 300px' : '1fr',
        gap: tokens.spacing[6],
        maxWidth: '100%',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <Box
        className="stagger-enter"
        data-testid="overview-main-column"
        style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[6], minWidth: 0 }}
      >
        {/* Aggregated stats card (only when "All" tab is active and user has 2+ accounts) */}
        {isAggregateView && aggregatedData && (
          <AggregatedStats
            combinedPnl={aggregatedData.combinedPnl}
            bestRoi={aggregatedData.bestRoi}
            weightedScore={aggregatedData.weightedScore}
            accounts={linkedAccounts.map((a) => ({
              platform: a.platform,
              traderKey: a.traderKey,
              handle: a.handle,
              label: a.label,
              roi: a.roi,
              pnl: a.pnl,
              arenaScore: a.arenaScore,
              winRate: a.winRate,
              maxDrawdown: a.maxDrawdown,
              rank: a.rank,
              isPrimary: a.isPrimary,
            }))}
          />
        )}

        {suppressAccountContent && (!isAggregateView || !aggregatedData) && (
          <Box
            role="status"
            style={{
              padding: tokens.spacing[5],
              textAlign: 'center',
              color: tokens.colors.text.tertiary,
              background: tokens.colors.bg.secondary,
              borderRadius: tokens.radius.xl,
              border: `1px solid ${tokens.colors.border.primary}`,
            }}
          >
            <Text size="sm" color="tertiary">
              {t(
                accountContentStatus === 'checking'
                  ? 'traderAccountDataChecking'
                  : 'traderAccountDataUnavailable'
              )}
            </Text>
          </Box>
        )}

        {!suppressAccountContent && (
          <>
            {historyUnderVerification ? (
              // Quarantined history: no "--" performance card and no empty
              // equity/drawdown/returns charts. The tab opens with what is
              // published — the latest trades (NULL-collapses when none).
              <>
                <PublishedPeriodMetrics
                  entries={publishedEntries}
                  language={language}
                  idleWindows={publishedIdleWindows}
                  platform={publishedSourceNames ?? data.source}
                  t={t}
                />
                <RecentActivityCard
                  source={data.source}
                  exchangeTraderId={data.source_trader_id}
                  enabled={recentTradesEnabled}
                  onViewAll={onTabChange ? openStats : undefined}
                />
              </>
            ) : traderPerformance ? (
              <OverviewPerformanceCard
                performance={traderPerformance as ExtendedPerformance}
                equityCurve={traderEquityCurve?.['90D']}
                allEquityCurves={traderEquityCurve}
                source={(traderProfile?.source as string) || data.source}
                positionSummary={positionSummary}
                headlineShownAbove
              />
            ) : (
              <Box
                style={{
                  padding: `${tokens.spacing[6]} ${tokens.spacing[5]}`,
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.xl,
                  border: `1px solid ${tokens.colors.border.primary}`,
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: tokens.spacing[2],
                }}
              >
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  style={{ color: 'var(--color-text-tertiary)', opacity: 0.3 }}
                >
                  <path d="M3 3v18h18" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M7 16l4-8 4 4 4-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <Text size="sm" color="tertiary">
                  {t('traderPerformanceUnavailable')}
                </Text>
              </Box>
            )}

            {/* Equity Curve Chart */}
            {historyUnderVerification ? null : traderEquityCurve ? (
              <SectionErrorBoundary>
                <EquityCurveSection
                  equityCurve={traderEquityCurve}
                  traderHandle={(traderProfile?.handle as string) || data.handle}
                  delay={0}
                />
              </SectionErrorBoundary>
            ) : (
              <Box
                style={{
                  padding: tokens.spacing[6],
                  textAlign: 'center',
                  color: tokens.colors.text.tertiary,
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.xl,
                  border: `1px solid ${tokens.colors.border.primary}`,
                }}
              >
                <Text size="sm" color="tertiary">
                  {t('noChartDataAvailable')}
                </Text>
              </Box>
            )}

            {/* Drawdown Chart */}
            {(() => {
              if (historyUnderVerification) return null
              const curve =
                traderEquityCurve?.[selectedPeriod as EquityCurvePeriod] ??
                traderEquityCurve?.['90D']
              if (!curve || curve.length <= 2) return null
              return (
                <Box
                  className="glass-card"
                  style={{
                    padding: tokens.spacing[5],
                    background: tokens.colors.bg.secondary,
                    borderRadius: tokens.radius.xl,
                    border: `1px solid ${alpha(tokens.colors.border.primary, 38)}`,
                  }}
                >
                  <Text
                    size="sm"
                    weight="bold"
                    style={{
                      color: 'var(--color-text-secondary)',
                      marginBottom: tokens.spacing[3],
                    }}
                  >
                    {t('drawdownChart')} ({selectedPeriod})
                  </Text>
                  <SectionErrorBoundary>
                    <DrawdownChart equityCurve={curve} />
                  </SectionErrorBoundary>
                </Box>
              )
            })()}

            {/* Copy-Trade Simulator */}
            {(() => {
              if (historyUnderVerification) return null
              const simCurve =
                traderEquityCurve?.[selectedPeriod as EquityCurvePeriod] ??
                traderEquityCurve?.['90D']
              if (!simCurve || simCurve.length <= 2) return null
              return (
                <SectionErrorBoundary>
                  <CopyTradeSimulator equityCurve={simCurve} />
                </SectionErrorBoundary>
              )
            })()}

            {/* Daily Returns Distribution */}
            {(() => {
              if (historyUnderVerification) return null
              const curve =
                traderEquityCurve?.[selectedPeriod as EquityCurvePeriod] ??
                traderEquityCurve?.['90D']
              if (!curve || curve.length <= 5) return null
              // The series is cumulative ROI, not account value. A ratio of
              // consecutive cumulative percentages fabricates returns (10→11
              // would become 10%). Publish the exact percentage-point delta.
              const dailyReturns = deriveDailyRoiPointChanges(curve)
              if (dailyReturns.length <= 5) return null
              return (
                <Box
                  className="glass-card"
                  style={{
                    padding: tokens.spacing[5],
                    background: tokens.colors.bg.secondary,
                    borderRadius: tokens.radius.xl,
                    border: `1px solid ${alpha(tokens.colors.border.primary, 38)}`,
                  }}
                >
                  <Text
                    size="sm"
                    weight="bold"
                    style={{
                      color: 'var(--color-text-secondary)',
                      marginBottom: tokens.spacing[3],
                    }}
                  >
                    {t('dailyReturnsDistribution')} ({selectedPeriod})
                  </Text>
                  <SectionErrorBoundary>
                    <DailyReturnsChart data={dailyReturns} />
                  </SectionErrorBoundary>
                </Box>
              )
            })()}

            {/* Advanced Metrics */}
            {(() => {
              const perf = traderPerformance as Record<string, unknown> | null
              const sortino = (perf?.sortino_ratio as number | null) ?? data.sortino_ratio ?? null
              const calmar = (perf?.calmar_ratio as number | null) ?? data.calmar_ratio ?? null
              const profitFactor =
                (perf?.profit_factor as number | null) ?? data.profit_factor ?? null
              const avgHolding =
                (perf?.avg_holding_time_hours as number | null) ?? data.avg_holding_hours ?? null
              const avgProfitVal = (perf?.avg_profit as number | null) ?? null
              const avgLossVal = (perf?.avg_loss as number | null) ?? null
              const lWin = (perf?.largest_win as number | null) ?? null
              const lLoss = (perf?.largest_loss as number | null) ?? null
              if (
                sortino == null &&
                calmar == null &&
                profitFactor == null &&
                avgProfitVal == null &&
                lWin == null
              )
                return null
              return (
                <AdvancedMetricsCard
                  metrics={{
                    sortino_ratio: sortino,
                    calmar_ratio: calmar,
                    profit_factor: profitFactor,
                    recovery_factor: null,
                    max_consecutive_wins: null,
                    max_consecutive_losses: null,
                    avg_holding_hours: avgHolding,
                    volatility_pct: null,
                    downside_volatility_pct: null,
                  }}
                  avgProfit={avgProfitVal}
                  avgLoss={avgLossVal}
                  largestWin={lWin}
                  largestLoss={lLoss}
                />
              )
            })()}

            {/* Trading Style Radar */}
            {(data.profitability_score != null ||
              data.risk_control_score != null ||
              data.execution_score != null) && (
              <Box
                className="glass-card"
                style={{
                  padding: tokens.spacing[5],
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.xl,
                  border: `1px solid ${alpha(tokens.colors.border.primary, 38)}`,
                }}
              >
                <Text
                  size="sm"
                  weight="bold"
                  style={{
                    color: 'var(--color-text-secondary)',
                    marginBottom: tokens.spacing[3],
                    textAlign: 'center',
                  }}
                >
                  {t('traderTradingStyleLabel')}
                </Text>
                <SectionErrorBoundary>
                  <TradingStyleRadar
                    profitability={data.profitability_score}
                    riskControl={data.risk_control_score}
                    execution={data.execution_score}
                    winRate={data.win_rate}
                    maxDrawdown={data.max_drawdown}
                  />
                </SectionErrorBoundary>
              </Box>
            )}

            {similarInMainColumn && (
              <SectionErrorBoundary>
                <SimilarTraders traders={traderSimilar} layout="grid" />
              </SectionErrorBoundary>
            )}

            {/* One line saying why this tab has no history charts. */}
            {historyUnderVerification && <HistoryVerificationNotice />}

            {/* Verified trader edit OR Claim CTA */}
            {isVerifiedClaimOwner ? (
              <VerifiedTraderEditor
                traderId={data.source_trader_id}
                source={data.source}
                currentData={verifiedTraderProfile ?? {}}
                onSaved={() => window.location.reload()}
              />
            ) : (
              !isVerifiedTrader &&
              !claimedUser &&
              // #847: no claim prompt for a source Arena cannot verify — it only
              // led to a disabled "not supported" button.
              claimMethodForSource((traderProfile?.source as string) || data.source) !==
                'unsupported' && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 16px',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 8,
                    border: '1px solid var(--color-border-primary)',
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: 'var(--color-text-secondary)', flex: 1 }}>
                    {t('claimYourProfileShort')}
                  </span>
                  {currentUserId ? (
                    <ClaimTraderButton
                      traderId={(traderProfile?.id as string) || data.source_trader_id}
                      handle={(traderProfile?.handle as string) || data.handle}
                      userId={currentUserId}
                      source={(traderProfile?.source as string) || data.source}
                    />
                  ) : (
                    <a
                      href={buildTraderClaimLoginHref({
                        traderId: data.source_trader_id,
                        source: data.source,
                        handle: data.handle,
                      })}
                      style={{
                        padding: '6px 16px',
                        borderRadius: 6,
                        background: 'var(--color-brand)',
                        color: 'white',
                        fontWeight: 600,
                        fontSize: 12,
                        textDecoration: 'none',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t('loginToClaim')}
                    </a>
                  )}
                </div>
              )
            )}
          </>
        )}
      </Box>

      {/* #825: the sidebar holds similar traders only (no generic community card). */}
      {showSidebar && (
        <Box style={{ minWidth: 0 }}>
          <SectionErrorBoundary>
            <SimilarTraders traders={traderSimilar} />
          </SectionErrorBoundary>
        </Box>
      )}
    </Box>
  )
})

export default OverviewTab
