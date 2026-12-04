/**
 * Enqueue one hop of a deadline-chunked continuation chain.
 *
 * Continuation job ids are deterministic (`<tier>-cont-<slug>-<depth>`) so a
 * hop is never enqueued twice. BullMQ treats a job id that already exists as
 * a duplicate in every state, including `failed`: `add` then returns the old
 * job and enqueues nothing. A hop that once failed (for example "job stalled
 * more than allowable limit" during a Redis outage) therefore blocked that
 * depth of every later chain, and the chain stopped there without an error
 * (#912: btcc_futures stopped at depth 38 from 2026-12-01 on).
 *
 * A finished job under the id is a leftover, not a live duplicate: remove it
 * and enqueue the hop again.
 */

import type { JobsOptions } from 'bullmq'
import type { TierJobData } from './queues'

interface ContinuationJob {
  getState(): Promise<string>
  remove(): Promise<unknown>
}

interface ContinuationQueue {
  add(name: string, data: TierJobData, opts: JobsOptions): Promise<unknown>
}

const FINISHED_STATES = new Set(['failed', 'completed'])

function isContinuationJob(job: unknown): job is ContinuationJob {
  return (
    typeof job === 'object' &&
    job !== null &&
    typeof (job as ContinuationJob).getState === 'function' &&
    typeof (job as ContinuationJob).remove === 'function'
  )
}

export async function enqueueContinuation(
  queue: ContinuationQueue,
  name: string,
  data: TierJobData,
  opts: JobsOptions & { jobId: string }
): Promise<void> {
  const job = await queue.add(name, data, opts)
  if (!isContinuationJob(job)) return
  const state = await job.getState()
  if (!FINISHED_STATES.has(state)) return
  console.warn(
    `[ingest] continuation ${opts.jobId}: a ${state} job held the id; removing it and enqueueing again`
  )
  await job.remove()
  await queue.add(name, data, opts)
}
