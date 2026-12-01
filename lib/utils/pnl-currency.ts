/**
 * Verified settlement currency of a public ranking PnL (#802).
 *
 * `public_ranked_leaderboard.pnl_currency` is written by the scoring worker
 * only when the source, its reviewed metric contract and its registry row agree
 * on the unit (lib/rankings/publication/pnl-settlement-currency.ts). A PnL
 * without it is shown as unknown ("—" + pnlCurrencyUnverified), never with a
 * guessed "$".
 */

import { NULL_DISPLAY } from './format'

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
 * verified currency. Same magnitude steps as formatPnL, with the unit as a
 * suffix instead of "$".
 */
export function formatVerifiedPnl(pnl: number | null | undefined, currency: unknown): string {
  const unit = parsePnlCurrency(currency)
  if (pnl == null || !Number.isFinite(pnl) || unit === null) return NULL_DISPLAY
  const sign = pnl >= 0 ? '+' : '-'
  const abs = Math.abs(pnl)
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M ${unit}`
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K ${unit}`
  return `${sign}${abs.toFixed(2)} ${unit}`
}
