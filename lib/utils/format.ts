/** Unified null/missing data display symbol. Use instead of 'N/A', '--', or '-'. */
export const NULL_DISPLAY = '—'

/**
 * A score shown as a whole number.
 *
 * A ranked trader's Arena Score can be a small positive number (the lowest
 * scored row is 0.02). Rounding that to "0" reads as "not scored", so anything
 * strictly between 0 and 0.5 is shown as "<1". Unknown stays unknown.
 */
export function formatScoreWhole(
  score: number | null | undefined,
  nullDisplay: string = NULL_DISPLAY
): string {
  if (score == null || !Number.isFinite(score)) return nullDisplay
  if (score > 0 && score < 0.5) return '<1'
  return String(Math.round(score))
}

export function formatNumber(
  num: number | string | null | undefined,
  decimals = 0,
  locale?: string
): string {
  if (num === null || num === undefined) return NULL_DISPLAY
  const n = typeof num === 'string' ? parseFloat(num) : num
  if (!Number.isFinite(n)) return NULL_DISPLAY

  return n.toLocaleString(locale || 'en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

/**
 * Format a value as a percentage.
 * Supports both positional args (legacy) and options object (preferred):
 *   formatPercent(0.12, 2, true)  → "+12.00%"  (legacy)
 *   formatPercent(0.12, { showSign: false })  → "12.00%"  (new)
 */
export function formatPercent(
  value: number | string | null | undefined,
  decimalsOrOptions?: number | { decimals?: number; multiply?: boolean; showSign?: boolean },
  multiply?: boolean
): string {
  if (value === null || value === undefined) return NULL_DISPLAY
  const n = typeof value === 'string' ? parseFloat(value) : value
  if (!Number.isFinite(n)) return NULL_DISPLAY

  let decimals = 2
  let mult = true
  let showSign = true

  if (typeof decimalsOrOptions === 'object' && decimalsOrOptions !== null) {
    decimals = decimalsOrOptions.decimals ?? 2
    mult = decimalsOrOptions.multiply ?? true
    showSign = decimalsOrOptions.showSign ?? true
  } else {
    if (typeof decimalsOrOptions === 'number') decimals = decimalsOrOptions
    if (typeof multiply === 'boolean') mult = multiply
  }

  const percent = mult ? n * 100 : n
  const sign = showSign && percent > 0 ? '+' : ''

  return `${sign}${percent.toFixed(decimals)}%`
}

export function formatCurrency(
  amount: number | string | null | undefined,
  currency = '$',
  decimals = 2,
  locale?: string
): string {
  if (amount === null || amount === undefined) return NULL_DISPLAY
  const n = typeof amount === 'string' ? parseFloat(amount) : amount
  if (!Number.isFinite(n)) return NULL_DISPLAY

  return `${currency}${formatNumber(n, decimals, locale)}`
}

/** Format large numbers compactly. Always uses K/M/B regardless of locale. */
export function formatCompact(
  num: number | string | null | undefined,
  decimals = 2,
  _locale?: string
): string {
  if (num === null || num === undefined) return NULL_DISPLAY
  const n = typeof num === 'string' ? parseFloat(num) : num
  if (!Number.isFinite(n)) return NULL_DISPLAY

  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''

  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(decimals)}B`
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(decimals)}M`
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(decimals)}K`

  return `${sign}${abs.toFixed(decimals)}`
}

/**
 * Get the locale string for formatting based on the app language.
 * Use with formatNumber/formatCurrency for locale-aware number formatting.
 */
export function getLocaleFromLanguage(language: string): string {
  const map: Record<string, string> = { zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR' }
  return map[language] || 'en-US'
}

/**
 * Pick the correct localized string from a bilingual data object.
 * Data objects typically have `zh` and `en` fields (e.g., `name` + `name_en`).
 * For ja/ko users, we fall back to English since data is only available in zh/en.
 */
export function localizedLabel(
  zh: string,
  en: string | null | undefined,
  language: string
): string {
  return language === 'zh' ? zh : en || zh
}

/**
 * Format a date string for display, respecting the user's language.
 */
export function formatDateLocalized(
  dateStr: string | Date | null | undefined,
  language: string,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!dateStr) return NULL_DISPLAY
  const date = typeof dateStr === 'string' ? new Date(dateStr) : dateStr
  if (isNaN(date.getTime())) return NULL_DISPLAY
  const locale = getLocaleFromLanguage(language)
  const defaultOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }
  return date.toLocaleDateString(locale, options || defaultOptions)
}

/**
 * #826 — the single site-wide ROI / PnL display rule. Every surface that shows
 * a trader's ROI or PnL (rankings, mobile rows, exchange pages, weekly board,
 * trader header, similar traders, search, compare, share text) goes through
 * these helpers so the same trader reads the same number everywhere.
 *
 * ROI (percentage points, not a ratio):
 *   0                → "0%"            (a measured zero, no sign)
 *   0 < |x| < 0.05   → "+0.02%"        (one significant digit, never "+0.0%")
 *   |x| < 1000       → "+93.6%"        (one decimal)
 *   1000 ≤ |x| < cap → "+1,178%"       (thousands-separated integer)
 *   |x| ≥ 10,000     → ">10K%"/"<-10K%" (ingest clamp: "10,000% or more")
 *
 * PnL (number part only — the caller keeps its own unit, "$" or a verified
 * settlement-currency suffix):
 *   |x| < 1000       → "+350.94"       (two decimals)
 *   |x| ≥ 1000       → "+1.3K", "+2.71M", "+1.05B" (K one decimal, M/B two)
 *
 * Rounding never crosses a step boundary silently: 999.95% shows "+1,000%",
 * $999.995 shows "+1.0K", 999,950 shows "+1.00M".
 */

/** ROI is clamped to ±10,000% at ingest/compute; at the clamp it is a floor, not a value. */
export const ROI_DISPLAY_CAP_PCT = 10_000

const ROI_INTEGER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

function roiMagnitude(abs: number): string {
  if (abs < 0.05) {
    return abs.toLocaleString('en-US', { maximumSignificantDigits: 1 })
  }
  const oneDecimal = Math.round(abs * 10) / 10
  if (oneDecimal < 1000) return oneDecimal.toFixed(1)
  // Below the cap an integer must not round up to the cap figure itself.
  return ROI_INTEGER_FORMAT.format(Math.min(Math.round(abs), ROI_DISPLAY_CAP_PCT - 1))
}

/** Format ROI value (already a percentage, not a ratio). See the #826 rule above. */
export function formatROI(roi: number | null | undefined): string {
  if (roi == null) return NULL_DISPLAY
  if (!Number.isFinite(roi)) return NULL_DISPLAY
  if (roi === 0) return '0%'
  const abs = Math.abs(roi)
  // A board full of capped whales reads as "off the charts" (differentiate by
  // PnL) instead of "suspiciously identical values".
  if (abs >= ROI_DISPLAY_CAP_PCT) return roi > 0 ? '>10K%' : '<-10K%'
  return `${roi > 0 ? '+' : '-'}${roiMagnitude(abs)}%`
}

const PNL_COMPACT_STEPS: ReadonlyArray<{ size: number; suffix: string; decimals: number }> = [
  { size: 1e3, suffix: 'K', decimals: 1 },
  { size: 1e6, suffix: 'M', decimals: 2 },
  { size: 1e9, suffix: 'B', decimals: 2 },
]

/** Unsigned magnitude of a PnL amount under the #826 rule ("350.94", "1.3K", "2.71M"). */
export function formatPnlMagnitude(abs: number): string {
  const plain = abs.toFixed(2)
  if (Number(plain) < 1000) return plain
  for (let i = 0; i < PNL_COMPACT_STEPS.length; i++) {
    const step = PNL_COMPACT_STEPS[i]
    const scaled = (abs / step.size).toFixed(step.decimals)
    // "1000.0K" belongs to the next step ("1.00M"); the last step has none.
    if (Number(scaled) < 1000 || i === PNL_COMPACT_STEPS.length - 1) {
      return `${scaled}${step.suffix}`
    }
  }
  return plain
}

/** Sign for a PnL amount: "+" for a gain, "-" for a loss, none for zero. */
function pnlSign(pnl: number): string {
  return pnl > 0 ? '+' : pnl < 0 ? '-' : ''
}

/**
 * A PnL amount with a unit suffix ("+82.2K USDT", "-950.00 USDC"); "—" without
 * a finite value. The caller decides which unit may be shown.
 */
export function formatPnlWithUnit(pnl: number | null | undefined, unit: string): string {
  if (pnl == null || !Number.isFinite(pnl)) return NULL_DISPLAY
  return `${pnlSign(pnl)}${formatPnlMagnitude(Math.abs(pnl))} ${unit}`
}

/** Format PnL value in USD ("+$1.3K", "-$350.94"). See the #826 rule above. */
export function formatPnL(pnl: number | null | undefined): string {
  if (pnl == null) return NULL_DISPLAY
  if (!Number.isFinite(pnl)) return NULL_DISPLAY
  return `${pnlSign(pnl)}$${formatPnlMagnitude(Math.abs(pnl))}`
}

/**
 * Format a USD token price, preserving significant digits for sub-cent coins.
 *
 * PEPE/SHIB-class prices (< $0.01) would render as "$0.0000" with a naive
 * toFixed(4). This keeps ~4 significant digits below $1 so the value is never
 * lost (e.g. 0.0000072 → "$0.000007200", 0.00012 → "$0.0001200").
 *
 * - >= 1000: grouped, 2 decimals
 * - >= 1:    2 decimals
 * - < 1:     first significant digit + 3 more (min 4 decimals)
 */
export function formatTokenPrice(value: number | string | null | undefined): string {
  const n = typeof value === 'string' ? parseFloat(value.replace(/[$,]/g, '')) : value
  if (n == null || !Number.isFinite(n)) return NULL_DISPLAY
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1000) return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`
  if (abs === 0) return '$0.00'
  // Below $1: keep ~4 significant digits. Find position of first significant
  // digit, then show 3 more places past it.
  const leadingZeros = Math.max(0, -Math.floor(Math.log10(abs)) - 1)
  const decimals = Math.max(4, leadingZeros + 4)
  return `${sign}$${abs.toFixed(decimals)}`
}

/**
 * Format a ratio value (Sharpe, Sortino, Calmar, etc.).
 */
export function formatRatio(value: number | null | undefined, decimals = 2): string {
  if (value == null) return NULL_DISPLAY
  if (!Number.isFinite(value)) return NULL_DISPLAY
  return value.toFixed(decimals)
}

/**
 * Canonical maximum-drawdown magnitude. Inputs are percentage points and may
 * be stored with either sign; values outside the physical 0–100% range are
 * unknown. Consumers comparing traders should compare this magnitude instead
 * of the raw signed upstream value.
 */
export function normalizeDrawdownMagnitude(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const magnitude = Math.abs(value)
  return magnitude <= 100 ? magnitude : null
}

/**
 * Canonical maximum-drawdown display. A measured zero stays distinct from
 * missing data, while tiny non-zero risk never rounds down to a misleading
 * 0.0%.
 */
export function formatDrawdown(value: number | null | undefined): string {
  const magnitude = normalizeDrawdownMagnitude(value)
  if (magnitude == null) return NULL_DISPLAY
  // #875: one sign convention — a displayable non-zero drawdown carries the
  // minus ("-0.1%", "-65.5%") and a measured zero is "0.0%".
  // The single unsigned exception is the tiny form "< 0.1%": it states a bound
  // on the magnitude ("the drawdown is smaller than 0.1%"), and a minus in
  // front of "<" ("-<0.1%") reads as a broken number rather than a sign.
  const text = percentMagnitude(magnitude)
  if (text === TINY_PERCENT_MAGNITUDE) return '< 0.1%'
  return `${magnitude === 0 ? '' : '-'}${text}%`
}

// ---------------------------------------------------------------------------
// #875 — the single rule for percentages that are NOT ROI (win rate, share of
// profitable traders, drawdown). ROI keeps its own rule above (formatROI).
//
//   - always one decimal; whole values keep ".0" ("64.0%", "100.0%"), so a
//     column never mixes "64%" with "58.3%"
//   - a measured zero is "0.0%"
//   - a non-zero value that would round to 0.0 is "<0.1%" (never a misleading
//     "0.0%"); drawdown writes the same bound as "< 0.1%", unsigned
//   - missing / non-finite is "—"
// ---------------------------------------------------------------------------

/** A non-zero magnitude that would round to 0.0. */
const TINY_PERCENT_MAGNITUDE = '<0.1'

/** Unsigned magnitude under the #875 rule: "0.0", "<0.1", "58.3", "100.0". */
function percentMagnitude(abs: number): string {
  const fixed = abs.toFixed(1)
  return abs !== 0 && Number(fixed) === 0 ? TINY_PERCENT_MAGNITUDE : fixed
}

/**
 * A non-ROI percentage already in percentage points (win rate 58.3, share of
 * profitable traders 2). No "+" for positive values: these are shares, not
 * changes. A negative input keeps its minus.
 */
export function formatPercentOneDecimal(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return NULL_DISPLAY
  const text = percentMagnitude(Math.abs(value))
  // The tiny form is a bound on the magnitude and is never signed.
  const sign = value < 0 && text !== TINY_PERCENT_MAGNITUDE ? '-' : ''
  return `${sign}${text}%`
}

export function truncate(text: string, maxLength: number, suffix = '...'): string {
  if (!text || text.length <= maxLength) return text || ''
  return text.slice(0, maxLength - suffix.length) + suffix
}

export function capitalize(text: string): string {
  if (!text) return ''
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
}
