/**
 * Verified settlement currency of a public ranking PnL (#802).
 *
 * `public_ranked_leaderboard.pnl_currency` is written by the scoring worker
 * only when the source, its reviewed metric contract and its registry row agree
 * on the unit (lib/rankings/publication/pnl-settlement-currency.ts). A PnL
 * without it is shown as unknown ("—" + pnlCurrencyUnverified), never with a
 * guessed "$".
 */

import { NULL_DISPLAY, formatPnlWithUnit } from './format'

export const PNL_SETTLEMENT_CURRENCIES = ['USDT', 'USDC', 'USDx', 'USD'] as const
export type PnlSettlementCurrency = (typeof PNL_SETTLEMENT_CURRENCIES)[number]

export function isPnlSettlementCurrency(value: unknown): value is PnlSettlementCurrency {
  return (
    typeof value === 'string' && (PNL_SETTLEMENT_CURRENCIES as readonly string[]).includes(value)
  )
}

/** Unknown, absent or malformed values fail closed to "not verified". */
export function parsePnlCurrency(value: unknown): PnlSettlementCurrency | null {
  return isPnlSettlementCurrency(value) ? value : null
}

/**
 * The currency that may label `pnl`: only next to a finite PnL. Readers use it
 * on every public row so a currency never travels without its value.
 */
export function publishedPnlCurrency(
  pnl: unknown,
  currency: unknown
): PnlSettlementCurrency | null {
  return typeof pnl === 'number' && Number.isFinite(pnl) ? parsePnlCurrency(currency) : null
}

/**
 * "+82.2K USDT", "-1.25M USD", "+950.00 USDC"; "—" without a finite value or a
 * verified currency. Same number rule as formatPnL (#826), with the unit as a
 * suffix instead of "$".
 */
export function formatVerifiedPnl(pnl: number | null | undefined, currency: unknown): string {
  const unit = parsePnlCurrency(currency)
  if (unit === null) return NULL_DISPLAY
  return formatPnlWithUnit(pnl, unit)
}
