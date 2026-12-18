/**
 * Alert-only check of a leaderboard capture's row count against the manually
 * registered expected range (lib/ingest/staging/expected-count-ranges.ts,
 * issue #1632).
 *
 * It runs after the publication result is known and can never change it: the
 * rolling-median count gate stays the only publication authority. An
 * out-of-range count produces one structured log line and one entry in the
 * daily ingest digest, through the same `alert` helper the count gate uses
 * for a held level shift (freshness-sentinel `…:count-shift:…`). It is an
 * observation: it never pages in real time. A source×window is queued at most
 * once per 24 hours; the log line is written every time.
 *
 * Best-effort: a Redis or delivery failure is logged and swallowed, and the
 * default dependencies are resolved lazily so the Tier-A processor gains no
 * import-time side effects.
 */

import type IORedis from 'ioredis'
import type { IngestAlert } from '@/lib/ingest/alerting'
import { evaluateExpectedCountRange } from '@/lib/ingest/staging/expected-count-ranges'

export const EXPECTED_RANGE_ALERT_DEDUPE_SECONDS = 24 * 3600

export function expectedRangeAlertDedupeKey(sourceSlug: string, timeframe: number): string {
  return `arena:ingest:expected-range-alerted:${sourceSlug}:${timeframe}`
}

export interface ExpectedCountRangeCapture {
  sourceSlug: string
  phase: number
  timeframe: number
  actualCount: number
}

type DedupeRedis = Pick<IORedis, 'set'>

export interface ExpectedCountRangeAlertDeps {
  redis: () => DedupeRedis | Promise<DedupeRedis>
  sendAlert: (redis: DedupeRedis, alert: Omit<IngestAlert, 'at'>) => Promise<void>
  log: (line: string) => void
}

const defaultDeps: ExpectedCountRangeAlertDeps = {
  redis: async () => (await import('../connection')).getConnection(),
  sendAlert: async (redis, alert) => {
    const { alert: send } = await import('@/lib/ingest/alerting')
    await send(redis as IORedis, alert)
  },
  log: (line) => console.warn(line),
}

export type ExpectedCountRangeOutcome =
  | 'no_range'
  | 'in_range'
  | 'alerted'
  | 'deduplicated'
  | 'alert_failed'

/** Never throws. The returned outcome exists for tests and logs only. */
export async function checkExpectedCountRange(
  capture: ExpectedCountRangeCapture,
  deps: ExpectedCountRangeAlertDeps = defaultDeps
): Promise<ExpectedCountRangeOutcome> {
  const { sourceSlug, timeframe, actualCount } = capture
  try {
    const verdict = evaluateExpectedCountRange(sourceSlug, timeframe, actualCount)
    if (!verdict) return 'no_range'
    if (verdict.inRange) return 'in_range'

    deps.log(
      `[expected-count-range] ${JSON.stringify({
        event: 'expected_count_out_of_range',
        source: sourceSlug,
        timeframe,
        actual: actualCount,
        expected_min: verdict.min,
        expected_max: verdict.max,
      })}`
    )

    const redis = await deps.redis()
    // SET NX EX = the first out-of-range capture in the window alerts, on
    // whichever node sees it; the rest only log. The claim is kept even when
    // the digest write fails: this is an observation, not a page to retry.
    const key = expectedRangeAlertDedupeKey(sourceSlug, timeframe)
    const claimed = await redis.set(key, '1', 'EX', EXPECTED_RANGE_ALERT_DEDUPE_SECONDS, 'NX')
    if (claimed !== 'OK') return 'deduplicated'
    await deps.sendAlert(redis, {
      sourceSlug: `${sourceSlug}:expected-range:${timeframe}`,
      phase: capture.phase,
      // 'maint' without `page` is the alerting module's digest-only route: it
      // never pages in real time, whatever the source's phase.
      tier: 'maint',
      message:
        `${timeframe}d board captured ${actualCount} rows, outside the registered expected ` +
        `range ${verdict.min}–${verdict.max}. Observation only: publication is unchanged. ` +
        `If the board really changed size, update lib/ingest/staging/expected-count-ranges.ts`,
    })
    return 'alerted'
  } catch (err) {
    try {
      console.error(
        `[expected-count-range] check failed for ${sourceSlug} ${timeframe}d:`,
        err instanceof Error ? err.message : err
      )
    } catch {
      // Nothing left to report with.
    }
    return 'alert_failed'
  }
}

/**
 * Fire-and-forget hook for the Tier-A processor. The ingest worker treats any
 * unhandled rejection as fatal, so the promise is terminated here as well.
 */
export function noteExpectedCountRange(capture: ExpectedCountRangeCapture): void {
  checkExpectedCountRange(capture).catch(() => undefined)
}
