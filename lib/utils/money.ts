/**
 * Currency-safe money rendering (spec §5.8): four quote units exist in
 * the wild (USDT, USDx on Bybit MT5/Gate CFD, USDC on gTrade/OKX web3,
 * literal USD on Bitfinex rankings).
 * Never sum or rank across mismatched units; always label the unit.
 * (Precision arithmetic helpers live in lib/utils/currency.ts.)
 */

import type { Money, ServingCurrency } from '@/lib/data/serving/types'
import { formatPnlMagnitude } from '@/lib/utils/format'

const PLAIN = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export interface FormatMoneyOptions {
  compact?: boolean
  signed?: boolean
  /** USDT can stay visually quiet; USDx/USDC are ALWAYS shown. */
  hideUsdtSuffix?: boolean
}

export function formatMoney(m: Money, opts: FormatMoneyOptions = {}): string {
  const { compact = true, signed = false, hideUsdtSuffix = false } = opts
  let num: string
  if (compact) {
    // #826: the same number rule as every ranking/trader PnL ("1.3K", "2.71M",
    // "350.94"), with the sign ahead of "$" ("-$1.3K", never "$-1.3K").
    const sign = m.value < 0 ? '-' : signed && m.value > 0 ? '+' : ''
    num = `${sign}$${formatPnlMagnitude(Math.abs(m.value))}`
  } else {
    const sign = signed && m.value > 0 ? '+' : ''
    num = `${sign}$${PLAIN.format(m.value)}`
  }
  if (m.currency === 'USDT' && hideUsdtSuffix) return num
  return `${num} ${m.currency}`
}

/**
 * Sum a list of Money values. Returns null on mixed currencies — render
 * "—" with the mixedCurrencyTooltip instead of silently lying.
 */
export function sumMoney(list: Money[]): Money | null {
  if (list.length === 0) return null
  const currency = list[0].currency
  let total = 0
  for (const m of list) {
    if (m.currency !== currency) return null
    total += m.value
  }
  return { value: total, currency }
}

/** Dev-mode guard for aggregation code paths. */
export function assertSameCurrency(list: Money[]): void {
  if (process.env.NODE_ENV !== 'production' && list.length > 1) {
    const first = list[0].currency
    const mixed = list.find((m) => m.currency !== first)
    if (mixed) {
      throw new Error(
        `[money] mixed-unit aggregation: ${first} + ${mixed.currency} — ` +
          `group by currency or render "—" (spec §5.8)`
      )
    }
  }
}

export function money(value: number, currency: ServingCurrency): Money {
  return { value, currency }
}
