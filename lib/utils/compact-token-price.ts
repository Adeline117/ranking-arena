import { NULL_DISPLAY, formatTokenPrice } from './format'

/** Longest price string the phone market table's price column can show (#875). */
export const COMPACT_TOKEN_PRICE_MAX_CHARS = 12

/**
 * A USD token price that never exceeds `maxChars` characters, for a fixed-width
 * column on a phone (#875).
 *
 * It is `formatTokenPrice` whenever that fits. A longer string is shortened by
 * giving up precision, never by cutting characters off the end:
 *   - below $1: fewer significant digits ("$0.0000007200" → "$0.000000720")
 *   - $1,000 and above: no cents ("$1,234,567.89" → "$1,234,568")
 *   - beyond that: scientific ("$7.20e-12") or a B/T suffix ("$12.35B")
 */
export function formatCompactTokenPrice(
  value: number | null | undefined,
  maxChars: number = COMPACT_TOKEN_PRICE_MAX_CHARS
): string {
  if (value == null || !Number.isFinite(value)) return NULL_DISPLAY
  const full = formatTokenPrice(value)
  if (full.length <= maxChars) return full

  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  const candidates: string[] = []
  if (abs > 0 && abs < 1) {
    const leadingZeros = Math.max(0, -Math.floor(Math.log10(abs)) - 1)
    for (const significant of [3, 2, 1]) {
      candidates.push(`${sign}$${abs.toFixed(leadingZeros + significant)}`)
    }
    candidates.push(`${sign}$${abs.toExponential(2)}`)
  } else {
    candidates.push(`${sign}$${Math.round(abs).toLocaleString('en-US')}`)
    const [size, suffix] = abs >= 1e12 ? ([1e12, 'T'] as const) : ([1e9, 'B'] as const)
    candidates.push(`${sign}$${(abs / size).toFixed(2)}${suffix}`)
    candidates.push(`${sign}$${abs.toExponential(2)}`)
  }
  return candidates.find((text) => text.length <= maxChars) ?? candidates[candidates.length - 1]
}
