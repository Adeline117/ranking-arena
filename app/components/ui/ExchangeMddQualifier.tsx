import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { formatPercentOneDecimal } from '@/lib/utils/format'
import {
  EXCHANGE_MDD_CAPPED_KEY,
  EXCHANGE_MDD_ROI_POINTS_KEY,
} from '@/lib/data/serving/board-extras'

/**
 * #1611 / #1624: an exchange's own drawdown, shown where the ranking publishes
 * no drawdown because it is 100% or more. Two bases, each carried only for its
 * source (lib/data/serving/board-extras.ts) and only for an entry without a
 * published drawdown (lib/data/serving/first-screen.ts):
 *  - `htx`: HTX's drawdown in ROI percentage points, above 100%;
 *  - `exchange_capped` (#1658): Phemex's drawdown at the 100.00% its page
 *    caps the display at.
 * The period table and the header metric card both render it through this
 * module so the value, marker and copy stay identical.
 */

export type ExchangeMddBasis = 'htx' | 'exchange_capped'

export interface ExchangeMdd {
  value: number
  basis: ExchangeMddBasis
}

const QUALIFIER_STYLE: CSSProperties = {
  marginLeft: tokens.spacing[1],
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: tokens.colors.text.tertiary,
  // #1628: an atomic box gives the line a break point before the marker.
  display: 'inline-block',
  // #1674: the marker itself may wrap ("As shown by exchange" is wider than a
  // phone column) but never past its cell.
  maxWidth: '100%',
  cursor: 'help',
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export interface ExchangeMddCopy {
  short: string
  label: string
  note: string
}

/** i18n key prefix per basis: HTX keeps its 「HTX 口径」 copy. */
const COPY_KEY_PREFIX: Record<ExchangeMddBasis, string> = {
  htx: 'exchangeMddRoiPoints',
  exchange_capped: 'exchangeMddCapped',
}

/**
 * The marker copy for a basis, or null while the full dictionary has not
 * loaded yet: without the copy the value waits rather than show a bare key.
 */
export function exchangeMddCopy(
  t: (key: string) => string,
  basis: ExchangeMddBasis = 'htx'
): ExchangeMddCopy | null {
  const prefix = COPY_KEY_PREFIX[basis]
  const short = t(`${prefix}Short`)
  if (short === `${prefix}Short`) return null
  return {
    short,
    label: t(`${prefix}Label`),
    note: t(`${prefix}Note`),
  }
}

/**
 * Whether a value fits its basis: HTX above 100 (below that the published
 * drawdown covers it), Phemex exactly the 100 the exchange shows.
 */
export function isShownExchangeMdd(mdd: ExchangeMdd | null | undefined): mdd is ExchangeMdd {
  if (!mdd || !finite(mdd.value)) return false
  return mdd.basis === 'htx' ? mdd.value > 100 : mdd.value === 100
}

/**
 * The exchange drawdown of a first-screen entry's extras, only when the entry
 * has no published drawdown and the value fits its basis.
 */
export function exchangeMddFromExtras(
  extras: Readonly<Record<string, unknown>> | null | undefined
): ExchangeMdd | null {
  if (!extras || finite(extras.mdd)) return null
  for (const [key, basis] of [
    [EXCHANGE_MDD_ROI_POINTS_KEY, 'htx'],
    [EXCHANGE_MDD_CAPPED_KEY, 'exchange_capped'],
  ] as const) {
    const value = extras[key]
    const mdd = finite(value) ? { value, basis } : null
    if (isShownExchangeMdd(mdd)) return mdd
  }
  return null
}

/** formatDrawdown's sign convention, without its 100% stop (HTX goes above). */
export function formatExchangeMdd(value: number): string {
  return `-${formatPercentOneDecimal(value)}`
}

/** The per-basis marker next to the value; tooltip and aria carry the basis. */
export default function ExchangeMddQualifier({
  copy,
  basis = 'htx',
}: {
  copy: ExchangeMddCopy
  basis?: ExchangeMddBasis
}) {
  return (
    <span
      data-exchange-mdd-basis={basis}
      title={`${copy.label}: ${copy.note}`}
      aria-label={copy.label}
      style={QUALIFIER_STYLE}
    >
      {copy.short}
    </span>
  )
}
