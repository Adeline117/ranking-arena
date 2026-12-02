/**
 * Display name of a trader's exchange for the profile header and metric cards
 * (#825). The profile's `source` is often the serving slug (`blofin_futures`,
 * `bybit_copytrade`, `gate_futures`, `binance_web3_bsc`), which EXCHANGE_CONFIG
 * only knows under its public name (`blofin`, `bybit`, `gateio`,
 * `binance_web3`). Rendering the slug put the internal name `blofin_futures`
 * on the page while the server summary of the same page said "BloFin".
 *
 * The slug is shortened one `_segment` at a time from the right until a
 * configured exchange (or a URL alias of one) matches. Returns null when none
 * does, so a caller can decide between a generic label and showing nothing.
 */
import { EXCHANGE_NAMES, resolveExchangeSlug } from '@/lib/constants/exchanges'

export function knownExchangeName(source: string | null | undefined): string | null {
  if (!source) return null
  const parts = source.trim().toLowerCase().split('_').filter(Boolean)
  for (let end = parts.length; end > 0; end--) {
    const candidate = parts.slice(0, end).join('_')
    const name = EXCHANGE_NAMES[candidate] ?? EXCHANGE_NAMES[resolveExchangeSlug(candidate)]
    if (name) return name
  }
  return null
}

/** Like knownExchangeName, falling back to a title-cased slug — never the raw slug. */
export function exchangeDisplayName(source: string | null | undefined): string | null {
  if (!source) return null
  return (
    knownExchangeName(source) ?? source.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  )
}
