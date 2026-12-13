'use client'

import React, { memo } from 'react'
import { tokens } from '@/lib/design-tokens'
import { Box, Text } from '../base'
import { t as i18nT } from '@/lib/i18n'
import { isAllTime90dSource } from '@/lib/utils/all-time-90d'
import { useRankingPeriod } from './RankingPeriodContext'
import { AllTime90dBadge } from './AllTime90dBadge'
import {
  SOURCE_FIELD_GAP_NOTE_KEYS,
  sourceFieldGapNote,
} from '@/lib/rankings/source-field-gap-note'
import type { SourceAvailabilityField } from '@/lib/rankings/source-field-availability'
import { useCountUp } from '@/lib/hooks/useCountUp'
import { formatROI } from './utils'
import VerifiedPnlMetric from './VerifiedPnlMetric'
import WinRateBasisQualifier from '../ui/WinRateBasisQualifier'
import RoiBasisQualifier from '../ui/RoiBasisQualifier'
import { formatDrawdown, formatPercentOneDecimal, NULL_DISPLAY } from '@/lib/utils/format'
import { isContradictoryDrawdown, isContradictoryWinRate } from '@/lib/utils/metric-plausibility'
import type { Trader } from './RankingTable'
import {
  NA_STYLE,
  NA_DASH_STYLE,
  NA_LABEL_STYLE,
  HOLDER_CHIP_STYLE,
  ROI_CELL_STYLE,
  PNL_CELL_STYLE,
  RIGHT_CELL_STYLE,
  STAT_TEXT_TERTIARY_STYLE,
  ROI_TEXT_BASE_STYLE,
  SUPPORTING_STAT_STYLE,
} from './TraderRowStyles'

function safeNonNegativeCount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

// ── N/A Indicator ──────────────────────────────────────────────────────────

/**
 * A missing metric. Three cases, never mixed up (#954):
 *  - Arena refused the exchange's value → dash + why (`rejectedNote`);
 *  - the field matrix establishes the exchange never publishes it → a short
 *    visible label ("Not given" / "No period") with the explanation as title;
 *  - anything else is a gap Arena has yet to fill → dash, with a neutral
 *    title that does not blame the exchange.
 */
function NaIndicator({
  source,
  field,
  rejectedNote,
  t,
}: {
  source?: string
  field: SourceAvailabilityField
  /** The exchange did report a value, but Arena refused it; say so instead of "not provided". */
  rejectedNote?: string
  t: (key: string) => string
}) {
  const gap = rejectedNote ? null : sourceFieldGapNote(source, field)
  if (gap) {
    const keys = SOURCE_FIELD_GAP_NOTE_KEYS[gap]
    return (
      <span data-field-gap={gap} title={t(keys.tip)} style={NA_LABEL_STYLE}>
        {t(keys.short)}
      </span>
    )
  }
  const gapTitle =
    field === 'win_rate'
      ? i18nT('winRateNotAvailable')
      : field === 'max_drawdown'
        ? i18nT('drawdownNotAvailable')
        : undefined

  return (
    <span
      title={rejectedNote || gapTitle}
      role={rejectedNote ? 'img' : undefined}
      aria-label={rejectedNote}
      style={rejectedNote || gapTitle ? NA_STYLE : NA_DASH_STYLE}
    >
      &mdash;
    </span>
  )
}

// ── Animated ROI ───────────────────────────────────────────────────────────

function AnimatedROI({
  roi,
  roiColor,
  animate,
}: {
  roi: number | null
  roiColor: string
  animate?: boolean
}) {
  // Keep the hook call unconditional, but never turn an absent source metric
  // into the numeric value zero for display, accessibility, or animation.
  const animatedValue = useCountUp(
    animate && roi != null ? roi : 0,
    animate && roi != null ? 500 : 0
  )
  const displayValue = animate ? animatedValue : roi
  // Colorblind-safe direction cue (audit 1.2): the +/− sign already lives in the
  // text, so the arrow is redundant reinforcement and is aria-hidden. Mirrors
  // <Metric showArrow>. Kept here (rather than swapping in Metric) to preserve
  // the count-up animation on the top-3 rows.
  const arrowGlyph = roi != null && roi > 0 ? '▲' : roi != null && roi < 0 ? '▼' : ''
  return (
    <Text
      size="md"
      weight="bold"
      className="roi-value"
      style={{ ...ROI_TEXT_BASE_STYLE, color: roiColor }}
      title={roi != null ? `${roi >= 0 ? '+' : ''}${Number(roi).toFixed(2)}%` : i18nT('roiUnknown')}
    >
      {arrowGlyph && (
        <span aria-hidden="true" style={{ marginRight: '0.25em', fontSize: '0.8em' }}>
          {arrowGlyph}
        </span>
      )}
      {roi != null ? formatROI(displayValue) : '—'}
    </Text>
  )
}

// ── Metric Cells ───────────────────────────────────────────────────────────

export interface TraderMetricCellsProps {
  trader: Trader
  rank: number
  source?: string
  language: string
  getPnLTooltipFn: (source: string, lang: string) => string
  t: (key: string) => string
}

/**
 * All metric columns for a trader row: ROI, PnL, Win%, MDD, Sharpe, Followers, Trades.
 */
export const TraderMetricCells = memo(function TraderMetricCells({
  trader,
  rank,
  source,
  language,
  getPnLTooltipFn,
  t,
}: TraderMetricCellsProps) {
  // ROI
  const roi = trader.roi != null && Number.isFinite(trader.roi) ? trader.roi : null
  const roiColor =
    roi != null && roi > 0
      ? tokens.colors.accent.success
      : roi != null && roi < 0
        ? tokens.colors.accent.error
        : tokens.colors.text.tertiary

  // PnL
  const pnl = trader.pnl
  const hasPnl = pnl != null
  // #774: an exchange-reported 0 that the same window's PnL/ROI contradicts
  // (0% win rate while profitable, 0% drawdown while losing) renders as "—".
  const winRateContradictory = isContradictoryWinRate(trader.win_rate, pnl)
  const drawdownContradictory = isContradictoryDrawdown(trader.max_drawdown, pnl, trader.roi)
  const parsedDrawdown = trader.max_drawdown == null ? null : Number(trader.max_drawdown)
  const drawdownDisplay = drawdownContradictory ? NULL_DISPLAY : formatDrawdown(parsedDrawdown)
  const hasDrawdown = drawdownDisplay !== NULL_DISPLAY
  const copierCount = safeNonNegativeCount(trader.copiers ?? trader.followers)
  const rankingPeriod = useRankingPeriod()
  // USDx board (#728): money is in USDx, never shown as dollars.
  const tradesCount = safeNonNegativeCount(trader.trades_count)

  return (
    <>
      {/* ROI — current published scalar only; historical trajectories are quarantined. */}
      <Box className="roi-cell" style={ROI_CELL_STYLE}>
        <AnimatedROI roi={roi} roiColor={roiColor} animate={rank <= 3} />
        {/* #1033: an ROI Arena computed (gtrade) says so next to the value. */}
        {roi != null && <RoiBasisQualifier basis={trader.roi_basis} t={t} short />}
        {rankingPeriod === '90D' && isAllTime90dSource(trader.source || source) && (
          <AllTime90dBadge />
        )}
      </Box>

      {/* PnL — shared Metric with colorblind-safe arrow (audit 1.2) */}
      <Box className="col-pnl" style={PNL_CELL_STYLE}>
        {/* #802: the verified settlement currency, or "—" + why (never "$"). */}
        <VerifiedPnlMetric
          pnl={hasPnl ? pnl : null}
          currency={trader.pnl_currency}
          unverifiedLabel={t('pnlCurrencyUnverified')}
          size="sm"
          align="right"
          showArrow
          className="pnl-value"
          title={hasPnl ? getPnLTooltipFn(trader.source || source || '', language) : undefined}
          style={{ opacity: hasPnl ? 1 : 0.4, cursor: hasPnl ? 'help' : 'default' }}
        />
      </Box>

      {/* Win% — neutral supporting stat (owner 2026-11-13: only ROI and PnL
          carry gain/loss color; a green >50% win rate read as a second signal). */}
      <Box className="col-winrate" style={RIGHT_CELL_STYLE}>
        {winRateContradictory ? (
          <NaIndicator
            source={trader.source || source}
            field="win_rate"
            rejectedNote={i18nT('winRateContradictionRejected')}
            t={t}
          />
        ) : trader.win_rate != null && Number.isFinite(Number(trader.win_rate)) ? (
          <Text
            size="sm"
            weight="medium"
            className="metric-neutral"
            style={{
              ...SUPPORTING_STAT_STYLE,
              opacity: trader.metrics_estimated ? 0.6 : 1,
            }}
            title={trader.metrics_estimated ? t('estimatedFromRoi') : undefined}
          >
            {trader.metrics_estimated ? '~' : ''}
            {formatPercentOneDecimal(Number(trader.win_rate))}
            <WinRateBasisQualifier basis={trader.win_rate_basis} t={t} short />
          </Text>
        ) : trader.trades_count === 0 ? (
          // Confirmed zero-trade wallet (explicit 0, NOT null/unknown): win% is
          // undefined by design — gains come from held positions. Labeled chip
          // instead of a dash so the row reads intentional, not broken.
          <span title={i18nT('holderTooltip')} style={HOLDER_CHIP_STYLE}>
            {i18nT('holderBadge')}
          </span>
        ) : (
          <NaIndicator source={trader.source || source} field="win_rate" t={t} />
        )}
      </Box>

      {/* MDD — neutral supporting stat. A drawdown is always a loss by
          definition, so a permanent red ▼ carried no information (owner
          2026-11-13). formatDrawdown already renders the leading minus. */}
      <Box className="col-mdd" style={RIGHT_CELL_STYLE}>
        {hasDrawdown ? (
          <Text
            size="sm"
            weight="medium"
            className="metric-neutral"
            title={trader.metrics_estimated ? t('estimatedFromRoi') : undefined}
            style={{
              ...SUPPORTING_STAT_STYLE,
              opacity: trader.metrics_estimated ? 0.6 : 1,
            }}
          >
            {`${trader.metrics_estimated ? '~' : ''}${drawdownDisplay}`}
          </Text>
        ) : (
          <NaIndicator
            source={trader.source || source}
            field="max_drawdown"
            t={t}
            rejectedNote={
              trader.mdd_contradiction || drawdownContradictory
                ? i18nT('drawdownContradictionRejected')
                : undefined
            }
          />
        )}
      </Box>

      {/* Sharpe Ratio */}
      <Box className="col-sharpe" style={RIGHT_CELL_STYLE}>
        {trader.sharpe_ratio != null && Number.isFinite(Number(trader.sharpe_ratio)) ? (
          <Text size="sm" weight="medium" style={SUPPORTING_STAT_STYLE}>
            {Number(trader.sharpe_ratio).toFixed(2)}
          </Text>
        ) : (
          <NaIndicator source={trader.source || source} field="sharpe_ratio" t={t} />
        )}
      </Box>

      {/* Followers — exchange copier count. Prefer `copiers` (populated: 90D max
          4756); `followers` is 0 for 100% of rows so it read as a dead dash
          (audit 2026-07-03). Fall back to followers for any source that fills it. */}
      <Box className="col-followers" style={RIGHT_CELL_STYLE}>
        {copierCount != null && copierCount > 0 ? (
          <Text size="sm" weight="semibold" style={STAT_TEXT_TERTIARY_STYLE}>
            {copierCount >= 1000 ? `${(copierCount / 1000).toFixed(1)}K` : copierCount}
          </Text>
        ) : (
          <NaIndicator source={trader.source || source} field="copiers" t={t} />
        )}
      </Box>

      {/* Trades Count */}
      <Box className="col-trades" style={RIGHT_CELL_STYLE}>
        {tradesCount != null ? (
          <Text size="sm" weight="semibold" style={STAT_TEXT_TERTIARY_STYLE}>
            {tradesCount >= 1000 ? `${(tradesCount / 1000).toFixed(1)}K` : tradesCount}
          </Text>
        ) : (
          <NaIndicator source={trader.source || source} field="trades_count" t={t} />
        )}
      </Box>
    </>
  )
})
