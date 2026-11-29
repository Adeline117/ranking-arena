'use client'

import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { rankedPortfolioCountOf } from '@/lib/data/serving/ranked-portfolio'

const NOTE_KEY = 'rankedPortfolioNote'

/**
 * "This trader has N portfolios; the best-ranked one is shown" (issue #584).
 *
 * Some boards (bitget_cfd) rank a trader once even when the trader runs several
 * copy-trading portfolios. `extras` is the first-screen entry of the period on
 * screen; the note renders only when that entry proves more than one portfolio.
 */
export default function RankedPortfolioNote({
  extras,
}: {
  extras: Record<string, unknown> | null | undefined
}) {
  const { t } = useLanguage()
  const count = rankedPortfolioCountOf(extras)
  if (count === null) return null

  const template = t(NOTE_KEY)
  // The full dictionary loads after mount; never print the bare key meanwhile.
  if (template === NOTE_KEY) return null

  return (
    <p
      data-testid="ranked-portfolio-note"
      style={{
        margin: `${tokens.spacing[2]} 0 0`,
        color: tokens.colors.text.tertiary,
        fontSize: tokens.typography.fontSize.xs,
        lineHeight: 1.5,
      }}
    >
      {template.replace('{count}', String(count))}
    </p>
  )
}
