/**
 * Primary/standby placement for framework maintenance jobs.
 *
 * WHY (2026-11 audit P1-4 / P2-3): housekeeping (incl. partition pre-creation),
 * the freshness sentinel and the daily digest were registered ONLY on the
 * `local` (Mac) queue, and cross-region failover is disabled. When the Mac
 * node dies the SG node keeps crawling with no freshness sentinel, no digest
 * and no partition pre-creation — nothing reports that the node is gone.
 *
 * Minimal safe fix: the `local` queue keeps the PRIMARY scheduler (unchanged
 * id). Each standby region (SG) gets a STANDBY copy (`<id>:<region>`, job data
 * `{ standby: true }`) on its own queue. A standby run executes only when the
 * primary has not completed that job within STANDBY_GRACE × cadence, so while
 * the Mac is healthy nothing runs twice; when it is down SG takes over at the
 * same cadence. The primary marker is written only by primary runs, so SG's
 * own runs never mask a dead primary.
 *
 * On-chain enrich and the avatar mirror stay local-only (a global lease
 * already guards each; doubling them would only add cost and outbound load).
 */

import type IORedis from 'ioredis'
import { INGEST_JOB } from './job-names'

export const MAINTENANCE_STANDBY_REGIONS = ['vps_sg'] as const

/** Cadence of every framework job; the scheduler registers from this table. */
export const MAINTENANCE_SCHEDULES = [
  { id: 'maint:housekeeping', name: INGEST_JOB.MAINTENANCE, everyMs: 6 * 3600_000, standby: true },
  { id: 'maint:freshness', name: INGEST_JOB.FRESHNESS, everyMs: 30 * 60_000, standby: true },
  {
    id: 'maint:daily-digest',
    name: INGEST_JOB.DAILY_DIGEST,
    everyMs: 24 * 3600_000,
    standby: true,
  },
  // The only scheduled caller of the account purge: `vercel.json` has no crons
  // under V1, so /api/cron/cleanup-deleted-accounts never runs by itself (#431).
  // 6h keeps the overshoot past the promised 30 days small and retries a
  // failed account the same day; a run with nothing expired is one indexed read.
  {
    id: 'maint:account-purge',
    name: INGEST_JOB.ACCOUNT_PURGE,
    everyMs: 6 * 3600_000,
    standby: true,
  },
  // The only scheduled writer of `flash_news` (homepage NewsFlash): the
  // /api/cron/flash-news-fetch route is unscheduled under V1 (#955 R-05).
  // 30 min matches the route's former Vercel cadence. Local-only: a stale
  // news sidebar is not worth a cross-region takeover, the scheduler would
  // register an SG copy that an SG build without this job rejects as
  // unknown, and a second node would only double rss2json/gtx requests.
  {
    id: 'maint:flash-news',
    name: INGEST_JOB.FLASH_NEWS,
    everyMs: 30 * 60_000,
    standby: false,
  },
  // The only scheduled writer that marks expired gifted Pro rows `expired`:
  // /api/cron/subscription-expiry is unscheduled under V1 (#955 D-02).
  // Readers already ignore such a row (#1091), so hourly only keeps the
  // stored state close; a run with nothing expired is one indexed read.
  // Local-only like flash news: an SG build without this job would reject an
  // SG copy as unknown, and a late run changes no tier decision.
  {
    id: 'maint:grant-expiry',
    name: INGEST_JOB.GRANT_EXPIRY,
    everyMs: 3600_000,
    standby: false,
  },
  // Top-N web3 wallets recomputed on-chain (durable; replaces WAF-blocked
  // profile detail). 12h cadence — bounded by ONCHAIN_ENRICH_TOPN + retry.
  {
    id: 'maint:onchain-enrich',
    name: INGEST_JOB.ONCHAIN_ENRICH,
    everyMs: 12 * 3600_000,
    standby: false,
  },
  // Avatar mirror (#951): hourly, at most AVATAR_MIRROR_BATCH downloads per
  // run, so a newly ranked trader gets an avatar the same day. Local-only like
  // on-chain enrich: a global lease keeps it singleton, and a second node
  // would only double the requests to exchange CDNs. Does nothing unless
  // AVATAR_MIRROR_ENABLED=1.
  {
    id: 'maint:avatar-mirror',
    name: INGEST_JOB.AVATAR_MIRROR,
    everyMs: 3600_000,
    standby: false,
  },
  // The only scheduled writer that clears expired temporary bans and group
  // mutes: /api/cron/expire-mutes is unscheduled under V1 (#955 D-09).
  // It alone lifts an expired ban (isBanned and SQL both read banned_at), so
  // a 7-day temporary ban ends at most about an hour after ban_expires_at.
  // A run with nothing expired is two small reads. Local-only like flash
  // news: an SG build without this job would reject an SG copy as unknown.
  {
    id: 'maint:moderation-expiry',
    name: INGEST_JOB.MODERATION_EXPIRY,
    everyMs: 3600_000,
    standby: false,
  },
] as const

/** A standby run takes over once the primary is this many cadences late. */
export const STANDBY_GRACE = 1.5

const lastRunKey = (jobName: string, role: 'primary' | 'standby') =>
  `arena:ingest:maint-last:${jobName}:${role}`

export function isStandbyJob(data: unknown): boolean {
  return (
    data !== null && typeof data === 'object' && (data as Record<string, unknown>).standby === true
  )
}

function cadenceOf(jobName: string): number | null {
  return MAINTENANCE_SCHEDULES.find((s) => s.name === jobName)?.everyMs ?? null
}

/**
 * Run `fn` under the primary/standby contract. Primary runs always execute
 * and refresh the primary marker on success. Standby runs execute only when
 * the primary marker is missing or older than STANDBY_GRACE × cadence.
 * A Redis read failure on the standby side fails OPEN (runs): the jobs are
 * idempotent, and a blind standby must not silence the sentinel.
 */
export async function runMaintenanceWithStandby<T>(
  redis: Pick<IORedis, 'get' | 'set'>,
  jobName: string,
  data: unknown,
  fn: () => Promise<T>,
  now: () => number = Date.now,
  /** Called when the standby takes over from an overdue primary (a node-down signal). */
  onTakeover: (jobName: string) => Promise<void> = async () => {}
): Promise<T | { skipped: 'primary-healthy'; primaryLastRunAt: string }> {
  const standby = isStandbyJob(data)
  if (standby) {
    const everyMs = cadenceOf(jobName)
    try {
      const raw = await redis.get(lastRunKey(jobName, 'primary'))
      const last = raw ? Number(raw) : NaN
      if (everyMs && Number.isFinite(last) && now() - last < STANDBY_GRACE * everyMs) {
        return { skipped: 'primary-healthy', primaryLastRunAt: new Date(last).toISOString() }
      }
    } catch (err) {
      console.error(
        `[maint-standby] ${jobName}: primary marker unreadable, standby runs:`,
        err instanceof Error ? err.message : err
      )
    }
    console.warn(`[maint-standby] ${jobName}: primary overdue — standby node is running it`)
    // The primary node stopped running maintenance: page it, never let the
    // takeover itself fail the job (the standby run is the remedy).
    await onTakeover(jobName).catch((err) =>
      console.error(
        `[maint-standby] ${jobName}: takeover alert failed:`,
        err instanceof Error ? err.message : err
      )
    )
  }

  const result = await fn()
  try {
    await redis.set(lastRunKey(jobName, standby ? 'standby' : 'primary'), String(now()))
  } catch (err) {
    console.error(
      `[maint-standby] ${jobName}: could not record last run:`,
      err instanceof Error ? err.message : err
    )
  }
  return result
}
