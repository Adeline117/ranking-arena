'use client'

import { tokens } from '@/lib/design-tokens'
import { Box } from '../../base'
import { useLanguage } from '../../Providers/LanguageProvider'
import { MetricBadge } from './MetricBadge'
import AntiGamingBadge from '@/app/components/ranking/AntiGamingBadge'
import { computeAntiGamingFlags } from '@/lib/scoring/anti-gaming'
import { formatDrawdown, NULL_DISPLAY } from '@/lib/utils/format'
import {
  parseWinRateBasis,
  WIN_RATE_BASIS_COPY,
  type WinRateBasis,
} from '@/lib/utils/win-rate-basis'

export interface MetricBadgesGridProps {
  sharpeRatio: number | undefined
  maxDrawdown: number | undefined
  winRate: number | undefined
  /** #630: recorded non-per-trade basis of `winRate` (OKX = profitable days). */
  winRateBasis?: WinRateBasis | null
  winningPositions: number | undefined
  totalPositions: number | undefined
  sortinoRatio: number | undefined
  calmarRatio: number | undefined
  alpha: number | undefined
  tradesCount: number | undefined
  avgHoldingTimeHours: number | undefined
  copiersPnl?: number | undefined
  avgLeverage?: number | undefined
  longPositions?: number | undefined
  shortPositions?: number | undefined
  isVisible: boolean
  /**
   * #847: the page's headline metric cards already show max drawdown and win
   * rate for this period, so they are not repeated here.
   */
  hideHeadlineRepeats?: boolean
}

// Metrics beyond this threshold indicate data corruption (division by zero, numerical instability).
// Applied to Sharpe, Sortino, Calmar — all ratio metrics that can overflow.
const RATIO_OVERFLOW_THRESHOLD = 100

/** Check if a ratio metric is valid (non-null, finite, within bounds) */
function isValidRatio(v: number | undefined): v is number {
  return v != null && Number.isFinite(v) && Math.abs(v) < RATIO_OVERFLOW_THRESHOLD
}

export function MetricBadgesGrid({
  sharpeRatio,
  maxDrawdown,
  winRate,
  winRateBasis,
  winningPositions,
  totalPositions,
  sortinoRatio,
  calmarRatio,
  alpha,
  tradesCount,
  avgHoldingTimeHours,
  copiersPnl,
  avgLeverage,
  longPositions,
  shortPositions,
  isVisible,
  hideHeadlineRepeats = false,
}: MetricBadgesGridProps) {
  const { t } = useLanguage()
  const maxDrawdownDisplay = formatDrawdown(maxDrawdown)
  const hasNonZeroDrawdown = maxDrawdownDisplay !== NULL_DISPLAY && Math.abs(maxDrawdown ?? 0) > 0
  const parsedWinRateBasis = winRate != null ? parseWinRateBasis(winRateBasis) : null
  const winRateBasisCopy = parsedWinRateBasis ? WIN_RATE_BASIS_COPY[parsedWinRateBasis] : null

  return (
    <Box
      className="metric-badges-grid"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: `${tokens.spacing[2]} ${tokens.spacing[2]}`,
        opacity: isVisible ? 1 : 0,
        transform: isVisible ? 'translateY(0)' : 'translateY(10px)',
        transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1) 0.3s',
      }}
    >
      <MetricBadge
        label={t('sharpe')}
        value={isValidRatio(sharpeRatio) ? sharpeRatio.toFixed(2) : '—'}
        highlight={isValidRatio(sharpeRatio) && sharpeRatio > 1}
        tooltip={!isValidRatio(sharpeRatio) ? t('sharpeNotAvailable') : t('sharpeTooltip')}
      />
      {!hideHeadlineRepeats && (
        <>
          <MetricBadge
            label={t('maxDrawdownShort')}
            value={maxDrawdownDisplay}
            negative={hasNonZeroDrawdown}
            tooltip={
              maxDrawdownDisplay === NULL_DISPLAY ? t('drawdownNotAvailable') : t('mddTooltip')
            }
          />
          <MetricBadge
            label={
              winRateBasisCopy
                ? `${t('winRateShort')} ${t(winRateBasisCopy.shortLabel)}`
                : t('winRateShort')
            }
            value={winRate != null ? `${winRate.toFixed(1)}%` : '—'}
            highlight={winRate != null && winRate > 60}
            tooltip={
              winRate == null
                ? t('winRateNotAvailable')
                : winRateBasisCopy
                  ? t(winRateBasisCopy.tooltip)
                  : t('winRateTooltip')
            }
          />
        </>
      )}
      {/* Trust-facing anti-gaming ⚠️ — statistically implausible win rate flagged
          right beside the number it's about (default three-tab Overview path). */}
      <AntiGamingBadge
        flags={computeAntiGamingFlags({ winRate, tradesCount: totalPositions })}
        winRate={winRate}
        tradesCount={totalPositions}
      />
      <MetricBadge
        label={t('winningPositions')}
        value={
          winningPositions != null && totalPositions != null && totalPositions > 0
            ? `${winningPositions} / ${totalPositions}`
            : '—'
        }
        tooltip={
          winningPositions == null
            ? t('positionStatsNotAvailable')
            : `${winningPositions} winning out of ${totalPositions} total positions`
        }
      />
      <MetricBadge
        label={t('sortino')}
        value={isValidRatio(sortinoRatio) ? sortinoRatio.toFixed(2) : '—'}
        highlight={isValidRatio(sortinoRatio) && sortinoRatio >= 2}
        tooltip={!isValidRatio(sortinoRatio) ? t('sortinoNotAvailable') : t('sortinoTooltip')}
      />
      <MetricBadge
        label={t('calmar')}
        value={isValidRatio(calmarRatio) ? calmarRatio.toFixed(2) : '—'}
        highlight={isValidRatio(calmarRatio) && calmarRatio >= 3}
        tooltip={!isValidRatio(calmarRatio) ? t('calmarNotAvailable') : t('calmarTooltip')}
      />
      {alpha != null && (
        <MetricBadge
          label={t('alpha')}
          value={`${alpha >= 0 ? '+' : ''}${alpha.toFixed(2)}%`}
          highlight={alpha > 0}
          negative={alpha < 0}
          tooltip={t('alphaTooltip')}
        />
      )}
      {tradesCount != null && (
        <MetricBadge label={t('tradesLabel')} value={tradesCount.toLocaleString('en-US')} />
      )}
      {avgHoldingTimeHours != null && (
        <MetricBadge
          label={t('avgHoldingTime')}
          value={
            avgHoldingTimeHours < 1
              ? `${Math.round(avgHoldingTimeHours * 60)}m`
              : `${Math.round(avgHoldingTimeHours)}h`
          }
        />
      )}
      {copiersPnl != null && (
        <MetricBadge
          label={t('copiersPnl')}
          value={`${copiersPnl >= 0 ? '+' : ''}$${Math.abs(copiersPnl).toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
          highlight={copiersPnl > 0}
          negative={copiersPnl < 0}
        />
      )}
      {avgLeverage != null && avgLeverage > 0 && (
        <MetricBadge
          label={t('avgLeverage')}
          value={`${avgLeverage.toFixed(1)}x`}
          highlight={avgLeverage >= 10}
          tooltip={t('avgLeverageTooltip')}
        />
      )}
      {longPositions != null && shortPositions != null && longPositions + shortPositions > 0 && (
        <MetricBadge
          label={t('longShort')}
          value={`${longPositions}/${shortPositions}`}
          tooltip={t('longShortTooltip')}
        />
      )}
    </Box>
  )
}
