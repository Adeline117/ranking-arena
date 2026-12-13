/**
 * Resume a deadline-chunked crawl whose current chunk was lost to a stall.
 *
 * A Tier-B / Tier-D crawl is a chain: each chunk enqueues its successor as its
 * last step. A chunk that never reaches that step ends the chain, and the
 * source then waits for its next scheduled cadence, which for the slow
 * sources is most of a day away. The one failure that has nothing to do with
 * the source is a stall: the worker process restarted (or lost Redis) while
 * the chunk ran, its lock expired, and BullMQ failed the job with "job stalled
 * more than allowable limit" (#1021: mexc_futures lost its chain at hop 3 on
 * 2026-12-04 and did not crawl a profile for the following five hours).
 *
 * On exactly that failure, enqueue the next hop the same way the chunk itself
 * would have. Every chunk recomputes which traders are stale when it starts,
 * so the successor needs nothing from the lost chunk. The depth cap still
 * bounds the chain. A chunk that failed because the crawl itself threw is not
 * resumed here: retrying a source that is blocked or broken would only burn
 * the remaining hops.
 */

import type { JobsOptions } from 'bullmq'
import { enqueueContinuation } from './continuation-enqueue'
import { INGEST_JOB } from './job-names'
import type { TierJobData } from './queues'

/** Mirrors MAX_CONT_DEPTH / MAX_TIER_D_CONT_DEPTH in the two processors. */
export const RESUME_MAX_CONT_DEPTH = 50

/** BullMQ's message for a job failed by the stalled-job checker. */
const STALLED_FAILURE = /job stalled more than allowable limit/i

interface ResumableTier {
  idPrefix: string
  /** Must mirror the priority the processor uses for its own continuations. */
  priority: number
}

const RESUMABLE: Readonly<Record<string, ResumableTier>> = {
  [INGEST_JOB.TIER_B]: { idPrefix: 'tierb-cont', priority: 6 },
  [INGEST_JOB.TIER_D]: { idPrefix: 'tierd-cont', priority: 3 },
}

interface FailedJob {
  name?: string
  id?: string
  data?: Partial<TierJobData> | null
}

interface ResumeQueue {
  add(name: string, data: TierJobData, opts: JobsOptions): Promise<unknown>
}

export type ResumeOutcome =
  | { resumed: true; jobId: string }
  | { resumed: false; reason: 'not_stalled' | 'not_resumable' | 'no_source' | 'depth_cap' }

export async function resumeStalledContinuation(
  queue: ResumeQueue,
  job: FailedJob | undefined,
  error: { message?: string } | undefined
): Promise<ResumeOutcome> {
  if (!STALLED_FAILURE.test(error?.message ?? '')) return { resumed: false, reason: 'not_stalled' }
  const tier = job?.name ? RESUMABLE[job.name] : undefined
  if (!job || !job.name || !tier) return { resumed: false, reason: 'not_resumable' }
  const sourceSlug = job.data?.sourceSlug
  if (typeof sourceSlug !== 'string' || sourceSlug === '') {
    return { resumed: false, reason: 'no_source' }
  }
  const contDepth = Number.isSafeInteger(job.data?.contDepth) ? Number(job.data?.contDepth) : 0
  if (contDepth >= RESUME_MAX_CONT_DEPTH) {
    console.warn(
      `[ingest] ${job.id} stalled at the depth cap ${RESUME_MAX_CONT_DEPTH}; not resuming ` +
        `(next cadence covers ${sourceSlug})`
    )
    return { resumed: false, reason: 'depth_cap' }
  }

  const nextDepth = contDepth + 1
  const jobId = `${tier.idPrefix}-${sourceSlug}-${nextDepth}`
  await enqueueContinuation(
    queue,
    job.name,
    // Keep the lost chunk's own payload (Tier-D carries its remaining trader
    // ids); only the depth moves.
    { ...(job.data as TierJobData), sourceSlug, contDepth: nextDepth },
    {
      priority: tier.priority,
      jobId,
      delay: 5_000,
      removeOnComplete: true,
      removeOnFail: { age: 3600 },
    }
  )
  console.warn(`[ingest] ${job.id} stalled; resuming the ${sourceSlug} chain as ${jobId}`)
  return { resumed: true, jobId }
}
