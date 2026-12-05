/**
 * One bounded, delayed re-run of a failed Tier-A leaderboard round (#1036,
 * #1043 option B).
 *
 * BullMQ's own attempts (3, exponential from 30s) all land within about two
 * minutes of each other, so a database outage or a board recompute that lasts
 * a few minutes fails every attempt, and the source then waits a full cadence
 * (5h) for its next scheduler tick. On 2026-12-05 a 01:53-02:59Z database
 * connect-timeout window left okx_spot, xt, bybit, bitget_spot and toobit
 * stale for about nine hours; bingx 90d passes the acquisition trust gate on
 * roughly one attempt in three, so three attempts two minutes apart often all
 * see the same recompute.
 *
 * When a Tier-A job has failed for good (its last BullMQ attempt) and
 * classifyTierAFailure says the cause clears on its own, add one delayed
 * `tiera:leaderboard` job for the source:
 *
 * - on the queue the failed job ran on (bulk or fast lane), with the failed
 *   job's priority (the scheduler's Tier-A priority), never raised;
 * - with the stable id `tiera-retry-<slug>-<n>`, so a second failure while a
 *   re-run is pending adds nothing (BullMQ deduplicates on the id; a finished
 *   job left under the id is removed first, see enqueueContinuation);
 * - at most TIER_A_RETRY_MAX re-runs per cadence window: a re-run carries
 *   `tierARetry: n`, a scheduler-fired job carries none, so the count resets
 *   at every tick;
 * - only while the source still has its `tiera:<slug>` scheduler on that
 *   queue (a disabled source's scheduler is removed at reconcile), and only
 *   when that scheduler's next tick is further away than the delay: a tick
 *   that comes first does the same work.
 */

import type { JobsOptions } from 'bullmq'
import { enqueueContinuation } from './continuation-enqueue'
import { INGEST_JOB } from './job-names'
import type { TierJobData } from './queues'
import { classifyTierAFailure, type TierAFailureClass } from './tier-a-retry-classifier'

export const TIER_A_RETRY_DEFAULT_DELAY_MS = 30 * 60_000
export const TIER_A_RETRY_DEFAULT_MAX = 3
/** Scheduler priority of Tier-A (scheduler.ts PRIORITY_BY_PREFIX.tiera). */
export const TIER_A_SCHEDULER_PRIORITY = 1

export interface TierARetryConfig {
  enabled: boolean
  delayMs: number
  maxRetries: number
}

function positiveInteger(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/**
 * Read lazily: worker modules are imported before .env is loaded, so a
 * module-level constant would latch the defaults (see fastLaneEnabled).
 * TIER_A_RETRY_ENABLED=0 switches the re-run off.
 */
export function tierARetryConfig(env: NodeJS.ProcessEnv = process.env): TierARetryConfig {
  return {
    enabled: env.TIER_A_RETRY_ENABLED !== '0',
    delayMs: positiveInteger(env.TIER_A_RETRY_DELAY_MS, TIER_A_RETRY_DEFAULT_DELAY_MS),
    maxRetries: positiveInteger(env.TIER_A_RETRY_MAX, TIER_A_RETRY_DEFAULT_MAX),
  }
}

export interface FailedTierAJob {
  name?: string
  id?: string
  data?: Partial<TierJobData> | null
  opts?: { priority?: number }
  /** Set by BullMQ only when the job moved to `failed` (no attempt left). */
  finishedOn?: number
}

export interface TierARetryQueue {
  add(name: string, data: TierJobData, opts: JobsOptions): Promise<unknown>
  getJobScheduler(id: string): Promise<{ next?: number | null } | undefined | null>
}

export type TierARetryOutcome =
  | { scheduled: true; jobId: string; delayMs: number; classes: TierAFailureClass[] }
  | {
      scheduled: false
      reason:
        | 'disabled'
        | 'not_tier_a'
        | 'attempts_left'
        | 'no_source'
        | 'not_retryable'
        | 'cap_reached'
        | 'not_scheduled'
        | 'next_tick_sooner'
      classes?: TierAFailureClass[]
    }

const STALLED_FAILURE = /job stalled more than allowable limit/i

function retryOrdinal(data: Partial<TierJobData> | null | undefined): number {
  const value = data?.tierARetry
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export async function scheduleTierARetry(
  queue: TierARetryQueue,
  job: FailedTierAJob | undefined,
  error: unknown,
  options: { config?: TierARetryConfig; now?: number } = {}
): Promise<TierARetryOutcome> {
  const config = options.config ?? tierARetryConfig()
  if (!config.enabled) return { scheduled: false, reason: 'disabled' }
  if (!job || job.name !== INGEST_JOB.TIER_A) return { scheduled: false, reason: 'not_tier_a' }

  // BullMQ emits `failed` after every attempt. Only the last one counts: it
  // is the one that moved the job to `failed` and stamped finishedOn. The
  // stalled-job checker fails a job outright, without further attempts.
  const message = error instanceof Error ? error.message : String(error ?? '')
  const final = typeof job.finishedOn === 'number' || STALLED_FAILURE.test(message)
  if (!final) return { scheduled: false, reason: 'attempts_left' }

  const sourceSlug = job.data?.sourceSlug
  if (typeof sourceSlug !== 'string' || sourceSlug === '') {
    return { scheduled: false, reason: 'no_source' }
  }

  const verdict = classifyTierAFailure(error)
  if (!verdict.retryable) {
    return { scheduled: false, reason: 'not_retryable', classes: verdict.classes }
  }

  const n = retryOrdinal(job.data) + 1
  if (n > config.maxRetries) {
    console.warn(
      `[ingest] ${job.id} failed (${verdict.classes.join(', ')}); ${sourceSlug} already ` +
        `re-ran ${config.maxRetries}x this cadence, waiting for its next scheduler tick`
    )
    return { scheduled: false, reason: 'cap_reached', classes: verdict.classes }
  }

  const scheduler = await queue.getJobScheduler(`tiera:${sourceSlug}`)
  if (!scheduler) {
    return { scheduled: false, reason: 'not_scheduled', classes: verdict.classes }
  }
  const now = options.now ?? Date.now()
  const next = scheduler.next
  if (typeof next === 'number' && Number.isFinite(next) && next - now <= config.delayMs) {
    return { scheduled: false, reason: 'next_tick_sooner', classes: verdict.classes }
  }

  const priority =
    typeof job.opts?.priority === 'number' && job.opts.priority > 0
      ? job.opts.priority
      : TIER_A_SCHEDULER_PRIORITY
  const jobId = `tiera-retry-${sourceSlug}-${n}`
  // A fresh round: no completedTimeframes checkpoint from the failed job.
  await enqueueContinuation(
    queue,
    INGEST_JOB.TIER_A,
    { sourceSlug, tierARetry: n },
    {
      priority,
      jobId,
      delay: config.delayMs,
      removeOnComplete: true,
      removeOnFail: { age: 3600 },
    }
  )
  console.warn(
    `[ingest] ${job.id} failed (${verdict.classes.join(', ')}); re-running ${sourceSlug} ` +
      `in ${Math.round(config.delayMs / 60_000)} min as ${jobId}`
  )
  return { scheduled: true, jobId, delayMs: config.delayMs, classes: verdict.classes }
}
