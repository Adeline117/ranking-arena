'use client'

/**
 * Weekly Cross-Exchange ROI Arena client island (spec §12.6): pooled 7d-ROI
 * podium + table across serving sources, with BitMart's official weekly
 * arena as a reference panel. Data arrives pre-fetched from the server
 * component (ISR 1800) — the island never fetches.
 *
 * Leaderboard-bar parity (2026-06): a real 3-up podium for the top-3, pooled
 * week range in the header, sortable headers with aria-sort, sticky thead +
 * frozen rank/trader columns, ROI/PnL routed through <Metric showArrow>, a
 * share affordance, and lazy avatars/logos with fallbacks.
 */

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { tokens, rankColors } from '@/lib/design-tokens'
import PageHeader from '@/app/components/ui/PageHeader'
import InfoTooltip from '@/app/components/ui/InfoTooltip'
import Metric from '@/app/components/ui/Metric'
import { Box, Text } from '@/app/components/base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { formatTimeAgo } from '@/lib/utils/date'
import { oldestDataTimestamp } from '@/lib/utils/data-time'
import { getExchangeLogoUrl } from '@/lib/utils/avatar'
import { useImageLoadState } from '@/lib/hooks/useImageLoadState'
import DerivedBoardBadge from '@/app/components/common/DerivedBoardBadge'
import ProvenanceFooter from '@/app/components/common/ProvenanceFooter'
import { formatPnlWithUnit, formatROI } from '@/lib/utils/format'
import {
  formatWeeklyRange,
  formatWeeklySnapshotSpan,
  formatWeeklyWinRate,
  isWeeklyPodiumEligible,
  isWeeklyRoiCapped,
  isWeeklyRoiContradictory,
  isWeeklyWinRateContradictory,
  weeklyTraderHref,
} from '@/lib/rankings/weekly-format'
import type {
  BitmartWeeklyCategoryKey,
  WeeklyLeaderRow,
  WeeklyLeaders,
} from '@/lib/data/serving/weekly-leaders'

const CATEGORY_I18N: Record<BitmartWeeklyCategoryKey, string> = {
  open: 'weeklyArenaCategoryOpen',
  low_lev: 'weeklyArenaCategoryLowLev',
  protected: 'weeklyArenaCategoryProtected',
}

const MEDALS = ['🥇', '🥈', '🥉'] as const
const MEDAL_RING = [rankColors.gold, rankColors.silver, rankColors.bronze] as const
const RANK_COL_WIDTH = 64 // px — fixed so the frozen trader column can offset by it
// #696: phones narrow the frozen rank + trader columns (CSS vars set in the
// page <style> block) so ROI stays on screen; desktop keeps 64px / 200px.
const RANK_COL_W = `var(--wka-rank-w, ${RANK_COL_WIDTH}px)`

function roiColor(v: number): string {
  return v >= 0 ? tokens.colors.accent.success : tokens.colors.accent.error
}

const TH_STYLE: React.CSSProperties = {
  padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.semibold,
  color: 'var(--color-text-tertiary)',
  textAlign: 'right',
  whiteSpace: 'nowrap',
}

const TD_STYLE: React.CSSProperties = {
  padding: `${tokens.spacing[3]} ${tokens.spacing[3]}`,
  fontSize: tokens.typography.fontSize.sm,
  textAlign: 'right',
  whiteSpace: 'nowrap',
  borderTop: '1px solid var(--color-border-primary)',
}

const SORT_BTN_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: tokens.spacing[1],
  background: 'none',
  border: 'none',
  padding: 0,
  margin: 0,
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

// ── Sorting ──────────────────────────────────────────────────────────────
type SortKey = 'rank' | 'trader' | 'exchange' | 'roi' | 'pnl' | 'winRate' | 'asOf'
type SortDir = 'asc' | 'desc'

type RankedWeeklyLeaderRow = WeeklyLeaderRow & {
  pooledRank: number
  /** #821: ROI and PnL disagree in sign — ROI shows "—" and ranks as missing. */
  roiContradictory: boolean
}

function finiteNumberOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function compareIdentity(a: WeeklyLeaderRow, b: WeeklyLeaderRow): number {
  if (a.source !== b.source) return a.source < b.source ? -1 : 1
  if (a.exchangeTraderId !== b.exchangeTraderId) {
    return a.exchangeTraderId < b.exchangeTraderId ? -1 : 1
  }
  return 0
}

const PODIUM_SIZE = 3

/**
 * Assign the official pooled rank before any user-selected table ordering.
 * The identity tie-break keeps equal-ROI rows deterministic across renders.
 *
 * #785: the top 3 are the best-ROI rows that are podium eligible (ROI below
 * the 10,000% clamp and PnL >= $1,000, isWeeklyPodiumEligible). Every other
 * row follows in ROI order; none is removed. With fewer than 3 eligible rows
 * the remaining places go to the next rows in ROI order.
 *
 * #821: a row whose ROI and PnL have opposite signs has no credible ROI, so —
 * like any contradicted metric (#774) — it ranks as missing: after every
 * credible row, never on the podium.
 */
export function rankWeeklyRows(rows: readonly WeeklyLeaderRow[]): RankedWeeklyLeaderRow[] {
  const byRoi = [...rows]
    .filter((row) => Number.isFinite(row.roi))
    .sort((a, b) => b.roi - a.roi || compareIdentity(a, b))
  const credible = byRoi.filter((row) => !isWeeklyRoiContradictory(row))
  const contradictory = byRoi.filter(isWeeklyRoiContradictory)
  const podium = credible.filter(isWeeklyPodiumEligible).slice(0, PODIUM_SIZE)
  const onPodium = new Set(podium)
  return [...podium, ...credible.filter((row) => !onPodium.has(row)), ...contradictory].map(
    (row, index) => ({
      ...row,
      pooledRank: index + 1,
      roiContradictory: isWeeklyRoiContradictory(row),
    })
  )
}

function defaultDir(key: SortKey): SortDir {
  return key === 'rank' || key === 'trader' || key === 'exchange' ? 'asc' : 'desc'
}

function sortValue(row: RankedWeeklyLeaderRow, key: SortKey): number | string | null {
  switch (key) {
    case 'rank':
      return row.pooledRank
    case 'trader':
      return (row.nickname ?? row.exchangeTraderId).toLowerCase()
    case 'exchange':
      return row.exchangeName.toLowerCase()
    case 'roi':
      // #821: a contradicted ROI renders "—", so it sorts as missing.
      return row.roiContradictory ? null : row.roi
    case 'pnl':
      return finiteNumberOrNull(row.pnl?.value)
    case 'winRate':
      // #873: a contradicted win rate renders "—", so it sorts as missing.
      return isWeeklyWinRateContradictory(row) ? null : finiteNumberOrNull(row.winRate)
    case 'asOf':
      return row.provenance.asOf
  }
}

function SortIndicator({ active, dir }: { active: boolean; dir: SortDir }) {
  return (
    <span aria-hidden="true" style={{ fontSize: '0.8em', opacity: active ? 1 : 0.3 }}>
      {active ? (dir === 'asc' ? '▲' : '▼') : '↕'}
    </span>
  )
}

function SortableTh({
  className,
  sortableKey,
  label,
  align,
  frozen,
  left,
  width,
  sortKey,
  sortDir,
  onSort,
  sortByLabel,
}: {
  className?: string
  sortableKey: SortKey
  label: string
  align: 'left' | 'right'
  frozen?: boolean
  left?: number | string
  width?: number | string
  sortKey: SortKey
  sortDir: SortDir
  onSort: (k: SortKey) => void
  sortByLabel: string
}) {
  const active = sortableKey === sortKey
  const ariaSort = !active ? 'none' : sortDir === 'asc' ? 'ascending' : 'descending'
  return (
    <th
      className={className}
      aria-sort={ariaSort}
      style={{
        ...TH_STYLE,
        textAlign: align,
        width,
        position: 'sticky',
        top: 0,
        left: frozen ? (left ?? 0) : undefined,
        zIndex: frozen ? 4 : 3,
        background: 'var(--color-bg-secondary)',
      }}
    >
      <button
        type="button"
        onClick={() => onSort(sortableKey)}
        aria-label={`${sortByLabel} ${label}`}
        style={{
          ...SORT_BTN_STYLE,
          justifyContent: align === 'left' ? 'flex-start' : 'flex-end',
          width: '100%',
        }}
      >
        <span>{label}</span>
        <SortIndicator active={active} dir={sortDir} />
      </button>
    </th>
  )
}

/**
 * An image with its initial behind it (#875). The initial shows while the
 * image is still pending (lazy rows below the fold) and when it fails, so a
 * row never has an empty avatar or logo slot; it is hidden once the image has
 * loaded so it cannot show through a transparent logo.
 */
function InitialBackedImage({
  src,
  initial,
  size,
  radius,
  kind,
}: {
  src: string | null
  initial: string
  size: number
  radius: string
  kind: 'avatar' | 'exchange-logo'
}) {
  const { state, imgProps } = useImageLoadState()
  const showImage = src !== null && state !== 'failed'
  const showInitial = !showImage || state !== 'loaded'
  return (
    <span
      aria-hidden="true"
      data-image-slot={kind}
      style={{
        position: 'relative',
        width: size,
        height: size,
        borderRadius: radius,
        flexShrink: 0,
        overflow: 'hidden',
        background: showInitial ? 'var(--color-bg-tertiary)' : 'transparent',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: tokens.typography.fontSize.xs,
        fontWeight: tokens.typography.fontWeight.bold,
        lineHeight: 1,
        color: 'var(--color-text-tertiary)',
      }}
    >
      {showInitial && <span data-image-initial="">{initial}</span>}
      {showImage && (
        <img
          {...imgProps}
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          style={{ position: 'absolute', inset: 0, borderRadius: radius, objectFit: 'cover' }}
        />
      )}
    </span>
  )
}

function TraderAvatar({ row, size }: { row: WeeklyLeaderRow; size: number }) {
  return (
    <InitialBackedImage
      kind="avatar"
      src={row.avatarSrc || null}
      initial={(row.nickname ?? row.exchangeTraderId).slice(0, 1).toUpperCase()}
      size={size}
      radius="50%"
    />
  )
}

function ExchangeLogo({ source, name, size }: { source: string; name: string; size: number }) {
  return (
    <InitialBackedImage
      kind="exchange-logo"
      src={getExchangeLogoUrl(source)}
      initial={name.slice(0, 1).toUpperCase()}
      size={size}
      radius={tokens.radius.sm}
    />
  )
}

function PodiumCard({
  row,
  place,
  roiDisplay,
}: {
  row: WeeklyLeaderRow
  place: number
  roiDisplay: string
}) {
  return (
    <Link
      href={weeklyTraderHref(row.exchangeTraderId, row.source)}
      style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}
    >
      <Box
        className="weekly-podium-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: tokens.spacing[2],
          textAlign: 'center',
          padding: tokens.spacing[4],
          borderRadius: tokens.radius.lg,
          border: '1px solid var(--color-border-primary)',
          borderTop: `3px solid ${MEDAL_RING[place]}`,
          background: 'var(--color-bg-secondary)',
        }}
      >
        <span aria-hidden="true" style={{ fontSize: tokens.typography.fontSize.xl }}>
          {MEDALS[place]}
        </span>
        <TraderAvatar row={row} size={48} />
        <Text
          size="sm"
          weight="bold"
          title={row.nickname ?? row.exchangeTraderId}
          style={{
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {row.nickname ?? row.exchangeTraderId}
        </Text>
        <Box style={{ display: 'inline-flex', alignItems: 'center', gap: tokens.spacing[1] }}>
          <ExchangeLogo source={row.source} name={row.exchangeName} size={14} />
          <Text size="xs" color="secondary">
            {row.exchangeName}
          </Text>
        </Box>
        <Metric
          className="weekly-podium-roi"
          value={row.roi}
          format="roi"
          display={roiDisplay}
          showArrow
          size="lg"
          as="span"
          style={{ maxWidth: '100%' }}
        />
        {/* #821: the PnL is half of the podium rule, so the card shows it. */}
        {row.pnl && Number.isFinite(row.pnl.value) && (
          <Metric
            className="weekly-podium-pnl"
            value={row.pnl.value}
            format="pnl"
            display={formatPnlWithUnit(row.pnl.value, row.pnl.currency)}
            showArrow
            size="sm"
            as="span"
            style={{ maxWidth: '100%' }}
          />
        )}
      </Box>
    </Link>
  )
}

export interface WeeklyArenaClientProps {
  data: WeeklyLeaders
}

export default function WeeklyArenaClient({ data }: WeeklyArenaClientProps) {
  const { t, language } = useLanguage()
  const { rows, bitmart } = data
  // #785: a ROI at the publication clamp reads "≥10,000%".
  const roiDisplay = (roi: number) =>
    isWeeklyRoiCapped(roi) ? t('weeklyArenaRoiCapped') : formatROI(roi)
  // #821: the table opens in the official order (the podium rule included), so
  // it continues the podium at #4 instead of re-sorting by raw ROI.
  const [sortKey, setSortKey] = useState<SortKey>('rank')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  // Assign canonical ranks once. Browsing by another column may move a row, but
  // must never relabel that row as a different official weekly rank.
  const rankedRows = useMemo(() => rankWeeklyRows(rows), [rows])
  const podium = useMemo(
    () => rankedRows.slice(0, PODIUM_SIZE).filter((row) => !row.roiContradictory),
    [rankedRows]
  )

  // #821: podium traders are shown once, on the podium — the table lists the rest.
  const sortedRows = useMemo(() => {
    const onPodium = new Set(podium)
    const arr = rankedRows.filter((row) => !onPodium.has(row))
    arr.sort((a, b) => {
      const av = sortValue(a, sortKey)
      const bv = sortValue(b, sortKey)
      const aNull = av === null || av === undefined
      const bNull = bv === null || bv === undefined
      if (aNull && bNull) return a.pooledRank - b.pooledRank
      if (aNull) return 1 // nulls always last
      if (bNull) return -1
      let cmp: number
      if (typeof av === 'string') cmp = av.localeCompare(bv as string)
      else cmp = (av as number) - (bv as number)
      if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp
      return a.pooledRank - b.pooledRank
    })
    return arr
  }, [rankedRows, podium, sortKey, sortDir])

  const newestAsOf = rankedRows.reduce<string | null>(
    (acc, r) => (acc === null || r.provenance.asOf > acc ? r.provenance.asOf : acc),
    null
  )

  // Footer "as of" is the OLDEST source time so one stale exchange cannot hide
  // behind a fresher one; the week window below still ends at the freshest.
  const oldestAsOf = oldestDataTimestamp(rankedRows.map((r) => r.provenance.asOf))

  // Pooled week window: the 7-day span ending at the freshest snapshot.
  const weekRange = useMemo(() => formatWeeklyRange(newestAsOf, language), [newestAsOf, language])

  // #873: state the snapshot time outright — the same trader can read
  // differently here and on the homepage 7D board, which is a later publication.
  const snapshotSpan = useMemo(
    () => formatWeeklySnapshotSpan(rankedRows.map((r) => r.provenance.asOf)),
    [rankedRows]
  )

  function onSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir(defaultDir(key))
    }
  }

  const renderTh = (
    sortableKey: SortKey,
    label: string,
    align: 'left' | 'right',
    opts?: { frozen?: boolean; left?: number | string; width?: number | string; className?: string }
  ) => (
    <SortableTh
      className={opts?.className}
      sortableKey={sortableKey}
      label={label}
      align={align}
      frozen={opts?.frozen}
      left={opts?.left}
      width={opts?.width}
      sortKey={sortKey}
      sortDir={sortDir}
      onSort={onSort}
      sortByLabel={t('sortBy')}
    />
  )

  async function onShare() {
    const url = typeof window !== 'undefined' ? window.location.href : ''
    if (!url) return
    const nav = typeof navigator !== 'undefined' ? navigator : undefined
    if (nav?.share) {
      try {
        await nav.share({ title: t('weeklyArenaTitle'), url })
        return
      } catch {
        // user dismissed the share sheet — fall through to clipboard
      }
    }
    try {
      // Guard BEFORE awaiting: `nav?.clipboard?.writeText` short-circuits to
      // undefined (no throw) when the Clipboard API is missing, which would
      // falsely report success below.
      if (!nav?.clipboard?.writeText) throw new Error('Clipboard API unavailable')
      await nav.clipboard.writeText(url)
      setCopyFailed(false)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      // clipboard blocked (insecure context / permissions) — surface it on the button
      console.warn('[WeeklyArena] copy link failed:', err)
      setCopied(false)
      setCopyFailed(true)
      setTimeout(() => setCopyFailed(false), 2000)
    }
  }

  return (
    <Box>
      {/* row hover + frozen-cell backgrounds (inline styles cannot express :hover) */}
      <style>{`
        .wka-frozen { background: var(--color-bg-secondary); }
        .wka-row:hover td { background: var(--color-bg-tertiary); }
        .wka-row:hover .wka-frozen { background: var(--color-bg-tertiary); }
        .wka-row:focus-within td { background: var(--color-bg-tertiary); }
        .wka-exch-inline, .wka-scroll-hint { display: none; }
        @media (max-width: 767px) {
          .wka-table { --wka-rank-w: 44px; --wka-name-max: 84px; }
          .wka-table th, .wka-table td { padding-left: 8px !important; padding-right: 8px !important; }
          .wka-col-exchange { display: none; }
          .wka-exch-inline { display: inline-flex; flex-shrink: 0; }
          .wka-scroll-hint { display: block; }
        }
      `}</style>

      <Box
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: tokens.spacing[3],
        }}
      >
        <Box>
          <PageHeader
            title={t('weeklyArenaTitle')}
            subtitle={
              <>
                {t('weeklyArenaSubtitle')} <InfoTooltip text={t('weeklyArenaNote')} />
              </>
            }
            compact
          />
          {weekRange && (
            <Text
              size="xs"
              color="tertiary"
              style={{ display: 'block', marginTop: tokens.spacing[1] }}
            >
              {weekRange}
            </Text>
          )}
          {snapshotSpan && (
            <Text
              size="xs"
              color="tertiary"
              className="wka-snapshot-note"
              style={{ display: 'block', marginTop: tokens.spacing[1] }}
            >
              {snapshotSpan.single
                ? t('weeklyArenaSnapshotAt').replace('{time}', snapshotSpan.newest)
                : t('weeklyArenaSnapshotSpan')
                    .replace('{from}', snapshotSpan.oldest)
                    .replace('{to}', snapshotSpan.newest)}{' '}
              {t('weeklyArenaSnapshotDiffers')}
            </Text>
          )}
        </Box>

        {rankedRows.length > 0 && (
          <button
            type="button"
            onClick={onShare}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: tokens.spacing[1],
              padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: tokens.typography.fontWeight.semibold,
              color: copyFailed ? 'var(--color-error)' : 'var(--color-text-secondary)',
              background: 'transparent',
              border: '1px solid var(--color-border-primary)',
              borderRadius: tokens.radius.md,
              cursor: 'pointer',
            }}
          >
            {copied ? t('linkCopied') : copyFailed ? t('copyFailed') : t('share')}
          </button>
        )}
      </Box>

      {rankedRows.length === 0 ? (
        <Box
          style={{
            marginTop: tokens.spacing[4],
            padding: tokens.spacing[8],
            textAlign: 'center',
            border: '1px solid var(--color-border-primary)',
            borderRadius: tokens.radius.lg,
          }}
        >
          <Text size="sm" color="tertiary">
            {t('weeklyArenaEmpty')}
          </Text>
        </Box>
      ) : (
        <>
          {/* ── Top-3 podium (canonical ROI ranking) ── */}
          {podium.length > 0 && (
            <Box
              className="weekly-podium-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: tokens.spacing[3],
                marginTop: tokens.spacing[4],
                marginBottom: tokens.spacing[2],
              }}
            >
              {podium.map((row, i) => (
                <PodiumCard
                  key={`${row.source}:${row.exchangeTraderId}`}
                  row={row}
                  place={i}
                  roiDisplay={roiDisplay(row.roi)}
                />
              ))}
            </Box>
          )}
          {/* #821: the rule sits next to the podium it explains, so a higher
              ROI at #4 and below reads as intended rather than as a bug. */}
          {podium.length > 0 && (
            <Text
              size="xs"
              color="tertiary"
              className="weekly-podium-rule"
              style={{ display: 'block', marginBottom: tokens.spacing[4] }}
            >
              {t('weeklyArenaPodiumRule')}
            </Text>
          )}

          {/* #821: with every trader on the podium there is nothing left to list. */}
          {sortedRows.length > 0 && (
            <>
              <Text
                size="xs"
                color="tertiary"
                className="wka-scroll-hint"
                style={{ marginBottom: tokens.spacing[1] }}
              >
                {t('tableSwipeHint')} →
              </Text>
              <Box
                style={{
                  overflowX: 'auto',
                  border: '1px solid var(--color-border-primary)',
                  borderRadius: tokens.radius.lg,
                  background: 'var(--color-bg-secondary)',
                }}
              >
                <table className="wka-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      {/* Official pooled rank (the default order); browsing by
                      another column moves rows but never relabels a rank. */}
                      {renderTh('rank', t('weeklyArenaColRank'), 'left', {
                        frozen: true,
                        left: 0,
                        width: RANK_COL_W,
                      })}
                      {renderTh('trader', t('weeklyArenaColTrader'), 'left', {
                        frozen: true,
                        left: RANK_COL_W,
                      })}
                      {renderTh('exchange', t('weeklyArenaColExchange'), 'left', {
                        className: 'wka-col-exchange',
                      })}
                      {renderTh('roi', t('weeklyArenaColRoi'), 'right')}
                      {renderTh('pnl', t('weeklyArenaColPnl'), 'right')}
                      {renderTh('winRate', t('weeklyArenaColWinRate'), 'right')}
                      {renderTh('asOf', t('weeklyArenaColAsOf'), 'right')}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.map((row) => (
                      <tr key={`${row.source}:${row.exchangeTraderId}`} className="wka-row">
                        <td
                          className="wka-frozen"
                          style={{
                            ...TD_STYLE,
                            textAlign: 'left',
                            fontWeight: tokens.typography.fontWeight.bold,
                            width: RANK_COL_W,
                            position: 'sticky',
                            left: 0,
                            zIndex: 2,
                          }}
                        >
                          {/* Plain number, same as the homepage ranking (#696);
                          the medals live on the podium only (#821). */}
                          {row.pooledRank}
                        </td>
                        <td
                          className="wka-frozen"
                          style={{
                            ...TD_STYLE,
                            textAlign: 'left',
                            position: 'sticky',
                            left: RANK_COL_W,
                            zIndex: 2,
                            boxShadow: '6px 0 8px -4px var(--color-overlay-medium)',
                          }}
                        >
                          <Link
                            href={weeklyTraderHref(row.exchangeTraderId, row.source)}
                            data-trader-name={row.nickname ?? row.exchangeTraderId}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: tokens.spacing[2],
                              textDecoration: 'none',
                              color: 'var(--color-text-primary)',
                            }}
                          >
                            <TraderAvatar row={row} size={24} />
                            <Text
                              size="sm"
                              weight="bold"
                              style={{
                                display: 'inline-block',
                                maxWidth: 'var(--wka-name-max, 200px)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                verticalAlign: 'middle',
                              }}
                            >
                              {row.nickname ?? row.exchangeTraderId}
                            </Text>
                            {row.traderKind === 'bot' && (
                              <Text size="xs" color="tertiary">
                                {t('traderKindBot')}
                              </Text>
                            )}
                            {/* Phones hide the exchange column; its logo rides here. */}
                            <span className="wka-exch-inline">
                              <ExchangeLogo source={row.source} name={row.exchangeName} size={14} />
                            </span>
                          </Link>
                        </td>
                        <td className="wka-col-exchange" style={{ ...TD_STYLE, textAlign: 'left' }}>
                          <Box
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: tokens.spacing[2],
                            }}
                          >
                            <ExchangeLogo source={row.source} name={row.exchangeName} size={16} />
                            <Text size="xs" color="secondary">
                              {row.exchangeName}
                            </Text>
                            {row.provenance.derived && <DerivedBoardBadge />}
                          </Box>
                        </td>
                        <td style={TD_STYLE}>
                          {row.roiContradictory ? (
                            // #821: ROI and PnL disagree in sign — "—" plus the
                            // reason, as for other contradicted metrics (#774).
                            <span
                              className="wka-roi-contradiction"
                              title={t('weeklyArenaRoiContradictionRejected')}
                              role="img"
                              aria-label={t('weeklyArenaRoiContradictionRejected')}
                              style={{ color: 'var(--color-text-tertiary)', cursor: 'help' }}
                            >
                              —
                            </span>
                          ) : (
                            <Metric
                              value={row.roi}
                              format="roi"
                              display={roiDisplay(row.roi)}
                              showArrow
                              size="sm"
                              as="span"
                            />
                          )}
                        </td>
                        <td style={TD_STYLE}>
                          {row.pnl && Number.isFinite(row.pnl.value) ? (
                            <Metric
                              value={row.pnl.value}
                              format="pnl"
                              display={formatPnlWithUnit(row.pnl.value, row.pnl.currency)}
                              showArrow
                              size="sm"
                              as="span"
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td style={TD_STYLE}>
                          {isWeeklyWinRateContradictory(row) ? (
                            // #873: 0% win rate on a profitable week — "—" plus
                            // the reason, same rule as the homepage (#774).
                            <span
                              className="wka-winrate-contradiction"
                              title={t('winRateContradictionRejected')}
                              role="img"
                              aria-label={t('winRateContradictionRejected')}
                              style={{ color: 'var(--color-text-tertiary)', cursor: 'help' }}
                            >
                              —
                            </span>
                          ) : (
                            formatWeeklyWinRate(finiteNumberOrNull(row.winRate))
                          )}
                        </td>
                        <td style={{ ...TD_STYLE, color: 'var(--color-text-tertiary)' }}>
                          <time
                            dateTime={row.provenance.asOf}
                            title={new Date(row.provenance.asOf).toLocaleString()}
                            suppressHydrationWarning
                          >
                            {formatTimeAgo(row.provenance.asOf, language)}
                          </time>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>
            </>
          )}
        </>
      )}

      {/* ── BitMart official weekly arena — reference panel (spec §12.6) ── */}
      {bitmart && (
        <Box
          style={{
            marginTop: tokens.spacing[6],
            padding: tokens.spacing[4],
            border: '1px solid var(--color-border-primary)',
            borderRadius: tokens.radius.lg,
            background: 'var(--color-bg-secondary)',
          }}
        >
          <Box
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: tokens.spacing[2],
              marginBottom: tokens.spacing[3],
            }}
          >
            <Text size="md" weight="bold">
              {t('weeklyArenaBitmartTitle')}
            </Text>
            <Text size="xs" color="tertiary">
              {bitmart.startDate} → {bitmart.endDate} · {bitmart.year} W{bitmart.week}
            </Text>
          </Box>

          <Box
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: tokens.spacing[4],
            }}
          >
            {bitmart.categories.map((cat) => (
              <Box key={cat.key}>
                <Text
                  size="xs"
                  color="tertiary"
                  weight="bold"
                  style={{ display: 'block', marginBottom: tokens.spacing[2] }}
                >
                  {t(CATEGORY_I18N[cat.key])}
                </Text>
                <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[1] }}>
                  {cat.entries.slice(0, 5).map((entry, i) => (
                    <Box
                      key={`${entry.name}-${i}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: tokens.spacing[2],
                      }}
                    >
                      <Text
                        size="sm"
                        style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                      >
                        {i + 1}. {entry.name}
                        {entry.leverageLimit ? ` · ≤${entry.leverageLimit}x` : ''}
                      </Text>
                      <Text
                        size="sm"
                        weight="bold"
                        style={{
                          color: roiColor(entry.roiPct),
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatROI(entry.roiPct)}
                      </Text>
                    </Box>
                  ))}
                </Box>
              </Box>
            ))}
          </Box>

          {bitmart.fetchedAt && (
            <ProvenanceFooter
              provenance={{ source: 'bitmart_futures', asOf: bitmart.fetchedAt }}
              exchangeName="BitMart"
            />
          )}
        </Box>
      )}

      {oldestAsOf && (
        <ProvenanceFooter provenance={{ source: 'arena', asOf: oldestAsOf }} exchangeName="Arena" />
      )}
    </Box>
  )
}
