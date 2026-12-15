/**
 * How old data may be: the one table every reader takes its numbers from
 * (ledger R-09, #1239). Dependency-free on purpose: the website, the scoring
 * worker and the health check all import it.
 *
 * Two layers, deliberately different:
 *
 *  1. PUBLIC SERVING WINDOW (48 h, every source). A source whose data is older
 *     than this stops being served: the homepage, the ranking APIs and the
 *     cohort filter all cut at the same age. There is no per-source or
 *     CEX/DEX difference.
 *
 *  2. OPERATIONAL ALERT THRESHOLDS (/status and /api/health). Stricter than the
 *     serving window so an operator hears about a slow source long before the
 *     public loses it: "stale" at 8 h, "critical" at 24 h, with overrides for
 *     sources whose own publication cadence is slower. A source can therefore
 *     be "critical" on /status while still being served; that is the alert
 *     doing its job, not a contradiction.
 */

const HOUR_MS = 60 * 60 * 1000

/** Layer 1: data older than this is not served publicly (all sources). */
export const PUBLIC_SERVING_MAX_AGE_MS = 48 * HOUR_MS

/** A source watermark may be at most this far ahead of the reader's clock. */
export const SOURCE_WATERMARK_FUTURE_TOLERANCE_MS = 5 * 60 * 1000

/** Layer 2: default operational thresholds. */
export const OPERATIONAL_STALE_MS = 8 * HOUR_MS
export const OPERATIONAL_CRITICAL_MS = 24 * HOUR_MS

/**
 * Layer 2 overrides, by public source name. Only for a source whose normal
 * refresh cadence is slower than the default would tolerate.
 */
export const OPERATIONAL_THRESHOLD_OVERRIDES: Readonly<
  Record<string, { readonly stale: number; readonly critical: number }>
> = Object.freeze({
  blofin: { stale: 48 * HOUR_MS, critical: 72 * HOUR_MS },
  gmx: { stale: 48 * HOUR_MS, critical: 72 * HOUR_MS },
  gains: { stale: 48 * HOUR_MS, critical: 72 * HOUR_MS },
  // bybit_mt5 has ~32.7k traders per window; one full 7D→30D→90D sweep takes
  // about 10 h, so each window is republished roughly every 10 h (11-25..11-28
  // production log). A 12 h stale threshold matches that cadence; a missed
  // cycle still turns critical at the default 24 h.
  bybit_mt5: { stale: 12 * HOUR_MS, critical: OPERATIONAL_CRITICAL_MS },
})

/** The operational thresholds in force for one public source. */
export function operationalThresholdsFor(source: string): { stale: number; critical: number } {
  return (
    OPERATIONAL_THRESHOLD_OVERRIDES[source] ?? {
      stale: OPERATIONAL_STALE_MS,
      critical: OPERATIONAL_CRITICAL_MS,
    }
  )
}
