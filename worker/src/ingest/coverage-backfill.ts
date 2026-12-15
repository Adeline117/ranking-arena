/**
 * Profile coverage backfill (#1185).
 *
 * A derived board ranks the latest PASSED native cohort on profile values no
 * older than 48 h and publishes only when at least 90% of the cohort has
 * them. Tier B refreshes profiles once per cadence (about 19 h for
 * bitget_bots), so members that joined the native board since the last pass
 * have no values yet and the coverage decays until the next pass
 * (bitget_bots_futures 7D, 2026-12-14/15: 200/200 -> 184/200 -> 172/200).
 *
 * When the coverage gate holds a derived board, derive-boards asks for ONE
 * extra Tier-B job for that source. That job crawls only cohort members
 * never profiled or profiled longer ago than
 * PROFILE_COVERAGE_BACKFILL_STALE_MS; everyone else is skipped, so the job
 * costs about as many profile requests as there are new members.
 */

import type { SourceRow } from '@/lib/ingest/core/types'
import { enqueueContinuation } from './continuation-enqueue'
import { getRegionQueue, INGEST_JOB, type TierJobData } from './queues'

/**
 * A backfill job re-crawls a cohort member only when its last profile attempt
 * is older than this (or absent). Below the derived board's 48 h value bound,
 * so a member about to fall out of it is refreshed too; far above the usual
 * half-cadence refresh, so the job does not repeat the scheduled pass.
 */
export const PROFILE_COVERAGE_BACKFILL_STALE_MS = 36 * 3_600_000

export function profileCoverageBackfillJobId(sourceSlug: string): string {
  return `tierb-coverage-${sourceSlug}`
}

/**
 * Enqueue the backfill for one source. One job id per source: while a
 * backfill is waiting or running, another request is a no-op (BullMQ returns
 * the existing job). Same priority as scheduled Tier B. Never throws: a
 * failed enqueue only means the next scheduled pass covers the members.
 */
export async function enqueueProfileCoverageBackfill(
  src: Pick<SourceRow, 'slug' | 'fetch_region'>
): Promise<boolean> {
  try {
    await enqueueContinuation(
      getRegionQueue(src.fetch_region),
      INGEST_JOB.TIER_B,
      { sourceSlug: src.slug, coverageBackfill: true } satisfies TierJobData,
      {
        priority: 6,
        jobId: profileCoverageBackfillJobId(src.slug),
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      }
    )
    return true
  } catch (err) {
    console.warn(
      `[derive-boards] ${src.slug}: profile coverage backfill enqueue failed ` +
        `(the next scheduled tier-B pass covers it):`,
      err instanceof Error ? err.message : err
    )
    return false
  }
}

export function deriveAfterCoverageBackfillJobId(sourceSlug: string): string {
  return `derive-after-coverage-${sourceSlug}`
}

/**
 * After a backfill that profiled at least one member: derive the source's
 * boards again now, instead of leaving the held window on its old cohort
 * until the next scheduled derive (one tier-A cadence, five hours for
 * bitget_bots). Same priority as the scheduled derive job. It cannot loop: a
 * derive that is still short requests another backfill, which finds nobody
 * left to profile and requests nothing. Never throws.
 */
export async function enqueueDeriveAfterCoverageBackfill(
  src: Pick<SourceRow, 'slug' | 'fetch_region'>
): Promise<boolean> {
  try {
    await enqueueContinuation(
      getRegionQueue(src.fetch_region),
      INGEST_JOB.DERIVE_BOARDS,
      { sourceSlug: src.slug } satisfies TierJobData,
      {
        priority: 2,
        jobId: deriveAfterCoverageBackfillJobId(src.slug),
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      }
    )
    return true
  } catch (err) {
    console.warn(
      `[tier-b] ${src.slug}: derive after coverage backfill enqueue failed ` +
        `(the next scheduled derive covers it):`,
      err instanceof Error ? err.message : err
    )
    return false
  }
}
