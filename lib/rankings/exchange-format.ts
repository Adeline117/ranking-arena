const DISPLAY_LOCALE = 'en-US'

export function formatExchangePercent(value: number | null, signed = false): string {
  if (value === null || !Number.isFinite(value)) return '—'
  const sign = signed && value > 0 ? '+' : ''
  // #822: a non-zero value below 0.05% must not round to a signed "+0%"/"-0%"
  // next to a ▲/▼ — keep its first significant digit instead (0.02 → "0.02%").
  const options: Intl.NumberFormatOptions =
    value !== 0 && Math.abs(value) < 0.05
      ? { maximumSignificantDigits: 1 }
      : { maximumFractionDigits: 1 }
  return `${sign}${value.toLocaleString(DISPLAY_LOCALE, options)}%`
}

export function formatExchangeMoney(value: number, currency: string): string {
  const sign = value > 0 ? '+' : ''
  const compact = new Intl.NumberFormat(DISPLAY_LOCALE, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
  return `${sign}${compact} ${currency}`
}

export function formatExchangeTraderCount(value: number): string {
  return value.toLocaleString(DISPLAY_LOCALE)
}
