/**
 * The trader's trading style in Arena's unified categories (#1621, owner
 * option B on #953), as small chips under the trader header.
 *
 * The exchange's own labels ride on the stored board row
 * (lib/data/serving/board-extras.ts, `exchange_style_labels`); they are
 * categorized here with lib/rankings/trading-style-categories.ts. Each chip's
 * tooltip names the exchange labels it came from and says the categories do
 * not affect the score. Nothing renders without a category.
 */
import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { EXCHANGE_STYLE_LABELS_KEY } from '@/lib/data/serving/board-extras'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import {
  categorize,
  type StyleCategory,
  type TradingStyleCategory,
} from '@/lib/rankings/trading-style-categories'

type Entry = TraderFirstScreen['entries'][number]

const CATEGORY_KEYS: Record<StyleCategory, string> = {
  intraday: 'styleCategoryIntraday',
  short_term: 'styleCategoryShortTerm',
  swing: 'styleCategorySwing',
  high_frequency: 'styleCategoryHighFrequency',
  high_leverage: 'styleCategoryHighLeverage',
  low_leverage: 'styleCategoryLowLeverage',
  conservative: 'styleCategoryConservative',
  aggressive: 'styleCategoryAggressive',
}

/**
 * The categories of the most recently captured period that carries labels.
 * Each period is its own board row; the exchange usually sends the same labels
 * on all of them, and the latest capture is the one to show.
 */
export function tradingStyleCategoriesOf(
  entries: Entry[] | null | undefined
): TradingStyleCategory[] {
  let best: { source: string; labels: string[]; asOf: string } | null = null
  for (const entry of entries ?? []) {
    const value = entry.extras?.[EXCHANGE_STYLE_LABELS_KEY]
    if (!Array.isArray(value)) continue
    const labels = value.filter((v): v is string => typeof v === 'string' && v.length > 0)
    if (labels.length === 0) continue
    const asOf = entry.provenance?.asOf ?? ''
    if (!best || asOf > best.asOf) best = { source: entry.provenance?.source ?? '', labels, asOf }
  }
  return best ? categorize(best.source, best.labels) : []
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
  cursor: 'help',
  whiteSpace: 'nowrap',
}

export default function TradingStyleCategories({
  entries,
  t,
}: {
  entries: Entry[] | null | undefined
  t: (key: string) => string
}) {
  const categories = tradingStyleCategoriesOf(entries)
  if (categories.length === 0) return null
  const title = t('styleCategoryTitle')
  // The full dictionary loads after mount; never print a bare key meanwhile.
  if (title === 'styleCategoryTitle') return null
  const basis = t('styleCategoryBasis')
  const scoreNote = t('styleCategoryScoreNote')

  return (
    <div data-testid="trading-style-categories" style={ROW_STYLE}>
      <span style={TITLE_STYLE}>{title}</span>
      <ul aria-label={title} style={LIST_STYLE}>
        {categories.map(({ category, sourceLabels }) => {
          const note = `${basis.replace('{labels}', sourceLabels.join(' / '))}\n${scoreNote}`
          return (
            <li
              key={category}
              title={note}
              aria-label={`${t(CATEGORY_KEYS[category])}. ${note}`}
              style={CHIP_STYLE}
            >
              {t(CATEGORY_KEYS[category])}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
