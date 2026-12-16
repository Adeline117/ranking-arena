'use client'

/**
 * Mobile ranking (<768px): compact ~56px table rows instead of ~240px cards.
 *
 * Owner decision 2026-11-13. One row = rank, avatar + name (+ source tag),
 * Arena Score (primary, 18px) and ONE user-chosen secondary metric
 * (ROI / PnL / Win% / MDD, default ROI). Geometry lives in a single CSS block
 * (`.mrow*` in lib/performance/critical-css.ts) shared with the SSR shell
 * (SSRRankingTable carries the same classes), so hydration cannot jump.
 *
 * The secondary metric is chosen by CSS, not by React: every row renders all
 * four values and `html[data-rank-metric]` decides which one is visible. That
 * keeps the server HTML, the pre-paint inline script and the client tree on
 * one source of truth with no hydration mismatch.
 */

import React, { memo, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { isAllTime90dSource } from '@/lib/utils/all-time-90d'
import { useRankingPeriod } from './RankingPeriodContext'
import { AllTime90dBadge } from './AllTime90dBadge'
import Metric from '../ui/Metric'
import VerifiedPnlMetric from './VerifiedPnlMetric'
import { HighlightedName } from './HighlightedName'
import { TraderAvatar, ScoreConfidenceIndicator, areTraderPropsEqual } from './shared/TraderDisplay'
import { TraderRowSwipeActions } from './TraderRowSwipeActions'
import { formatDisplayName } from './utils'
import type { SourceInfo } from './utils'
import { describeRowProvenance } from './row-provenance'
import type { Trader } from './RankingTable'
import { normalizeFiniteScore, type SortColumn, type SortDir } from './RankingTableTypes'
import { getScoreColor } from '@/lib/utils/score-colors'
import {
  formatDrawdown,
  formatPercentOneDecimal,
  formatROI,
  NULL_DISPLAY,
  formatScoreWhole,
} from '@/lib/utils/format'
import { isContradictoryDrawdown, isContradictoryWinRate } from '@/lib/utils/metric-plausibility'
import { useComparisonStore } from '@/lib/stores/comparisonStore'
import type { CompareAccountRef } from '@/lib/compare/identity'
import WinRateBasisQualifier from '../ui/WinRateBasisQualifier'
import RoiBasisQualifier from '../ui/RoiBasisQualifier'
import { publishedRoiBasis } from '@/lib/utils/roi-basis'
import {
  SOURCE_FIELD_GAP_NOTE_KEYS,
  sourceFieldGapNote,
  type SourceFieldGapNote,
} from '@/lib/rankings/source-field-gap-note'
import { NA_LABEL_STYLE } from './TraderRowStyles'
import {
  MOBILE_METRICS,
  type MobileMetric,
  LS_KEY_MOBILE_METRIC,
  isMobileMetric,
  readStoredMobileMetric,
  applyMobileMetric,
} from './mobile-metric'

// ── Secondary-metric preference (shared constants live in mobile-metric.ts) ──

const METRIC_LABEL_KEYS: Record<MobileMetric, string> = {
  roi: 'roi',
  pnl: 'pnl',
  win: 'winRatePercent',
  mdd: 'mdd',
}

const SORT_LABEL_KEYS: Record<SortColumn, string> = {
  score: 'score',
  roi: 'roi',
  pnl: 'pnl',
  winrate: 'winRatePercent',
  mdd: 'mdd',
  sortino: 'sortino',
}
const MOBILE_SORT_COLUMNS: readonly SortColumn[] = ['score', 'roi', 'pnl', 'winrate', 'mdd']
const METRIC_TO_SORT: Record<MobileMetric, SortColumn> = {
  roi: 'roi',
  pnl: 'pnl',
  win: 'winrate',
  mdd: 'mdd',
}
const SORT_TO_METRIC: Partial<Record<SortColumn, MobileMetric>> = {
  roi: 'roi',
  pnl: 'pnl',
  winrate: 'win',
  mdd: 'mdd',
}

function sortOptionLabel(t: (key: string) => string, col: SortColumn, dir: SortDir): string {
  return `${t(SORT_LABEL_KEYS[col])} ${dir === 'desc' ? '↓' : '↑'}`
}

// ── Header (sort picker + column labels + metric picker) ─────────────────────

export interface MobileRankHeaderProps {
  sortColumn?: SortColumn
  sortDir?: SortDir
  /** Server-side re-sort. Without it the header shows a static "Trader" label. */
  onSortChange?: (column: SortColumn, dir: SortDir) => void
}

export function MobileRankHeader({
  sortColumn = 'score',
  sortDir = 'desc',
  onSortChange,
}: MobileRankHeaderProps = {}) {
  const { t } = useLanguage()
  const [metric, setMetric] = useState<MobileMetric>('roi')

  useEffect(() => {
    const stored = readStoredMobileMetric()
    setMetric(stored)
    applyMobileMetric(stored)
  }, [])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value
    if (!isMobileMetric(next)) return
    setMetric(next)
    applyMobileMetric(next)
    try {
      localStorage.setItem(LS_KEY_MOBILE_METRIC, next)
    } catch {
      /* non-fatal: the choice still applies for this session */
    }
  }, [])

  const sortColumns = MOBILE_SORT_COLUMNS.includes(sortColumn)
    ? MOBILE_SORT_COLUMNS
    : [...MOBILE_SORT_COLUMNS, sortColumn]

  const handleSortSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const [col, dir] = e.target.value.split(':') as [SortColumn, SortDir]
    if (!SORT_LABEL_KEYS[col] || (dir !== 'asc' && dir !== 'desc')) return
    // Sorting by a metric also shows that metric in the row's metric column,
    // so the sorted values are always visible (#696).
    const asMetric = SORT_TO_METRIC[col]
    if (asMetric) {
      setMetric(asMetric)
      applyMobileMetric(asMetric)
      try {
        localStorage.setItem(LS_KEY_MOBILE_METRIC, asMetric)
      } catch {
        /* non-fatal */
      }
    }
    onSortChange?.(col, dir)
  }

  // Column labels stay unique (#, Trader, Score, metric). The active sort is
  // shown as a direction arrow on the matching column label; the sort picker
  // itself is a separate pill control, never a column name (#696).
  const dirArrow = sortDir === 'desc' ? '↓' : '↑'
  const arrowFor = (col: SortColumn) =>
    onSortChange && sortColumn === col ? (
      <span className="mrow-head-dir" data-testid={`mobile-rank-sort-dir-${col}`}>
        {dirArrow}
      </span>
    ) : null

  return (
    <div className="mrow-head" data-testid="mobile-rank-header">
      <span>#</span>
      <span className="mrow-head-trader">
        <span className="mrow-head-trader-label">{t('trader')}</span>
        {onSortChange && (
          <span className="mrow-head-sort">
            {/* Same transparent-native-select pattern as the metric picker. */}
            <span className="mrow-head-sort-pill" aria-hidden="true">
              <svg
                width={10}
                height={10}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4" />
              </svg>
              {t('rankingMobileSortShort')}
            </span>
            <select
              className="mrow-head-select"
              aria-label={t('rankingMobileSortLabel')}
              value={`${sortColumn}:${sortDir}`}
              onChange={handleSortSelect}
              data-testid="mobile-rank-sort-select"
            >
              {sortColumns.flatMap((col) =>
                (['desc', 'asc'] as const).map((dir) => (
                  <option key={`${col}:${dir}`} value={`${col}:${dir}`}>
                    {sortOptionLabel(t, col, dir)}
                  </option>
                ))
              )}
            </select>
          </span>
        )}
      </span>
      <span className="mrow-head-score">
        {t('score')}
        {arrowFor('score')}
      </span>
      <span className="mrow-head-metric">
        {/* Visible label follows html[data-rank-metric] like the rows do. */}
        <span className="mrow-head-metric-label" aria-hidden={onSortChange ? undefined : true}>
          {MOBILE_METRICS.map((m) => (
            <span key={m} className={`mrow-m mrow-m-${m}`}>
              {t(METRIC_LABEL_KEYS[m])}
              {arrowFor(METRIC_TO_SORT[m])}
            </span>
          ))}
          {!onSortChange && (
            <svg width={8} height={8} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M4 8h16l-8 10z" />
            </svg>
          )}
        </span>
        {/* #907: one control per header. With a sort handler the "Sort" pill is
            the only picker — it already switches this column to the sorted
            metric — so the metric label is plain text. Without one (static
            lists) this metric picker is the only control. */}
        {!onSortChange && (
          <select
            className="mrow-head-select"
            aria-label={t('rankingMobileMetricLabel')}
            value={metric}
            onChange={handleChange}
            data-testid="mobile-rank-metric-select"
          >
            {MOBILE_METRICS.map((m) => (
              <option key={m} value={m}>
                {t(METRIC_LABEL_KEYS[m])}
              </option>
            ))}
          </select>
        )}
      </span>
    </div>
  )
}

// ── Row ──────────────────────────────────────────────────────────────────────

export interface TraderMobileRowProps {
  trader: Trader
  rank: number
  source?: string
  language: string
  searchQuery?: string
  parseSourceInfo: (src: string) => SourceInfo
}

function FieldGapLabel({ gap, t }: { gap: SourceFieldGapNote; t: (key: string) => string }) {
  const keys = SOURCE_FIELD_GAP_NOTE_KEYS[gap]
  return (
    <span data-field-gap={gap} title={t(keys.tip)} style={NA_LABEL_STYLE}>
      {t(keys.short)}
    </span>
  )
}

export const TraderMobileRow = memo(
  function TraderMobileRow({
    trader,
    rank,
    source,
    language,
    searchQuery = '',
    parseSourceInfo,
  }: TraderMobileRowProps) {
    const { t } = useLanguage()
    const rankingPeriod = useRankingPeriod()
    const traderHandle = trader.handle || trader.id
    const traderSource = trader.source || source || ''
    const href = `/trader/${encodeURIComponent(trader.id)}${trader.source ? `?platform=${encodeURIComponent(trader.source)}` : ''}`
    const displayName =
      trader.display_name || formatDisplayName(traderHandle, trader.source || source, trader.id)
    const sourceInfo = parseSourceInfo(traderSource)
    const compareAccount: CompareAccountRef = { id: trader.id, source: traderSource }

    // Idle-window rows were not scored: no score, and the label says why.
    const isIdleWindow = trader.idle_window === true
    const provenance = describeRowProvenance(
      {
        source: trader.source || source,
        // #1199: the row's own data time when known, else the source watermark.
        // #1373: data_as_of is the OLDEST of a row's public values, so on a
        // native board a profile-captured risk metric drags it hours behind the
        // board capture that dated ROI/PnL. Only a derived period uses it.
        asOf:
          trader.period_derived === true
            ? (trader.data_as_of ?? trader.source_as_of)
            : trader.source_as_of,
        evidenceGrade: trader.evidence_grade,
      },
      t,
      language
    )
    // #1344: this period's figures come from account detail pages. A narrow
    // row shows only the info mark; its title and the row's label carry the
    // words, and the trader page explains it in full.
    const derivedLabel = trader.period_derived === true ? t('rowDerivedPeriod') : null
    const derivedTip = t('traderDataSourceDerivedTip')
    const showDerived =
      derivedLabel !== null &&
      derivedLabel !== 'rowDerivedPeriod' &&
      derivedTip !== 'traderDataSourceDerivedTip'
    const score = isIdleWindow ? null : normalizeFiniteScore(trader.arena_score)
    const roi = normalizeFiniteScore(trader.roi)
    const roiBasis = publishedRoiBasis(roi, trader.roi_basis)
    const pnl = normalizeFiniteScore(trader.pnl)
    // #774: exchange 0s that the window's PnL/ROI contradicts render as "—".
    const winRateContradictory = isContradictoryWinRate(trader.win_rate, pnl)
    const drawdownContradictory = isContradictoryDrawdown(trader.max_drawdown, pnl, roi)
    const winRate = winRateContradictory ? null : normalizeFiniteScore(trader.win_rate)
    const parsedDrawdown = trader.max_drawdown == null ? null : Number(trader.max_drawdown)
    const drawdownDisplay = drawdownContradictory ? NULL_DISPLAY : formatDrawdown(parsedDrawdown)
    const estimatedPrefix = trader.metrics_estimated ? '~' : ''
    // #1128: a blank the exchange itself explains says so, as on desktop
    // (#1005). A value Arena rejected, or a holder wallet, keeps its own text.
    const winRateGap =
      winRate == null && !winRateContradictory && trader.trades_count !== 0
        ? sourceFieldGapNote(traderSource, 'win_rate')
        : null
    const drawdownGap =
      drawdownDisplay === NULL_DISPLAY && !drawdownContradictory && !trader.mdd_contradiction
        ? sourceFieldGapNote(traderSource, 'max_drawdown')
        : null

    const isSelected = useComparisonStore(
      useCallback(
        (s) => s.isSelected({ id: trader.id, source: traderSource }),
        [trader.id, traderSource]
      )
    )

    const handleCompareToggle = (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (isSelected) {
        useComparisonStore.getState().removeTrader(compareAccount)
        return true
      }
      return useComparisonStore.getState().addTrader({
        id: trader.id,
        handle: traderHandle,
        source: traderSource,
        avatarUrl: trader.avatar_url || undefined,
      })
    }

    const showAllTime = rankingPeriod === '90D' && isAllTime90dSource(traderSource)
    const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}${href}` : href
    const roiAria =
      roi != null ? t('roiValueAria').replace('{value}', formatROI(roi)) : t('roiUnknown')
    const scoreAria = isIdleWindow
      ? t('noTradingThisPeriod')
      : score != null
        ? t('arenaScoreAria').replace('{score}', formatScoreWhole(score))
        : t('arenaScoreUnknownAria')

    return (
      <TraderRowSwipeActions
        onCompareToggle={handleCompareToggle}
        shareUrl={shareUrl}
        displayName={displayName}
      >
        <Link
          href={href}
          prefetch={false}
          className={`mrow${rank <= 3 ? ` mrow-top mrow-top-${rank}` : ''}${isSelected ? ' mrow-selected' : ''}`}
          aria-label={`#${rank} ${displayName}, ${scoreAria}, ${roiAria}${showDerived ? `, ${derivedLabel}` : ''}`}
          data-rank={rank}
        >
          <span className="mrow-rank">{rank}</span>

          <span className="mrow-trader">
            <TraderAvatar
              traderId={trader.id}
              displayName={displayName}
              avatarUrl={trader.avatar_url}
              avatarMirrorUrl={trader.avatar_url_mirror}
              rank={rank}
              size={32}
            />
            <span className="mrow-copy">
              <span className="mrow-name">
                <HighlightedName text={displayName} query={searchQuery} />
              </span>
              <span className={`mrow-tag${provenance || showDerived ? ' mrow-tag-split' : ''}`}>
                <span className="mrow-tag-src">
                  {sourceInfo.exchange}
                  <span className="mrow-tag-type"> · {sourceInfo.type}</span>
                  {isIdleWindow && (
                    <span className="rank-idle-window" data-testid="idle-window-label">
                      {' · '}
                      {t('noTradingThisPeriod')}
                    </span>
                  )}
                </span>
                {/* #907: the time is its own non-shrinking part, so a long
                    source label is what gets the ellipsis. */}
                {provenance && (
                  <span className="mrow-tag-time">
                    {' · '}
                    <time
                      className="row-data-as-of"
                      dateTime={provenance.iso}
                      title={provenance.full}
                      suppressHydrationWarning
                    >
                      {provenance.short}
                    </time>
                  </span>
                )}
                {showDerived && (
                  <span
                    className="mrow-tag-derived row-derived-period"
                    data-derived-period
                    title={`${derivedLabel}: ${derivedTip}`}
                  >
                    {' '}
                    <span aria-hidden="true">&#9432;</span>
                  </span>
                )}
              </span>
            </span>
          </span>

          <span className="mrow-score-cell" aria-hidden="true">
            {score != null ? (
              <span
                className="mrow-score"
                title={t('scoreRingColorHint')}
                style={{ '--mrow-score-ring': getScoreColor(score) } as React.CSSProperties}
              >
                {formatScoreWhole(score)}
                <ScoreConfidenceIndicator trader={trader} />
              </span>
            ) : (
              <span className="mrow-score mrow-score-empty">{NULL_DISPLAY}</span>
            )}
          </span>

          {/* Secondary metric — all four rendered, html[data-rank-metric] shows one. */}
          {/* #847: the "All-time" chip sits under the ROI it qualifies (as on
              desktop). In the source-tag line it overflowed onto the Score. */}
          {/* #1033: the basis qualifier does not fit beside the number in the
              84px column, so it stacks under it like the "All-time" chip. */}
          <span
            className={`mrow-m mrow-m-roi${showAllTime || roiBasis !== null ? ' mrow-m-stacked' : ''}`}
          >
            <Metric value={roi} format="roi" size="md" showArrow as="span" />
            <RoiBasisQualifier basis={roiBasis} t={t} short />
            {showAllTime && <AllTime90dBadge />}
          </span>
          <span className="mrow-m mrow-m-pnl">
            <VerifiedPnlMetric
              pnl={pnl}
              currency={trader.pnl_currency}
              unverifiedLabel={t('pnlCurrencyUnverified')}
              size="sm"
              showArrow
              as="span"
            />
          </span>
          <span className="mrow-m mrow-m-win">
            <span
              className="rank-stat"
              title={
                winRateContradictory
                  ? t('winRateContradictionRejected')
                  : trader.metrics_estimated
                    ? t('estimatedFromRoi')
                    : undefined
              }
              role={winRateContradictory ? 'img' : undefined}
              aria-label={winRateContradictory ? t('winRateContradictionRejected') : undefined}
            >
              {winRate != null ? (
                `${estimatedPrefix}${formatPercentOneDecimal(winRate)}`
              ) : winRateGap ? (
                <FieldGapLabel gap={winRateGap} t={t} />
              ) : winRateContradictory ? (
                NULL_DISPLAY
              ) : trader.trades_count === 0 ? (
                t('holderBadge')
              ) : (
                NULL_DISPLAY
              )}
              {winRate != null && (
                <WinRateBasisQualifier basis={trader.win_rate_basis} t={t} short />
              )}
            </span>
          </span>
          <span className="mrow-m mrow-m-mdd">
            <span
              className="rank-stat"
              title={
                drawdownContradictory ||
                (drawdownDisplay === NULL_DISPLAY && trader.mdd_contradiction)
                  ? t('drawdownContradictionRejected')
                  : trader.metrics_estimated
                    ? t('estimatedFromRoi')
                    : undefined
              }
              role={drawdownContradictory ? 'img' : undefined}
              aria-label={drawdownContradictory ? t('drawdownContradictionRejected') : undefined}
            >
              {drawdownGap ? (
                <FieldGapLabel gap={drawdownGap} t={t} />
              ) : drawdownDisplay === NULL_DISPLAY ? (
                NULL_DISPLAY
              ) : (
                `${estimatedPrefix}${drawdownDisplay}`
              )}
            </span>
          </span>
        </Link>
      </TraderRowSwipeActions>
    )
  },
  (prev, next) => areTraderPropsEqual(prev, next) && prev.source === next.source
)
