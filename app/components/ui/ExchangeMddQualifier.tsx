import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { formatPercentOneDecimal } from '@/lib/utils/format'
import { EXCHANGE_MDD_ROI_POINTS_KEY } from '@/lib/data/serving/board-extras'

/**
 * #1611 / #1624: HTX's own drawdown, in ROI percentage points, shown where the
 * ranking publishes no drawdown because it is above 100%. The value is carried
 * only for HTX (lib/data/serving/board-extras.ts) and only for an entry without
 * a published drawdown (lib/data/serving/first-screen.ts). The period table
 * and the header metric card both render it through this module so the value,
 * marker and copy stay identical.
 */

const QUALIFIER_STYLE: CSSProperties = {
  marginLeft: tokens.spacing[1],
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: tokens.colors.text.tertiary,
  whiteSpace: 'nowrap',
  // #1628: an atomic box gives the line a break point before the marker.
  display: 'inline-block',
  cursor: 'help',
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export interface ExchangeMddCopy {
  short: string
  label: string
  note: string
}

/**
 * The marker copy, or null while the full dictionary has not loaded yet:
 * without the copy the value waits rather than show a bare key.
 */
export function exchangeMddCopy(t: (key: string) => string): ExchangeMddCopy | null {
  const short = t('exchangeMddRoiPointsShort')
  if (short === 'exchangeMddRoiPointsShort') return null
  return {
    short,
    label: t('exchangeMddRoiPointsLabel'),
    note: t('exchangeMddRoiPointsNote'),
  }
}

/**
 * The exchange drawdown of a first-screen entry's extras, only when the entry
 * has no published drawdown and the value is above 100 (below that the
 * published drawdown covers it).
 */
export function exchangeMddRoiPointsFromExtras(
  extras: Readonly<Record<string, unknown>> | null | undefined
): number | null {
  if (!extras) return null
  const value = extras[EXCHANGE_MDD_ROI_POINTS_KEY]
  return !finite(extras.mdd) && finite(value) && value > 100 ? value : null
}

/** formatDrawdown stops at 100%; the sign convention is the same. */
export function formatExchangeMdd(value: number): string {
  return `-${formatPercentOneDecimal(value)}`
}

/** The 「HTX 口径」 marker next to the value; tooltip and aria carry the basis. */
export default function ExchangeMddQualifier({ copy }: { copy: ExchangeMddCopy }) {
  return (
    <span
      data-exchange-mdd-basis="htx"
      title={`${copy.label}: ${copy.note}`}
      aria-label={copy.label}
      style={QUALIFIER_STYLE}
    >
      {copy.short}
    </span>
  )
}
