/**
 * RAW retention backlog (20261118134316). Runs from the worker maintenance
 * job right after the routine single-batch cleanupRawObjects(30).
 *
 * Count-only by default. Every run reports a cheap census (planner-statistics
 * estimate of the pointer table, exact depths of the two small queues), then
 * walks bounded id pages of arena.raw_objects (expired / pinned / eligible) and
 * bounded name pages of the raw-snapshots bucket looking for objects that have
 * no arena.raw_objects pointer (they can never enter arena.raw_object_gc_queue).
 * No statement joins the two large tables wholesale; each runs under a 15s
 * statement_timeout, in pages of 5,000, inside a 60s budget per run. Storage objects are only removed through the Storage API
 * (supabase.storage.from(bucket).remove), never by deleting storage.objects rows.
 *
 * A scan page that times out (57014) or cannot take its lock (55P03) ends the
 * run with stopped_on_timeout: true instead of failing the step; any other
 * error still throws.
 *
 * INGEST_RAW_RETENTION=off (case-insensitive) skips the whole step before any
 * database connection is taken; unset runs it.
 *
 * Deletion needs BOTH keys:
 *   - worker env INGEST_RAW_RETENTION_DELETE=1, and
 *   - arena.raw_retention_settings.delete_enabled = true (owner-only).
 * With both on, the run additionally queues old orphans, drains the orphan
 * queue through the Storage API, and runs extra pointer GC batches so the
 * backlog can shrink faster than 500 objects per 6h. The deletes get their own
 * budget (RAW_RETENTION_GC_DEADLINE_MS, #750), started after the scans: they
 * used to share the scans' 60s, which the orphan walk normally used up, so the
 * extra batches almost never ran. Objects are only ever removed from a durable
 * queue row; nothing here decides garbage on its own.
 */

import type { PoolClient } from 'pg'
import { ingestClientConnect } from './db'
import { cleanupRawObjects, removeRawStorageObjects } from './raw'

export const RAW_RETENTION_DELETE_ENV = 'INGEST_RAW_RETENTION_DELETE'
/** Kill switch: `off` (any case) skips the whole step without a release. Unset = run. */
export const RAW_RETENTION_SWITCH_ENV = 'INGEST_RAW_RETENTION'
/**
 * Per-run load bounds. arena.scan_raw_pointer_retention and
 * arena.scan_raw_storage_orphans accept pages of 1..200000 rows and any
 * non-zero statement_timeout (they only refuse 0).
 */
export const RAW_RETENTION_SCAN_PAGE_SIZE = 5_000
export const RAW_RETENTION_SCAN_PAGE_BOUNDS = { min: 1, max: 200_000 } as const
/** Backstop per scan; the time budget is expected to end a run first. */
export const RAW_RETENTION_MAX_SCAN_PAGES = 40
export const RAW_RETENTION_DEADLINE_MS = 60_000
export const RAW_RETENTION_STATEMENT_TIMEOUT = '15s'
/**
 * Delete-mode budget for the orphan drain and the extra pointer GC batches,
 * counted from the end of the scans (#750). Each pointer GC batch is one
 * cleanupRawObjects call: at most 500 pointers moved to the outbox in one
 * bounded statement, then one Storage remove of <= 500 paths. 10 minutes per
 * 6-hour run lets the 5.5M-pointer backlog drain in weeks instead of years.
 */
export const RAW_RETENTION_GC_DEADLINE_MS = 10 * 60_000
/** Backstop on extra pointer GC batches per run (x 500 = 600k pointers). */
export const RAW_RETENTION_MAX_POINTER_BATCHES = 1_200
/**
 * A scan page that hits the statement timeout (57014 query_canceled) or cannot
 * take the settings row lock (55P03 lock_not_available) ends the run instead of
 * failing the step. The page ran as one statement, so its cursor update rolled
 * back with it and the next run resumes from the same place.
 */
const SCAN_STOP_SQLSTATES: ReadonlySet<string> = new Set(['57014', '55P03'])
const ORPHAN_GC_ADVISORY_LOCK = "pg_catalog.hashtextextended('arena.raw_orphan_gc_queue', 0)"
const ORPHAN_GC_BATCH = 500

export interface RawRetentionOptions {
  retentionDays?: number
  scanPageSize?: number
  maxScanPages?: number
  maxPointerBatches?: number
  maxOrphanBatches?: number
  deadlineMs?: number
  gcDeadlineMs?: number
  env?: Record<string, string | undefined>
  now?: () => number
}

export interface RawOrphanScanTally {
  pages: number
  objects: number
  bytes: number
  orphans: number
  orphan_bytes: number
  enqueued: number
  pass_complete: boolean
  skipped: string | null
}

export interface RawPointerScanTally {
  pages: number
  rows: number
  expired_rows: number
  snapshot_pinned_rows: number
  trust_pinned_rows: number
  eligible_rows: number
  eligible_bytes: number
  pass_complete: boolean
}

export interface RawRetentionReport {
  contract: 'arena.raw-retention-run@1'
  mode: 'count' | 'delete'
  delete_blocked_by: Array<'env' | 'db_switch'>
  census: RawRetentionCensus
  pointer_scan: RawPointerScanTally
  /** Running totals of the pass in progress: where the cursor is and what it has counted so far. */
  pointer_pass_progress: Record<string, unknown> | null
  last_completed_pointer_pass: Record<string, unknown> | null
  orphan_scan: RawOrphanScanTally
  orphan_pass_progress: Record<string, unknown> | null
  last_completed_orphan_pass: Record<string, unknown> | null
  orphan_gc_removed: number
  pointer_gc_removed: number
  /** Extra cleanupRawObjects calls this run (delete mode). */
  pointer_gc_batches: number
  /** Wall time of the delete phase (orphan drain + extra pointer GC). */
  gc_elapsed_ms: number
  /** Why the extra pointer GC stopped; null when it did not run. */
  gc_stopped_by: 'drained' | 'deadline' | 'max_batches' | null
  /** The scans stopped on their 60s budget (the delete phase has its own). */
  stopped_by_deadline: boolean
  /** A scan page timed out or could not take its lock; the cursor stayed put. */
  stopped_on_timeout: boolean
  stopped_on: { scan: 'pointer' | 'orphan'; sqlstate: string } | null
}

interface PointerPageResult {
  page_rows?: number
  page_expired_rows?: number
  page_snapshot_pinned_rows?: number
  page_trust_pinned_rows?: number
  page_eligible_rows?: number
  page_eligible_bytes?: number
  pass_complete?: boolean
}

interface ScanPageResult {
  page_objects?: number
  page_bytes?: number
  page_orphans?: number
  page_orphan_bytes?: number
  enqueued?: number
  pass_complete?: boolean
  skipped?: string
}

/**
 * Cheap census. arena.raw_retention_census (20261118134316) aggregates the
 * whole of arena.raw_objects in one statement (~5.6M rows, a ~2.9GB sequential
 * scan in production) and never finished inside the statement timeout, so the
 * worker no longer calls it; the function stays in the database unused.
 * Totals come from planner statistics and the relation size instead, and are
 * ESTIMATES. Expired rows / bytes are not computed here at all: they accumulate
 * page by page in the resumable pointer scan (see pointer_pass_progress).
 */
export interface RawRetentionCensus {
  contract: 'arena.raw-retention-census@3'
  estimated: true
  /** pg_class.reltuples as of the last ANALYZE/VACUUM; null when never analyzed. */
  pointer_rows_estimate: number | null
  /** pg_total_relation_size: heap + indexes + TOAST on disk, NOT stored object bytes. */
  pointer_relation_bytes: number | null
  gc_queue_rows: number
  gc_queue_failed_rows: number
  orphan_queue_rows: number
  orphan_queue_failed_rows: number
  delete_enabled: boolean
}

export const RAW_POINTER_ESTIMATE_SQL = `SELECT relation.reltuples::bigint AS rows_estimate,
        pg_catalog.pg_total_relation_size(relation.oid) AS relation_bytes
   FROM pg_catalog.pg_class AS relation
  WHERE relation.oid = pg_catalog.to_regclass('arena.raw_objects')`

export const RAW_QUEUE_DEPTHS_SQL = `SELECT
  (SELECT pg_catalog.count(*) FROM arena.raw_object_gc_queue) AS gc_queue_rows,
  (SELECT pg_catalog.count(*) FROM arena.raw_object_gc_queue WHERE attempts > 0)
    AS gc_queue_failed_rows,
  (SELECT pg_catalog.count(*) FROM arena.raw_orphan_gc_queue) AS orphan_queue_rows,
  (SELECT pg_catalog.count(*) FROM arena.raw_orphan_gc_queue WHERE attempts > 0)
    AS orphan_queue_failed_rows`

/** Cursor position and running tallies of the passes in progress, plus the last finished ones. */
export const RAW_PASS_PROGRESS_SQL = `SELECT last_completed_pointer_pass AS pointer_pass,
        last_completed_orphan_pass AS orphan_pass,
        pg_catalog.jsonb_build_object(
          'cursor_after_id', pointer_scan_after,
          'started_at', pointer_pass_started_at,
          'rows', pointer_pass_rows,
          'expired_rows', pointer_pass_expired_rows,
          'snapshot_pinned_rows', pointer_pass_snapshot_pinned_rows,
          'trust_pinned_rows', pointer_pass_trust_pinned_rows,
          'eligible_rows', pointer_pass_eligible_rows,
          'eligible_bytes', pointer_pass_eligible_bytes
        ) AS pointer_progress,
        pg_catalog.jsonb_build_object(
          'cursor_after_name', orphan_scan_after,
          'started_at', orphan_pass_started_at,
          'objects', orphan_pass_objects,
          'bytes', orphan_pass_bytes,
          'orphans', orphan_pass_orphans,
          'orphan_bytes', orphan_pass_orphan_bytes
        ) AS orphan_progress
   FROM arena.raw_retention_settings WHERE singleton`

const asNumber = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function scanStopSqlstate(error: unknown): string | null {
  const code =
    error !== null && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  return SCAN_STOP_SQLSTATES.has(code) ? code : null
}

async function readCheapCensus(
  client: PoolClient,
  deleteEnabled: boolean
): Promise<RawRetentionCensus> {
  const { rows: estimateRows } = await client.query<{
    rows_estimate: number | null
    relation_bytes: number | null
  }>(RAW_POINTER_ESTIMATE_SQL)
  const { rows: queueRows } = await client.query<Record<string, unknown>>(RAW_QUEUE_DEPTHS_SQL)
  const estimate = estimateRows[0]
  const queues = queueRows[0] ?? {}
  // reltuples is -1 until the table has been analyzed or vacuumed once.
  const rowsEstimate = estimate?.rows_estimate == null ? -1 : asNumber(estimate.rows_estimate)
  return {
    contract: 'arena.raw-retention-census@3',
    estimated: true,
    pointer_rows_estimate: rowsEstimate < 0 ? null : rowsEstimate,
    pointer_relation_bytes:
      estimate?.relation_bytes == null ? null : asNumber(estimate.relation_bytes),
    gc_queue_rows: asNumber(queues.gc_queue_rows),
    gc_queue_failed_rows: asNumber(queues.gc_queue_failed_rows),
    orphan_queue_rows: asNumber(queues.orphan_queue_rows),
    orphan_queue_failed_rows: asNumber(queues.orphan_queue_failed_rows),
    delete_enabled: deleteEnabled,
  }
}

async function drainOrphanQueue(
  client: PoolClient,
  maxBatches: number,
  pastDeadline: () => boolean
): Promise<number> {
  const { rows: lockRows } = await client.query<{ acquired: boolean }>(
    `SELECT pg_catalog.pg_try_advisory_lock(${ORPHAN_GC_ADVISORY_LOCK}) AS acquired`
  )
  if (lockRows[0]?.acquired !== true) return 0
  let removed = 0
  try {
    for (let batch = 0; batch < maxBatches && !pastDeadline(); batch += 1) {
      const { rows } = await client.query<{ storage_path: string }>(
        `SELECT storage_path FROM arena.claim_raw_orphan_gc_batch($1::integer)`,
        [ORPHAN_GC_BATCH]
      )
      if (rows.length === 0) break
      const paths = rows.map((row) => row.storage_path)
      const { error } = await removeRawStorageObjects(paths)
      if (error) {
        await client.query(
          `UPDATE arena.raw_orphan_gc_queue
              SET attempts = attempts + 1, last_attempt_at = now(), last_error = $2
            WHERE storage_path = ANY($1::text[])`,
          [paths, error.slice(0, 2_000)]
        )
        throw new Error(`[raw-retention] orphan Storage removal failed; queue retained: ${error}`)
      }
      await client.query(
        `DELETE FROM arena.raw_orphan_gc_queue WHERE storage_path = ANY($1::text[])`,
        [paths]
      )
      removed += paths.length
    }
  } finally {
    await client.query(`SELECT pg_catalog.pg_advisory_unlock(${ORPHAN_GC_ADVISORY_LOCK})`)
  }
  return removed
}

export async function runRawRetention(
  options: RawRetentionOptions = {}
): Promise<RawRetentionReport | 'not_installed' | 'disabled'> {
  const retentionDays = options.retentionDays ?? 30
  const scanPageSize = Math.min(
    RAW_RETENTION_SCAN_PAGE_BOUNDS.max,
    Math.max(
      RAW_RETENTION_SCAN_PAGE_BOUNDS.min,
      Math.trunc(options.scanPageSize ?? RAW_RETENTION_SCAN_PAGE_SIZE)
    )
  )
  const maxScanPages = options.maxScanPages ?? RAW_RETENTION_MAX_SCAN_PAGES
  const maxPointerBatches = options.maxPointerBatches ?? RAW_RETENTION_MAX_POINTER_BATCHES
  const maxOrphanBatches = options.maxOrphanBatches ?? 40
  const now = options.now ?? Date.now
  const startedAt = now()
  const deadlineMs = options.deadlineMs ?? RAW_RETENTION_DEADLINE_MS
  const deadline = startedAt + deadlineMs
  const pastDeadline = () => now() >= deadline
  // The pointer scan may use at most half the budget so the orphan walk is
  // never starved by it.
  const pointerDeadline = startedAt + deadlineMs / 2
  // The delete phase starts its own clock once the scans are done (#750).
  const gcDeadlineMs = options.gcDeadlineMs ?? RAW_RETENTION_GC_DEADLINE_MS
  let gcStartedAt = Number.POSITIVE_INFINITY
  const pastGcDeadline = () => now() >= gcStartedAt + gcDeadlineMs
  const env = options.env ?? process.env

  if (env[RAW_RETENTION_SWITCH_ENV]?.trim().toLowerCase() === 'off') {
    console.warn(`[raw-retention] skipped: ${RAW_RETENTION_SWITCH_ENV}=off`)
    return 'disabled'
  }

  const client = await ingestClientConnect()
  let destroyClient = false
  let report: RawRetentionReport
  try {
    // First statement on the connection: every statement of the run is one
    // bounded page, a catalog lookup or a small-queue count, and the database
    // functions refuse to run without this bound.
    await client.query(`SET statement_timeout = '${RAW_RETENTION_STATEMENT_TIMEOUT}'`)

    const { rows: installed } = await client.query<{ present: boolean }>(
      `SELECT pg_catalog.to_regprocedure(
                'arena.scan_raw_storage_orphans(integer,integer,boolean)'
              ) IS NOT NULL AS present`
    )
    if (installed[0]?.present !== true) return 'not_installed'

    const { rows: settingsRows } = await client.query<{ delete_enabled: boolean }>(
      `SELECT delete_enabled FROM arena.raw_retention_settings WHERE singleton`
    )
    const blockedBy: Array<'env' | 'db_switch'> = []
    if (env[RAW_RETENTION_DELETE_ENV] !== '1') blockedBy.push('env')
    if (settingsRows[0]?.delete_enabled !== true) blockedBy.push('db_switch')
    const mode: 'count' | 'delete' = blockedBy.length === 0 ? 'delete' : 'count'

    const census = await readCheapCensus(client, settingsRows[0]?.delete_enabled === true)

    let stoppedOn: RawRetentionReport['stopped_on'] = null
    const pointer: RawPointerScanTally = {
      pages: 0,
      rows: 0,
      expired_rows: 0,
      snapshot_pinned_rows: 0,
      trust_pinned_rows: 0,
      eligible_rows: 0,
      eligible_bytes: 0,
      pass_complete: false,
    }
    while (pointer.pages < maxScanPages && !pointer.pass_complete && now() < pointerDeadline) {
      let page: PointerPageResult
      try {
        const { rows } = await client.query<{ result: PointerPageResult }>(
          `SELECT arena.scan_raw_pointer_retention($1::integer, $2::integer) AS result`,
          [scanPageSize, retentionDays]
        )
        page = rows[0]?.result ?? {}
      } catch (error) {
        const sqlstate = scanStopSqlstate(error)
        if (sqlstate === null) throw error
        stoppedOn = { scan: 'pointer', sqlstate }
        break
      }
      pointer.pages += 1
      pointer.rows += asNumber(page.page_rows)
      pointer.expired_rows += asNumber(page.page_expired_rows)
      pointer.snapshot_pinned_rows += asNumber(page.page_snapshot_pinned_rows)
      pointer.trust_pinned_rows += asNumber(page.page_trust_pinned_rows)
      pointer.eligible_rows += asNumber(page.page_eligible_rows)
      pointer.eligible_bytes += asNumber(page.page_eligible_bytes)
      pointer.pass_complete = page.pass_complete === true
    }

    const scan: RawOrphanScanTally = {
      pages: 0,
      objects: 0,
      bytes: 0,
      orphans: 0,
      orphan_bytes: 0,
      enqueued: 0,
      pass_complete: false,
      skipped: null,
    }
    while (
      stoppedOn === null &&
      scan.pages < maxScanPages &&
      !scan.pass_complete &&
      !pastDeadline()
    ) {
      let page: ScanPageResult
      try {
        const { rows } = await client.query<{ result: ScanPageResult }>(
          `SELECT arena.scan_raw_storage_orphans($1::integer, $2::integer, $3::boolean) AS result`,
          [scanPageSize, retentionDays, mode === 'delete']
        )
        page = rows[0]?.result ?? {}
      } catch (error) {
        const sqlstate = scanStopSqlstate(error)
        if (sqlstate === null) throw error
        stoppedOn = { scan: 'orphan', sqlstate }
        break
      }
      if (page.skipped) {
        scan.skipped = page.skipped
        break
      }
      scan.pages += 1
      scan.objects += asNumber(page.page_objects)
      scan.bytes += asNumber(page.page_bytes)
      scan.orphans += asNumber(page.page_orphans)
      scan.orphan_bytes += asNumber(page.page_orphan_bytes)
      scan.enqueued += asNumber(page.enqueued)
      scan.pass_complete = page.pass_complete === true
    }

    if (stoppedOn !== null) {
      console.warn(
        `[raw-retention] ${stoppedOn.scan} scan page stopped on SQLSTATE ${stoppedOn.sqlstate}; ` +
          'run ended, cursor unchanged, next run resumes'
      )
    }

    const scansStoppedByDeadline = pastDeadline()
    gcStartedAt = now()
    const orphanRemoved =
      mode === 'delete' && stoppedOn === null
        ? await drainOrphanQueue(client, maxOrphanBatches, pastGcDeadline)
        : 0

    const { rows: passRows } = await client.query<{
      pointer_pass: Record<string, unknown> | null
      orphan_pass: Record<string, unknown> | null
      pointer_progress: Record<string, unknown> | null
      orphan_progress: Record<string, unknown> | null
    }>(RAW_PASS_PROGRESS_SQL)

    report = {
      contract: 'arena.raw-retention-run@1',
      mode,
      delete_blocked_by: blockedBy,
      census,
      pointer_scan: pointer,
      pointer_pass_progress: passRows[0]?.pointer_progress ?? null,
      last_completed_pointer_pass: passRows[0]?.pointer_pass ?? null,
      orphan_scan: scan,
      orphan_pass_progress: passRows[0]?.orphan_progress ?? null,
      last_completed_orphan_pass: passRows[0]?.orphan_pass ?? null,
      orphan_gc_removed: orphanRemoved,
      pointer_gc_removed: 0,
      pointer_gc_batches: 0,
      gc_elapsed_ms: 0,
      gc_stopped_by: null,
      stopped_by_deadline: scansStoppedByDeadline,
      stopped_on_timeout: stoppedOn !== null,
      stopped_on: stoppedOn,
    }
  } catch (error) {
    destroyClient = true
    throw error
  } finally {
    if (!destroyClient) {
      try {
        await client.query('RESET statement_timeout')
      } catch {
        destroyClient = true
      }
    }
    client.release(destroyClient)
  }

  // Extra pointer GC batches beyond the routine single batch: delete mode only.
  // Each call is bounded on its own (500 pointers, one Storage remove); the
  // loop stops on its own budget, its batch backstop, or the first empty call
  // (nothing left in scope, or another node holds the GC advisory lock).
  // Only a stopped POINTER scan skips them (that table is what they delete
  // from). An orphan-scan timeout is about storage.objects, a different
  // relation: it used to skip these too, and since the orphan scan's first
  // page times out on every run, the pointer backlog never drained (#941).
  if (report.mode === 'delete' && report.stopped_on?.scan !== 'pointer') {
    report.gc_stopped_by = 'drained'
    for (;;) {
      if (report.pointer_gc_batches >= maxPointerBatches) {
        report.gc_stopped_by = 'max_batches'
        break
      }
      if (pastGcDeadline()) {
        report.gc_stopped_by = 'deadline'
        break
      }
      const removed = await cleanupRawObjects(retentionDays)
      report.pointer_gc_batches += 1
      report.pointer_gc_removed += removed
      if (removed === 0) break
    }
  }
  if (Number.isFinite(gcStartedAt)) report.gc_elapsed_ms = now() - gcStartedAt
  return report
}
