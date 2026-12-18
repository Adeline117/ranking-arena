/**
 * The exchange's own style labels for this trader (#1621, owner option A on
 * #953), as small chips under the trader header.
 *
 * The labels are the exchange's text, carried as-is from the stored board row
 * (lib/data/serving/board-extras.ts, `exchange_style_labels`). They are not
 * Arena's assessment: never translated, never mapped to an Arena style, not an
 * input to the score. The chip group says so, and renders nothing without
 * labels.
 */
import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { EXCHANGE_STYLE_LABELS_KEY } from '@/lib/data/serving/board-extras'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

type Entry = TraderFirstScreen['entries'][number]

/**
 * The labels of the most recently captured period that carries any. Each
 * period is its own board row; the exchange usually sends the same labels on
 * all of them, and the latest capture is the one to show.
 */
export function exchangeStyleLabelsOf(entries: Entry[] | null | undefined): string[] {
  let best: { labels: string[]; asOf: string } | null = null
  for (const entry of entries ?? []) {
    const value = entry.extras?.[EXCHANGE_STYLE_LABELS_KEY]
    if (!Array.isArray(value)) continue
    const labels = value.filter((v): v is string => typeof v === 'string' && v.length > 0)
    if (labels.length === 0) continue
    const asOf = entry.provenance?.asOf ?? ''
    if (!best || asOf > best.asOf) best = { labels, asOf }
  }
  return best?.labels ?? []
}

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: tokens.spacing[2],
  marginTop: tokens.spacing[2],
}

const TITLE_STYLE: CSSProperties = {
  fontSize: tokens.typography.fontSize.xs,
  color: tokens.colors.text.tertiary,
  cursor: 'help',
  whiteSpace: 'nowrap',
}

const LIST_STYLE: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: tokens.spacing[1],
  margin: 0,
  padding: 0,
  listStyle: 'none',
}

const CHIP_STYLE: CSSProperties = {
  fontSize: tokens.typography.fontSize.xs,
  color: tokens.colors.text.secondary,
  background: tokens.colors.bg.tertiary,
  border: `1px solid ${tokens.colors.border.primary}`,
  borderRadius: tokens.radius.full,
  padding: `${tokens.spacing[0.5]} ${tokens.spacing[2]}`,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

export default function ExchangeStyleLabels({
  entries,
  t,
}: {
  entries: Entry[] | null | undefined
  t: (key: string) => string
}) {
  const labels = exchangeStyleLabelsOf(entries)
  if (labels.length === 0) return null
  const title = t('exchangeStyleLabelsTitle')
  // The full dictionary loads after mount; never print a bare key meanwhile.
  if (title === 'exchangeStyleLabelsTitle') return null
  const note = t('exchangeStyleLabelsNote')

  return (
    <div data-testid="exchange-style-labels" style={ROW_STYLE}>
      <span title={note} style={TITLE_STYLE}>
        {title}
      </span>
      <ul aria-label={`${title}: ${note}`} style={LIST_STYLE}>
        {labels.map((label) => (
          <li key={label} title={note} style={CHIP_STYLE}>
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}
