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
import { NULL_DISPLAY, formatDrawdown, formatROI } from '@/lib/utils/format'
import { formatVerifiedPnl } from '@/lib/utils/pnl-currency'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

type Entry = TraderFirstScreen['entries'][number]

const PERIODS = [
  { timeframe: 7, labelKey: 'days7' },
  { timeframe: 30, labelKey: 'days30' },
  { timeframe: 90, labelKey: 'days90' },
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

export default function PublishedPeriodMetrics({
  entries,
  t,
}: {
  entries: readonly Entry[] | null | undefined
  t: (key: string) => string
}) {
  const byPeriod = PERIODS.map((period) => {
    const entry = entries?.find((candidate) => candidate.timeframe === period.timeframe)
    return { ...period, entry: entry?.rankingVisibility === 'verified' ? entry : null }
  })
  if (!byPeriod.some((period) => period.entry)) return null

  const title = t('publishedPeriodMetricsTitle')
  // The full dictionary loads after mount; never print a bare key meanwhile.
  if (title === 'publishedPeriodMetricsTitle') return null

  const rows: Array<{
    key: string
    label: string
    cell: (entry: Entry) => { text: string; color?: string }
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
        text: finite(entry.headlineWinRate) ? `${entry.headlineWinRate.toFixed(1)}%` : NULL_DISPLAY,
      }),
    },
    {
      key: 'mdd',
      label: t('maxDrawdown'),
      cell: (entry) => ({
        text: finite(entry.extras.mdd) ? formatDrawdown(entry.extras.mdd) : NULL_DISPLAY,
      }),
    },
  ]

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
              const value = period.entry ? row.cell(period.entry) : { text: NULL_DISPLAY }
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
                  {value.text}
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
      </p>
    </section>
  )
}
