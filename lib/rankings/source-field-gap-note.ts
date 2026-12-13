import {
  isFieldNotProvidedBySource,
  type SourceAvailabilityField,
} from '@/lib/rankings/source-field-availability'

/**
 * Entries of SOURCE_FIELDS_NOT_PROVIDED whose evidence is "the exchange shows
 * one lifetime value, not one per 7/30/90-day window" (see the comments there
 * and docs/SOURCE_FIELD_MATRIX.md). A visitor can see that single value on
 * the exchange, so the blank says "not per period" rather than "not provided".
 */
const LIFETIME_ONLY: Readonly<Record<string, readonly SourceAvailabilityField[]>> = Object.freeze({
  binance_futures: ['sharpe_ratio'],
  binance_spot: ['win_rate', 'sharpe_ratio'],
  bybit: ['trades_count'],
  toobit_futures: ['trades_count'],
})

export type SourceFieldGapNote = 'not_provided' | 'not_per_window'

/**
 * Why a blank cell is blank, when the field matrix establishes it (#954).
 * Null for a gap Arena has yet to capture, an unassessed platform or an
 * unknown field: those blanks stay unexplained rather than blame the exchange.
 */
export function sourceFieldGapNote(
  platform: string | readonly (string | null | undefined)[] | null | undefined,
  field: SourceAvailabilityField
): SourceFieldGapNote | null {
  // A profile may know its source under a serving slug and a public alias;
  // the matrix is keyed by the public name, so every given name is tried.
  const names = typeof platform === 'string' ? [platform] : (platform ?? [])
  for (const name of names) {
    if (!name || !isFieldNotProvidedBySource(name, field)) continue
    return LIFETIME_ONLY[name]?.includes(field) ? 'not_per_window' : 'not_provided'
  }
  return null
}

export const SOURCE_FIELD_GAP_NOTE_KEYS: Readonly<
  Record<SourceFieldGapNote, { label: string; short: string; tip: string }>
> = Object.freeze({
  not_provided: {
    label: 'fieldNotProvidedBySource',
    short: 'fieldNotProvidedShort',
    tip: 'fieldNotProvidedBySourceTip',
  },
  not_per_window: {
    label: 'fieldNotPerWindowBySource',
    short: 'fieldNotPerWindowShort',
    tip: 'fieldNotPerWindowBySourceTip',
  },
})
