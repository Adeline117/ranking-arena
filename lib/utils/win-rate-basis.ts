/**
 * Win-rate basis (#630).
 *
 * Most sources report win rate per trade. OKX reports `winRatio` =
 * profitDays / (profitDays + lossDays): the share of profitable DAYS. The
 * native value is kept as win_rate, and the ingest parser records the basis
 * in `trader_stats.extras.win_rate_basis`. An absent basis means per trade.
 *
 * Only a value read from data selects the qualifier; the source slug is never
 * used to guess it.
 */

export type WinRateBasis = 'profitable_days'

/** Unknown, absent or malformed values fail closed to the per-trade default. */
export function parseWinRateBasis(value: unknown): WinRateBasis | null {
  return value === 'profitable_days' ? value : null
}

export const WIN_RATE_BASIS_COPY: Record<
  WinRateBasis,
  { label: string; shortLabel: string; tooltip: string }
> = {
  profitable_days: {
    label: 'winRateBasisProfitableDays',
    shortLabel: 'winRateBasisProfitableDaysShort',
    tooltip: 'winRateBasisProfitableDaysTooltip',
  },
}
