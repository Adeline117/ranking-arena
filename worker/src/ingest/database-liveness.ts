/**
 * Database restart / unreachable pages (issue #725, incident #684).
 *
 * On 2026-11-30 the production database crashed and ran crash recovery three
 * times (16:10, 16:26, 16:32Z). Supabase kept reporting ACTIVE_HEALTHY and no
 * worker check noticed: another session found it. Two signals now page:
 *
 *   - restart: `pg_postmaster_start_time()` moved forward. The last value seen
 *     lives in Redis (DB_POSTMASTER_START_KEY), written with GETSET so the two
 *     watchers (the scoring worker's 60s timer and the ingest freshness
 *     sentinel) never both page the same restart. Every restart gets its own
 *     page key (the start time is in the slug), so three crashes in 22 minutes
 *     are three pages, not one muted by the 6h cooldown.
 *   - unreachable: DB_UNREACHABLE_FAILURE_THRESHOLD probes in a row could not
 *     connect or query. The first success afterwards clears the page cooldown,
 *     so the next outage pages again, and records the recovery in the digest.
 *
 * The probe opens a fresh connection each time (lib/ingest/db.ts
 * probeDatabasePostmasterStart): a pooled client can look healthy while new
 * connections fail. Delivery goes through lib/ingest/alerting.ts (Telegram,
 * then the GitHub issue fallback).
 */

import type IORedis from 'ioredis'
import { alert as defaultAlert, pageCooldownKey } from '@/lib/ingest/alerting'

export const DB_POSTMASTER_START_KEY = 'arena:db:postmaster-start-ms'
export const DB_LIVENESS_INTERVAL_MS = 60_000
/** Three failed one-minute probes: a blip does not page, a 3-minute outage does. */
export const DB_UNREACHABLE_FAILURE_THRESHOLD = 3
export const DB_UNREACHABLE_SLUG = 'framework:db-unreachable'
export const DB_RESTARTED_SLUG_PREFIX = 'framework:db-restarted'

type Send = typeof defaultAlert

export type PostmasterStartOutcome = 'baseline' | 'unchanged' | 'restarted'

const iso = (ms: number) => new Date(ms).toISOString()

/**
 * Record the postmaster start time just read and page when it moved forward.
 * The first value ever seen is only a baseline (no page). A reading OLDER than
 * the stored one came from a probe that started before a restart and finished
 * after another watcher recorded it: the newer value is put back, no page.
 */
export async function recordPostmasterStart(
  redis: IORedis,
  startedMs: number,
  send: Send = defaultAlert
): Promise<PostmasterStartOutcome> {
  const previous = await redis.getset(DB_POSTMASTER_START_KEY, String(startedMs))
  if (previous === null) return 'baseline'
  const previousMs = Number(previous)
  if (!Number.isFinite(previousMs)) return 'baseline'
  if (previousMs === startedMs) return 'unchanged'
  if (startedMs < previousMs) {
    await redis.set(DB_POSTMASTER_START_KEY, String(previousMs))
    return 'unchanged'
  }
  await send(redis, {
    sourceSlug: `${DB_RESTARTED_SLUG_PREFIX}:${iso(startedMs)}`,
    phase: 0,
    tier: 'A',
    page: true,
    message:
      `生产数据库重启过：postmaster 启动时间从 ${iso(previousMs)} 变为 ${iso(startedMs)}` +
      '（崩溃恢复或重启）。请查 Supabase 日志和内存图，确认原因（#684）。',
  })
  return 'restarted'
}

export interface DatabaseLivenessResult {
  state: 'ok' | 'failing' | 'unreachable'
  consecutiveFailures: number
  restart?: PostmasterStartOutcome
  recoveredAfterFailures?: number
}

export interface DatabaseLivenessWatchOptions {
  redis: IORedis
  /** Returns pg_postmaster_start_time() in epoch ms; throws when unreachable. */
  probe: () => Promise<number>
  send?: Send
  failureThreshold?: number
  now?: () => number
  log?: (message: string) => void
}

/**
 * One watcher's state machine. Each call to the returned function runs one
 * probe. The consecutive-failure count is per process: each watcher pages on
 * its own evidence, and the shared page cooldown keeps them from double-paging.
 */
export function createDatabaseLivenessWatch(
  options: DatabaseLivenessWatchOptions
): () => Promise<DatabaseLivenessResult> {
  const send = options.send ?? defaultAlert
  const threshold = Math.max(1, options.failureThreshold ?? DB_UNREACHABLE_FAILURE_THRESHOLD)
  const now = options.now ?? Date.now
  const log = options.log ?? ((message: string) => console.error(message))
  let consecutiveFailures = 0
  let firstFailureAt: number | null = null

  return async function tick(): Promise<DatabaseLivenessResult> {
    let startedMs: number
    try {
      startedMs = await options.probe()
    } catch (error) {
      consecutiveFailures++
      firstFailureAt ??= now()
      const reason = error instanceof Error ? error.message : String(error)
      log(`[db-liveness] probe ${consecutiveFailures} failed: ${reason.slice(0, 200)}`)
      if (consecutiveFailures < threshold) {
        return { state: 'failing', consecutiveFailures }
      }
      // Every tick past the threshold re-asserts the page: the cooldown keeps
      // it to one delivery, and an undelivered page is retried next minute.
      await send(options.redis, {
        sourceSlug: DB_UNREACHABLE_SLUG,
        phase: 0,
        tier: 'A',
        page: true,
        message:
          `生产数据库连不上：连续 ${consecutiveFailures} 次探测失败（自 ${iso(firstFailureAt)}），` +
          `最近一次：${reason.slice(0, 200)}`,
      })
      return { state: 'unreachable', consecutiveFailures }
    }

    const failures = consecutiveFailures
    const since = firstFailureAt
    consecutiveFailures = 0
    firstFailureAt = null
    let recoveredAfterFailures: number | undefined
    if (failures >= threshold) {
      recoveredAfterFailures = failures
      // Re-arm: the next outage must page even inside the 6h cooldown window.
      await options.redis.del(pageCooldownKey(DB_UNREACHABLE_SLUG, 'A'))
      await send(options.redis, {
        sourceSlug: 'framework:db-recovered',
        phase: 0,
        tier: 'maint', // digest only
        message: `数据库已恢复连接：此前连续 ${failures} 次探测失败（自 ${since === null ? '未知' : iso(since)}）。`,
      })
    }
    const restart = await recordPostmasterStart(options.redis, startedMs, send)
    return { state: 'ok', consecutiveFailures: 0, restart, recoveredAfterFailures }
  }
}

/**
 * Run the watch on a timer. One probe at a time: a tick that finds the
 * previous one still running is skipped. Errors (an undelivered page, a Redis
 * blip) are logged and retried next tick; they never stop the host process.
 */
export function startDatabaseLivenessWatch(
  options: DatabaseLivenessWatchOptions & { intervalMs?: number }
): NodeJS.Timeout {
  const tick = createDatabaseLivenessWatch(options)
  const log = options.log ?? ((message: string) => console.error(message))
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    tick()
      .catch((error: unknown) =>
        log(
          `[db-liveness] watch tick failed: ${error instanceof Error ? error.message : String(error)}`
        )
      )
      .finally(() => {
        running = false
      })
  }, options.intervalMs ?? DB_LIVENESS_INTERVAL_MS)
  timer.unref()
  return timer
}

/**
 * One-shot restart check for the ingest freshness sentinel (every 30 min): a
 * backstop for when the scoring worker's timer is not running. It shares the
 * Redis key, so a restart the timer already paged is not paged again. A failed
 * probe is logged and returns null; the sentinel's own DB query reports the
 * outage by failing the job.
 */
export async function checkPostmasterRestartOnce(
  redis: IORedis,
  probe: () => Promise<number>,
  send: Send = defaultAlert,
  log: (message: string) => void = (message) => console.warn(message)
): Promise<PostmasterStartOutcome | null> {
  let startedMs: number
  try {
    startedMs = await probe()
  } catch (error) {
    log(`[db-liveness] restart check skipped: ${error instanceof Error ? error.message : error}`)
    return null
  }
  return recordPostmasterStart(redis, startedMs, send)
}
