import { formatPercentOneDecimal, getLocaleFromLanguage } from '@/lib/utils/format'
import { isContradictoryRoiPnl, isContradictoryWinRate } from '@/lib/utils/metric-plausibility'
import { traderProfilePath } from '@/lib/seo/trader-url'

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
  return traderProfilePath(exchangeTraderId, source)
}

/**
 * #873: a 0% win rate on a week that made money is the exchange passing a
 * placeholder 0 through, not a measurement (the #774 rule the homepage already
 * applies). It is shown as "—" with the reason and sorts as missing. A 0% win
 * rate on a losing or flat week, or with no known PnL, is left alone.
 */
export function isWeeklyWinRateContradictory(row: {
  winRate: number | null
  pnl: { value: number } | null
}): boolean {
  return isContradictoryWinRate(row.winRate, row.pnl?.value)
}

/** #875: the site-wide non-ROI percentage rule ("64.0%" next to "58.3%"). */
export function formatWeeklyWinRate(value: number | null): string {
  return formatPercentOneDecimal(value)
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

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * #873: an official exchange contest is shown only while its week is still
 * running. The reference panel kept "2026 W27" on the page for weeks after the
 * source stopped refreshing it, next to this week's pooled ranking.
 *
 * `endDate` is the contest's last calendar day (YYYY-MM-DD, exchange-local).
 * The week counts as current until the end of that day in UTC plus one day of
 * grace for the exchange's own timezone. A date that cannot be read cannot be
 * shown to be current, so it is treated as expired.
 */
export function isOfficialWeekCurrent(week: { endDate: string }, nowMs: number): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(week.endDate)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const endDayStart = Date.UTC(year, month - 1, day)
  const roundTrip = new Date(endDayStart)
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day
  ) {
    return false
  }
  return Number.isFinite(nowMs) && nowMs <= endDayStart + 2 * DAY_MS
}

function formatUtcMinute(ms: number): string {
  // 2026-12-02T08:57:13.000Z → "2026-12-02 08:57"
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * #873: the weekly board pools each source's own latest weekly snapshot, so
 * its numbers are as of those capture times — not "now", and not the time of
 * the homepage 7D publication. The page states that span in absolute UTC
 * (identical on server and browser). Unreadable timestamps are ignored; with
 * none readable there is nothing to state.
 */
export function formatWeeklySnapshotSpan(
  asOfs: readonly (string | null | undefined)[]
): { oldest: string; newest: string; single: boolean } | null {
  const times = asOfs
    .map((value) => (typeof value === 'string' ? Date.parse(value) : Number.NaN))
    .filter((ms) => Number.isFinite(ms))
  if (times.length === 0) return null
  const oldest = formatUtcMinute(Math.min(...times))
  const newest = formatUtcMinute(Math.max(...times))
  return { oldest, newest, single: oldest === newest }
}
