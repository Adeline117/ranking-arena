import { formatPercentOneDecimal } from '@/lib/utils/format'

const DISPLAY_LOCALE = 'en-US'

/**
 * An unsigned share (e.g. % of profitable traders). Exchange ROI and copier
 * PnL use the site-wide formatROI / formatPnlWithUnit (#826).
 */
export function formatExchangePercent(value: number | null): string {
  // #875: the site-wide non-ROI percentage rule — one decimal, whole values
  // keep ".0" ("2.0%" next to "2.1%"), a non-zero share below 0.05% is "<0.1%"
  // (#822: never shown as zero).
  return formatPercentOneDecimal(value)
}

export function formatExchangeTraderCount(value: number): string {
  return value.toLocaleString(DISPLAY_LOCALE)
}
