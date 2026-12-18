'use client'

/**
 * The trader's published figures for each ranking period, side by side.
 *
 * The history charts and the detailed statistics are not published (the
 * public /core projection is quarantined, lib/data/serving/core-quarantine.ts),
 * which left the body of the profile empty. These numbers are a different
 * matter: they are the values the sealed public ranking already shows for this
 * trader on the 7, 30 and 90 day boards, carried by the first-screen entries
 * (overlayPublicFirstScreenRanking). Showing them here publishes nothing new.
 *
 * Only a period whose ranking is `verified` contributes; any other period
 * reads "—". With no verified period the block is not rendered.
 */

import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import {
  NULL_DISPLAY,
  formatDrawdown,
  formatPercentOneDecimal,
  formatROI,
} from '@/lib/utils/format'
import { formatVerifiedPnl } from '@/lib/utils/pnl-currency'
import { earlierValuesAsOf } from '@/lib/utils/data-time'
import { formatTimeAgo, type Locale } from '@/lib/utils/date'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import { EXCHANGE_MDD_ROI_POINTS_KEY } from '@/lib/data/serving/board-extras'
import WinRateBasisQualifier from '@/app/components/ui/WinRateBasisQualifier'
import RoiBasisQualifier from '@/app/components/ui/RoiBasisQualifier'
import { publishedRoiBasis, type RoiBasis } from '@/lib/utils/roi-basis'
import { parseWinRateBasis, type WinRateBasis } from '@/lib/utils/win-rate-basis'
import {
  SOURCE_FIELD_GAP_NOTE_KEYS,
  sourceFieldGapNote,
  type SourceFieldGapNote,
} from '@/lib/rankings/source-field-gap-note'
import type { SourceAvailabilityField } from '@/lib/rankings/source-field-availability'

type Entry = TraderFirstScreen['entries'][number]

const PERIODS = [
  { timeframe: 7, labelKey: 'days7', window: '7D' },
  { timeframe: 30, labelKey: 'days30', window: '30D' },
  { timeframe: 90, labelKey: 'days90', window: '90D' },
] as const

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const toneColor = (value: number | null | undefined): string | undefined =>
  !finite(value)
    ? undefined
    : value >= 0
      ? 'var(--color-accent-success)'
      : 'var(--color-accent-error)'

const GRID_STYLE: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(72px, 1.2fr) repeat(3, minmax(0, 1fr))',
  columnGap: tokens.spacing[2],
}

const CELL_STYLE: CSSProperties = {
  padding: `${tokens.spacing[2]} 0`,
  borderTop: `1px solid ${tokens.colors.border.primary}`,
  fontSize: tokens.typography.fontSize.sm,
  fontVariantNumeric: 'tabular-nums',
  textAlign: 'right',
  overflowWrap: 'anywhere',
  minWidth: 0,
}

const HEAD_STYLE: CSSProperties = {
  padding: `0 0 ${tokens.spacing[2]}`,
  fontSize: tokens.typography.fontSize.xs,
  color: tokens.colors.text.tertiary,
  textAlign: 'right',
}

const QUALIFIER_STYLE: CSSProperties = {
  marginLeft: tokens.spacing[1],
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: tokens.colors.text.tertiary,
  whiteSpace: 'nowrap',
  cursor: 'help',
}

/**
 * #1611: HTX's own drawdown, in ROI percentage points, when the ranking
 * publishes none because it is above 100%. Carried only for HTX
 * (lib/data/serving/board-extras.ts) and only without a published drawdown.
 */
const exchangeMddRoiPoints = (entry: Entry): number | null => {
  const value = entry.extras[EXCHANGE_MDD_ROI_POINTS_KEY]
  return !finite(entry.extras.mdd) && finite(value) && value > 100 ? value : null
}

const GAP_LABEL_STYLE: CSSProperties = {
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: tokens.colors.text.tertiary,
  cursor: 'help',
}

export default function PublishedPeriodMetrics({
  entries,
  idleWindows,
  platform,
  language,
  t,
}: {
  entries: readonly Entry[] | null | undefined
  /** Viewer language for the relative time of the earlier-values note. */
  language?: Locale
  /**
   * Windows ('7D' / '30D' / '90D') in which the trader did not trade. The
   * ranking still carries a tail rank and zero ROI/PnL for such a window; the
   * header hides them and says so, and this table does the same.
   */
  idleWindows?: readonly string[] | null
  /**
   * Public names of the trader's source. With them, a blank the field matrix
   * attributes to the exchange says "not provided" instead of a dash (#1138).
   */
  platform?: string | readonly (string | null | undefined)[] | null
  t: (key: string) => string
}) {
  const platformNames = typeof platform === 'string' ? [platform] : (platform ?? [])
  // A ranked period with no value: the exchange's doing only when the matrix
  // says so. The entry's own source name is tried too.
  const gapFor = (entry: Entry, field: SourceAvailabilityField) =>
    sourceFieldGapNote([...platformNames, entry.provenance?.source], field)

  const byPeriod = PERIODS.map((period) => {
    const entry = entries?.find((candidate) => candidate.timeframe === period.timeframe)
    const idle = Boolean(idleWindows?.includes(period.window))
    return {
      ...period,
      idle,
      entry: !idle && entry?.rankingVisibility === 'verified' ? entry : null,
    }
  })
  if (!byPeriod.some((period) => period.entry)) return null

  const title = t('publishedPeriodMetricsTitle')
  // The full dictionary loads after mount; never print a bare key meanwhile.
  if (title === 'publishedPeriodMetricsTitle') return null

  // The full dictionary loads after mount; without the copy the value waits.
  const exchangeMddCopy =
    t('exchangeMddRoiPointsShort') !== 'exchangeMddRoiPointsShort'
      ? {
          short: t('exchangeMddRoiPointsShort'),
          label: t('exchangeMddRoiPointsLabel'),
          note: t('exchangeMddRoiPointsNote'),
        }
      : null
  const showsExchangeMdd =
    exchangeMddCopy !== null &&
    byPeriod.some((period) => period.entry && exchangeMddRoiPoints(period.entry) !== null)

  const rows: Array<{
    key: string
    label: string
    cell: (entry: Entry) => {
      text: string
      color?: string
      basis?: WinRateBasis | null
      roiBasis?: RoiBasis | null
      gap?: SourceFieldGapNote | null
      /** The value is HTX's own drawdown above 100% (#1611). */
      exchangeMdd?: boolean
    }
  }> = [
    {
      key: 'rank',
      label: t('rank'),
      cell: (entry) => ({ text: finite(entry.rank) ? `#${entry.rank}` : NULL_DISPLAY }),
    },
    {
      key: 'roi',
      label: t('roi'),
      cell: (entry) => ({
        text: formatROI(entry.headlineRoi),
        color: toneColor(entry.headlineRoi),
        // #1033: an ROI Arena computed (gtrade) is labelled per value.
        roiBasis: publishedRoiBasis(entry.headlineRoi, entry.extras.roi_basis),
      }),
    },
    {
      key: 'pnl',
      label: t('pnl'),
      cell: (entry) => {
        // Shown only with its verified settlement currency (#802).
        const text = formatVerifiedPnl(entry.headlinePnl?.value, entry.headlinePnl?.currency)
        return {
          text,
          color: text === NULL_DISPLAY ? undefined : toneColor(entry.headlinePnl?.value),
        }
      },
    },
    {
      key: 'win',
      label: t('winRate'),
      cell: (entry) => ({
        text: finite(entry.headlineWinRate)
          ? formatPercentOneDecimal(entry.headlineWinRate)
          : NULL_DISPLAY,
        // OKX-style "profitable days" is not a per-trade rate; say so per value.
        basis: finite(entry.headlineWinRate)
          ? parseWinRateBasis(entry.extras.win_rate_basis)
          : null,
        gap: finite(entry.headlineWinRate) ? null : gapFor(entry, 'win_rate'),
      }),
    },
    {
      key: 'mdd',
      label: t('maxDrawdown'),
      cell: (entry) => {
        const exchangeMdd = exchangeMddCopy ? exchangeMddRoiPoints(entry) : null
        if (exchangeMdd !== null) {
          // formatDrawdown stops at 100%; the sign convention is the same.
          return { text: `-${formatPercentOneDecimal(exchangeMdd)}`, exchangeMdd: true }
        }
        return {
          text: finite(entry.extras.mdd) ? formatDrawdown(entry.extras.mdd) : NULL_DISPLAY,
          gap: finite(entry.extras.mdd) ? null : gapFor(entry, 'max_drawdown'),
        }
      },
    },
  ]

  const earlierTemplate = t('traderDataSourceEarlierValues')
  const earliest =
    (entries ?? [])
      .map((entry) => earlierValuesAsOf(entry.provenance?.asOf, entry.provenance?.oldestValueAsOf))
      .filter((iso): iso is string => iso !== null)
      .sort()[0] ?? null

  return (
    <section
      data-testid="published-period-metrics"
      aria-label={title}
      style={{
        padding: tokens.spacing[4],
        marginBottom: tokens.spacing[4],
        background: tokens.colors.bg.secondary,
        border: `1px solid ${tokens.colors.border.primary}`,
        borderRadius: tokens.radius.lg,
      }}
    >
      <h3
        style={{
          margin: `0 0 ${tokens.spacing[3]}`,
          fontSize: tokens.typography.fontSize.md,
          fontWeight: tokens.typography.fontWeight.semibold,
          color: tokens.colors.text.primary,
        }}
      >
        {title}
      </h3>
      <div role="table" aria-label={title}>
        <div role="row" style={GRID_STYLE}>
          <span role="columnheader" style={{ ...HEAD_STYLE, textAlign: 'left' }} />
          {byPeriod.map((period) => (
            <span key={period.timeframe} role="columnheader" style={HEAD_STYLE}>
              {t(period.labelKey)}
              {period.idle && (
                <span data-idle-period={period.timeframe} style={{ display: 'block' }}>
                  {t('publishedPeriodIdle')}
                </span>
              )}
            </span>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row.key} role="row" data-metric={row.key} style={GRID_STYLE}>
            <span
              role="rowheader"
              style={{ ...CELL_STYLE, textAlign: 'left', color: tokens.colors.text.secondary }}
            >
              {row.label}
            </span>
            {byPeriod.map((period) => {
              const value: ReturnType<typeof row.cell> = period.entry
                ? row.cell(period.entry)
                : { text: NULL_DISPLAY }
              return (
                <span
                  key={period.timeframe}
                  role="cell"
                  data-period={period.timeframe}
                  style={{
                    ...CELL_STYLE,
                    fontWeight: tokens.typography.fontWeight.semibold,
                    color: value.color ?? tokens.colors.text.primary,
                  }}
                >
                  {value.gap ? (
                    <span
                      data-field-gap={value.gap}
                      title={t(SOURCE_FIELD_GAP_NOTE_KEYS[value.gap].tip)}
                      style={GAP_LABEL_STYLE}
                    >
                      {t(SOURCE_FIELD_GAP_NOTE_KEYS[value.gap].short)}
                    </span>
                  ) : (
                    value.text
                  )}
                  {value.exchangeMdd && exchangeMddCopy && (
                    <span
                      data-exchange-mdd-basis="htx"
                      title={`${exchangeMddCopy.label}: ${exchangeMddCopy.note}`}
                      aria-label={exchangeMddCopy.label}
                      style={QUALIFIER_STYLE}
                    >
                      {exchangeMddCopy.short}
                    </span>
                  )}
                  <WinRateBasisQualifier basis={value.basis} t={t} short />
                  <RoiBasisQualifier basis={value.roiBasis} t={t} short />
                </span>
              )
            })}
          </div>
        ))}
      </div>
      <p
        style={{
          margin: `${tokens.spacing[3]} 0 0`,
          fontSize: tokens.typography.fontSize.xs,
          color: tokens.colors.text.tertiary,
          lineHeight: 1.5,
        }}
      >
        {t('publishedPeriodMetricsNote')}
        {showsExchangeMdd && exchangeMddCopy && (
          <span data-exchange-mdd-note> {exchangeMddCopy.note}</span>
        )}
        {earliest && earlierTemplate !== 'traderDataSourceEarlierValues' && (
          // #1460: some value in a period was captured before that period's time.
          <span data-earlier-values suppressHydrationWarning>
            {' '}
            {earlierTemplate.replace('{time}', formatTimeAgo(earliest, language))}
          </span>
        )}
      </p>
    </section>
  )
}
