import { getLocaleFromLanguage } from '@/lib/utils/format'
import { isContradictoryRoiPnl } from '@/lib/utils/metric-plausibility'

const WEEK_WINDOW_DAYS = 7

/**
 * #785: the publication clamps window ROI at 10,000%. A value at the clamp is
 * "10,000% or more", not a measurement, and is shown as such.
 */
export const WEEKLY_ROI_CAP_PCT = 10_000
/** #785: a podium (top-3) trader needs at least this much PnL in the week. */
export const WEEKLY_PODIUM_MIN_PNL = 1_000

export function isWeeklyRoiCapped(roi: number): boolean {
  return Number.isFinite(roi) && roi >= WEEKLY_ROI_CAP_PCT
}

/**
 * #785 podium eligibility: ROI below the clamp and a known PnL of at least
 * $1,000 (USD-pegged settlement currencies). A row without a known PnL cannot
 * show it earned that much and is not eligible. Ineligible rows stay on the
 * board, ranked after the podium.
 */
export function isWeeklyPodiumEligible(row: {
  roi: number
  pnl: { value: number } | null
}): boolean {
  return (
    !isWeeklyRoiCapped(row.roi) &&
    row.pnl !== null &&
    Number.isFinite(row.pnl.value) &&
    row.pnl.value >= WEEKLY_PODIUM_MIN_PNL &&
    !isWeeklyRoiContradictory(row)
  )
}

/**
 * #821: a week whose ROI and PnL have opposite signs (e.g. ROI ≥10,000% with a
 * loss). The ROI is shown as "—" with the reason, ranks as missing (after every
 * credible row) and never takes a podium place — the #774 contradiction rule.
 */
export function isWeeklyRoiContradictory(row: {
  roi: number
  pnl: { value: number } | null
}): boolean {
  return isContradictoryRoiPnl(row.roi, row.pnl?.value)
}

/** Weekly rows pool many exchanges, so the trader id is never a complete route identity. */
export function weeklyTraderHref(exchangeTraderId: string, source: string): string {
  return `/trader/${encodeURIComponent(exchangeTraderId)}?platform=${encodeURIComponent(source)}`
}

export function formatWeeklyRoi(value: number): string {
  const sign = value > 0 ? '+' : ''
  if (Math.abs(value) >= 10_000) {
    const compact = new Intl.NumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value)
    return `${sign}${compact}%`
  }
  return `${sign}${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
}

export function formatWeeklyMoney(value: number, currency: string): string {
  const sign = value > 0 ? '+' : ''
  const compact = new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
  return `${sign}${compact} ${currency}`
}

export function formatWeeklyWinRate(value: number | null): string {
  if (value === null) return '—'
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
}

/**
 * Format the seven-day window in UTC so server and browser render the same
 * calendar dates even when the snapshot is near midnight.
 */
export function formatWeeklyRange(asOf: string | null, language: string): string | null {
  if (!asOf) return null
  const end = new Date(asOf)
  if (Number.isNaN(end.getTime())) return null

  const start = new Date(end.getTime() - (WEEK_WINDOW_DAYS - 1) * 24 * 60 * 60 * 1000)
  const formatter = new Intl.DateTimeFormat(getLocaleFromLanguage(language), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  return `${formatter.format(start)} – ${formatter.format(end)}`
}
