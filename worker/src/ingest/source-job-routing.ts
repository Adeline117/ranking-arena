import { INGEST_JOB } from './job-names'
import { createUnownedBullJobAuthority, type BullJobAuthority } from './job-provenance'
import {
  withSourceJobLease,
  type SourceJobLeaseAuthority,
  type SourceJobRedis,
} from './source-job-lease'

/**
 * Every recurring job that owns one source-wide browser or publication lane.
 * Separate lane names preserve intentional Tier-A/B/D concurrency while
 * collapsing duplicate recovered iterations within the same tier.
 */
export const SOURCE_JOB_LEASE_LANES = {
  [INGEST_JOB.TIER_A]: 'tier-a',
  [INGEST_JOB.TIER_B]: 'tier-b',
  [INGEST_JOB.TIER_B_SERIES]: 'tier-b-series',
  [INGEST_JOB.TIER_D]: 'tier-d',
  [INGEST_JOB.DERIVE_BOARDS]: 'derive',
} as const

/**
 * Framework jobs that must be singleton even when one delayed scheduler
 * iteration starts close to the next scheduled iteration. On-chain enrich can
 * run for hours under provider throttling; without a shared lease, two runs
 * select and rewrite the same wallet batch concurrently. The avatar mirror
 * is singleton for the same reason: two runs would download the same batch.
 */
export const GLOBAL_JOB_LEASE_LANES = {
  [INGEST_JOB.ONCHAIN_ENRICH]: 'onchain-enrich',
  [INGEST_JOB.AVATAR_MIRROR]: 'avatar-mirror',
} as const

/** User-owned jobs are isolated by authorization, not by exchange source. */
export const AUTHORIZATION_JOB_LEASE_LANES = {
  [INGEST_JOB.FIRST_PARTY]: 'first-party',
} as const

export interface SourceJobLike {
  id?: string
  name: string
  data?: { sourceSlug?: unknown; authorizationId?: unknown }
}

export type CoalescedSourceJob =
  | { coalesced: true; sourceSlug: string; lane: string }
  | { coalesced: true; authorizationId: string; lane: string }

export interface SourceJobRunProvenance {
  readonly bullJob: BullJobAuthority
  readonly sourceLease: SourceJobLeaseAuthority | null
}

function runProvenance(
  bullJob: BullJobAuthority,
  sourceLease: SourceJobLeaseAuthority | null
): SourceJobRunProvenance {
  return Object.freeze({ bullJob, sourceLease })
}

export function sourceJobLeaseLane(jobName: string): string | null {
  return (
    SOURCE_JOB_LEASE_LANES[jobName as keyof typeof SOURCE_JOB_LEASE_LANES] ??
    GLOBAL_JOB_LEASE_LANES[jobName as keyof typeof GLOBAL_JOB_LEASE_LANES] ??
    AUTHORIZATION_JOB_LEASE_LANES[jobName as keyof typeof AUTHORIZATION_JOB_LEASE_LANES] ??
    null
  )
}

/**
 * Wrap the worker dispatcher so duplicate same-source iterations finish
 * immediately instead of becoming BullMQ-active waiters on the same browser
 * profile. Non-source maintenance jobs pass through unchanged.
 */
export async function routeJobWithSourceLease<T>({
  redis,
  job,
  bullJob = createUnownedBullJobAuthority(job),
  run,
  signal,
  log = console.log,
}: {
  redis: SourceJobRedis
  job: SourceJobLike
  bullJob?: BullJobAuthority
  run: (provenance: SourceJobRunProvenance, signal: AbortSignal) => Promise<T>
  signal?: AbortSignal
  log?: (message: string) => void
}): Promise<T | CoalescedSourceJob> {
  const lane = sourceJobLeaseLane(job.name)
  if (!lane) {
    return run(runProvenance(bullJob, null), signal ?? new AbortController().signal)
  }

  const isGlobalJob = Object.prototype.hasOwnProperty.call(GLOBAL_JOB_LEASE_LANES, job.name)
  const isAuthorizationJob = Object.prototype.hasOwnProperty.call(
    AUTHORIZATION_JOB_LEASE_LANES,
    job.name
  )
  const scopeId = isGlobalJob
    ? 'global'
    : isAuthorizationJob
      ? job.data?.authorizationId
      : job.data?.sourceSlug
  const scopeName = isAuthorizationJob ? 'authorizationId' : 'sourceSlug'
  if (typeof scopeId !== 'string' || scopeId.trim().length === 0) {
    throw new Error(`[ingest-worker] ${job.name} job is missing ${scopeName}`)
  }

  const result = await withSourceJobLease({
    redis,
    lane,
    scopeId,
    run: (_proof, runSignal, authority) => run(runProvenance(bullJob, authority), runSignal),
    signal,
    failClosedOnLeaseLoss: job.name === INGEST_JOB.TIER_A,
  })
  if (!result.coalesced) return result.value as T

  log(
    `[ingest-worker] ↪ coalesced duplicate ${job.name} iteration ${job.id ?? 'unknown'} ` +
      `(${scopeId})`
  )
  return isAuthorizationJob
    ? { coalesced: true, authorizationId: scopeId, lane }
    : { coalesced: true, sourceSlug: scopeId, lane }
}
