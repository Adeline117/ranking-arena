const DISPLAY_LOCALE = 'en-US'

/**
 * An unsigned share (e.g. % of profitable traders). Exchange ROI and copier
 * PnL use the site-wide formatROI / formatPnlWithUnit (#826).
 */
export function formatExchangePercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  // #822: a non-zero value below 0.05% keeps its first significant digit.
  const options: Intl.NumberFormatOptions =
    value !== 0 && Math.abs(value) < 0.05
      ? { maximumSignificantDigits: 1 }
      : { maximumFractionDigits: 1 }
  return `${value.toLocaleString(DISPLAY_LOCALE, options)}%`
}

export function formatExchangeTraderCount(value: number): string {
  return value.toLocaleString(DISPLAY_LOCALE)
}
