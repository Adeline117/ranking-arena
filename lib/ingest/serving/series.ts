/**
 * Time-series cost controls (spec §13.2): native daily granularity for the
 * trailing 90 days; older points roll up to weekly (last value per ISO
 * week) in arena.trader_series_weekly. Charts past 90d render from the
 * weekly rollup. Called by the worker maintenance job.
 *
 * WORKER-ONLY MODULE (direct PG).
 */

import type { QueryResultRow } from 'pg'

import { getIngestPool, ingestClientConnect } from '../db'
import { METRIC_TRUST_EVIDENCE_PRESENT_SQL } from '../raw'

export interface DownsampleResult {
  weeklyUpserted: number
  dailyDeleted: number
}

/** Roll up trader_series points older than `keepDays` into weekly. */
export async function downsampleOldSeries(keepDays = 90): Promise<DownsampleResult> {
  const client = await ingestClientConnect()
  try {
    await client.query('BEGIN')

    const upsert = await client.query(
      `INSERT INTO arena.trader_series_weekly
         (trader_id, timeframe, metric, week_start, value, currency)
       SELECT DISTINCT ON (trader_id, timeframe, metric, date_trunc('week', ts))
              trader_id, timeframe, metric,
              date_trunc('week', ts)::date AS week_start,
              value, currency
         FROM arena.trader_series
        WHERE ts < now() - ($1 || ' days')::interval
        ORDER BY trader_id, timeframe, metric, date_trunc('week', ts), ts DESC
       ON CONFLICT (trader_id, timeframe, metric, week_start)
       DO UPDATE SET value = EXCLUDED.value, currency = EXCLUDED.currency`,
      [keepDays]
    )

    const del = await client.query(
      `DELETE FROM arena.trader_series
        WHERE ts < now() - ($1 || ' days')::interval`,
      [keepDays]
    )

    await client.query('COMMIT')
    return {
      weeklyUpserted: upsert.rowCount ?? 0,
      dailyDeleted: del.rowCount ?? 0,
    }
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/** Months of future partitions kept on every partitioned arena table. */
export const PARTITION_MONTHS_AHEAD = 3

/**
 * Keep monthly partitions PARTITION_MONTHS_AHEAD months ahead on all
 * partitioned arena tables. Each table is attempted independently so one
 * failure (lock timeout, name collision) cannot block the others; failures
 * are aggregated and re-thrown so the maintenance step still reports them.
 */
export async function ensurePartitions(): Promise<number> {
  // position_history is intentionally absent. The fail-closed bridge retires
  // automatic mutation before the 040410 writer cutover; recreating a child
  // would reopen an unreviewed maintenance write path after that boundary.
  const tables = [
    'leaderboard_entries',
    'trader_series',
    'order_records',
    'transfer_history',
    'copier_records',
  ]
  let created = 0
  const failures: string[] = []
  for (const table of tables) {
    try {
      const { rows } = await getIngestPool().query<{ ensure_month_partitions: number }>(
        `SELECT arena.ensure_month_partitions($1, $2)`,
        [table, PARTITION_MONTHS_AHEAD]
      )
      created += rows[0]?.ensure_month_partitions ?? 0
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[ensurePartitions] ${table} failed: ${message}`)
      failures.push(`${table}: ${message}`)
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `ensurePartitions: ${failures.length}/${tables.length} tables failed (created ${created}): ${failures.join('; ')}`
    )
  }
  return created
}

/**
 * Snapshot-history downsampling: only the LATEST passed snapshot per
 * (source, TF) serves reads; older entries exist for rank-trend/churn,
 * which daily granularity fully covers. Keep all snapshots from the last
 * `keepAllDays`; beyond that keep one snapshot's entries per day (the
 * day's last passed crawl) and delete the rest — ~80% of entries volume
 * at 4-5 crawls/day.
 *
 * Only entries in [now - keepAllDays - lookbackDays, now - keepAllDays) are
 * examined: everything older was already examined by earlier runs (the step
 * runs every 6 h), and an entry that loses its trust pin later is deleted by
 * the trust evidence retention together with its snapshot. Without the lower
 * bound every run scanned every partition and all observations (production
 * 2026-11-29: 468 s and ~5.6M block reads per run, 0 rows deleted).
 * The 1-day default examines each entry 4 times (3 missed runs tolerated); the
 * first 3-day window examined it 12 times (production 2026-11-30 22:00Z:
 * 82.5 s, ~976k entries in the window, one observation probe per candidate).
 *
 * Two phases (#796). Phase 1 is a SELECT of the doomed primary keys: as a
 * SELECT the observation probe is an index-only scan (production 2026-12-01:
 * 0.7-0.9 s for ~320k candidates). Written as one DELETE, the planner adds a
 * row mark to the non-target observation relation for EvalPlanQual, which
 * forbids index-only scans and costs one random heap fetch per candidate
 * (52 s). Phase 2 deletes those keys in bounded batches and re-checks the
 * trust pin, so an observation recorded between the phases still pins its
 * entry (and the RESTRICT FK backs that up).
 *
 * Keys travel as text: scraped_at has microsecond precision a JS Date would
 * truncate, silently matching nothing.
 * $1 = keepAllDays, $2 = lookbackDays.
 */
export function snapshotEntryDownsampleSql(trustEvidencePresent: boolean): string {
  return `WITH keep AS (
       SELECT DISTINCT ON (source_id, timeframe, scraped_at::date) id
         FROM arena.leaderboard_snapshots
        WHERE count_check_passed
        ORDER BY source_id, timeframe, scraped_at::date, scraped_at DESC
     )
     SELECT e.scraped_at::text AS scraped_at,
            e.snapshot_id::text AS snapshot_id,
            e.trader_id::text AS trader_id
       FROM arena.leaderboard_entries e
      WHERE e.scraped_at < now() - ($1 || ' days')::interval
        AND e.scraped_at >= now() - ($1 || ' days')::interval - ($2 || ' days')::interval
        AND e.snapshot_id NOT IN (SELECT id FROM keep)${trustPinGuard(trustEvidencePresent)}`
}

/** Phase 2: $1 scraped_at[], $2 snapshot_id[], $3 trader_id[] (text, from phase 1). */
export function snapshotEntryDeleteByKeySql(trustEvidencePresent: boolean): string {
  return `DELETE FROM arena.leaderboard_entries e
      USING unnest($1::timestamptz[], $2::bigint[], $3::bigint[])
            AS doomed(scraped_at, snapshot_id, trader_id)
      WHERE e.scraped_at = doomed.scraped_at
        AND e.snapshot_id = doomed.snapshot_id
        AND e.trader_id = doomed.trader_id${trustPinGuard(trustEvidencePresent)}`
}

// Entries carrying metric-trust observations are evidence: deleting them
// used to CASCADE the observations away (now RESTRICT, 20261113*).
function trustPinGuard(trustEvidencePresent: boolean): string {
  return trustEvidencePresent
    ? `
        AND NOT EXISTS (
          SELECT 1 FROM arena.metric_trust_observations AS observation
           WHERE observation.snapshot_id = e.snapshot_id
             AND observation.trader_id = e.trader_id
             AND observation.snapshot_scraped_at = e.scraped_at
        )`
    : ''
}

export const SNAPSHOT_ENTRY_DELETE_BATCH = 5000

type DownsampleQuery = <R extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[]
) => Promise<{ rows: R[]; rowCount: number | null }>

interface DoomedEntryKey extends QueryResultRow {
  scraped_at: string
  snapshot_id: string
  trader_id: string
}

/** Both phases against any pg-style query function (the PG17 driver passes its own client). */
export async function runSnapshotEntryDownsample(
  query: DownsampleQuery,
  trustEvidencePresent: boolean,
  keepAllDays: number,
  lookbackDays: number
): Promise<number> {
  const { rows } = await query<DoomedEntryKey>(snapshotEntryDownsampleSql(trustEvidencePresent), [
    keepAllDays,
    lookbackDays,
  ])
  let deleted = 0
  for (let i = 0; i < rows.length; i += SNAPSHOT_ENTRY_DELETE_BATCH) {
    const batch = rows.slice(i, i + SNAPSHOT_ENTRY_DELETE_BATCH)
    const result = await query(snapshotEntryDeleteByKeySql(trustEvidencePresent), [
      batch.map((row) => row.scraped_at),
      batch.map((row) => row.snapshot_id),
      batch.map((row) => row.trader_id),
    ])
    deleted += result.rowCount ?? 0
  }
  return deleted
}

export async function downsampleSnapshotEntries(
  keepAllDays = 7,
  lookbackDays = 1
): Promise<number> {
  const pool = getIngestPool()
  const { rows } = await pool.query<{ present: boolean }>(METRIC_TRUST_EVIDENCE_PRESENT_SQL)
  return runSnapshotEntryDownsample(
    (sql, params) => pool.query(sql, params),
    rows[0]?.present === true,
    keepAllDays,
    lookbackDays
  )
}

/**
 * Snapshot retention (20261113110021): delete snapshots (and their entries)
 * older than `retentionDays`, never the latest passed board, a board a sealed
 * publication was built from, or a snapshot referenced by trust evidence or a
 * Tier-A receipt. Skips (returns a marker) until the migration is installed.
 */
export async function pruneLeaderboardSnapshots(
  retentionDays = 180,
  batchLimit = 5000
): Promise<{ deleted_snapshots: number; deleted_entries: number } | 'not_installed'> {
  const pool = getIngestPool()
  const { rows: installed } = await pool.query<{ present: boolean }>(
    `SELECT pg_catalog.to_regprocedure('arena.prune_leaderboard_snapshots(integer,integer)')
       IS NOT NULL AS present`
  )
  if (installed[0]?.present !== true) return 'not_installed'
  const { rows } = await pool.query<{
    result: { deleted_snapshots: number; deleted_entries: number }
  }>(`SELECT arena.prune_leaderboard_snapshots($1::integer, $2::integer) AS result`, [
    retentionDays,
    batchLimit,
  ])
  const result = rows[0]?.result
  if (!result) throw new Error('[retention] snapshot prune returned no result')
  return { deleted_snapshots: result.deleted_snapshots, deleted_entries: result.deleted_entries }
}

/** Worker env key for trust evidence retention deletes (second key: DB switch). */
export const TRUST_EVIDENCE_RETENTION_DELETE_ENV = 'INGEST_TRUST_EVIDENCE_RETENTION_DELETE'

export const TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP = 100_000
export const TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP = 1_000
export const TRUST_EVIDENCE_RETENTION_STATEMENT_TIMEOUT = '180s'
export const TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY = 'arena:ingest:trust-retention:row-cap'

/** Where the adaptive row cap survives between maintenance runs (Redis in the worker). */
export interface TrustEvidenceRowCapStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<unknown>
}

function memoryRowCapStore(): TrustEvidenceRowCapStore {
  const values = new Map<string, string>()
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => values.set(key, value),
  }
}
const processRowCapStore = memoryRowCapStore()

/**
 * Per-run throughput (#750): evidence grows ~4M rows/day, and one 100k batch
 * per 6-hour run deleted at most ~400k/day. A delete-mode run now repeats the
 * same bounded batch (one transaction each, same row cap, same timeouts)
 * until the in-scope backlog is drained or the run budget is spent. Each
 * batch's memory/WAL footprint is unchanged; only the number per run grows.
 * Keeping up needs ~1M rows per run (4 runs/day): 10 batches of <= 100k rows,
 * i.e. <= 2 min per batch inside a 20-minute budget.
 */
export const TRUST_EVIDENCE_RETENTION_RUN_BUDGET_MS = 20 * 60 * 1000
/**
 * Backstop on batches per run should the clock not move; the run budget is
 * what normally ends a run. Many eligible snapshots hold a single row (their
 * entries were downsampled long ago), and one call starts at most 200 new
 * purges, so such batches are tiny and need more than a 100k-row count.
 */
export const TRUST_EVIDENCE_RETENTION_MAX_BATCHES = 200
/** arena.retain_trust_evidence's per-call candidate scan (c_candidate_scan, 20261118135918). */
export const TRUST_EVIDENCE_RETENTION_CANDIDATES_PER_BATCH = 200
/** Pause between batches so autovacuum, the checkpointer and ingest writers get room. */
export const TRUST_EVIDENCE_RETENTION_BATCH_PAUSE_MS = 2_000

/**
 * The scoring window (even UTC hours :00-:14, odd hours :55-:59), the same
 * rule as scripts/maintenance/retention-delete-switches.sh. The first batch of
 * a run always runs (as before #750); extra batches are not started inside the
 * window, so a scheduler phase that lands in the window cannot starve the step.
 */
export function inTrustRetentionScoringWindow(at: Date): boolean {
  const hour = at.getUTCHours()
  const minute = at.getUTCMinutes()
  return hour % 2 === 0 ? minute < 15 : minute >= 55
}

export type TrustEvidenceRetentionStop =
  | 'count_only'
  | 'drained'
  | 'concurrent_purge'
  | 'run_budget'
  | 'max_batches'
  | 'scoring_window'
  | 'batch_timeout'

/** Run-level throughput and backlog: compare deleted_rows x 4 with daily growth. */
export interface TrustEvidenceRetentionRunSummary {
  batches: number
  deleted_rows: number
  /** Per-table sums of the batches' `deleted` counters. */
  deleted: Record<string, number>
  elapsed_ms: number
  stop_reason: TrustEvidenceRetentionStop
  /** Eligible snapshots still waiting after the last batch (null if unreported). */
  backlog_eligible_snapshots: number | null
  backlog_in_progress_purges: number | null
}

export interface TrustEvidenceRetentionReport {
  mode: 'count' | 'delete'
  delete_blocked_by: Array<'env' | 'db_switch'>
  row_cap: number
  next_row_cap: number
  /** The last batch's database result. */
  result: Record<string, unknown>
  run: TrustEvidenceRetentionRunSummary
}

/** statement_timeout (57014) or lock_timeout (55P03): the batch was too big or contended. */
function isBatchTimeout(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === '57014' || code === '55P03'
}

export function nextTrustEvidenceRowCap(current: number, timedOut: boolean): number {
  if (timedOut) return Math.max(TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP, Math.floor(current / 2))
  return Math.min(TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP, current * 2)
}

async function readRowCap(store: TrustEvidenceRowCapStore): Promise<number> {
  const raw = await store.get(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY)
  const stored = raw === null || raw.trim() === '' ? NaN : Number(raw)
  if (!Number.isSafeInteger(stored)) return TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP
  return Math.min(
    TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP,
    Math.max(TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP, stored)
  )
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Trust evidence retention (20261118135918). Count-only unless BOTH the
 * worker env INGEST_TRUST_EVIDENCE_RETENTION_DELETE=1 and the owner-only
 * arena.trust_evidence_retention_settings.delete_enabled are on.
 *
 * Each batch is one row-budgeted call inside its own transaction with a
 * 3-minute statement_timeout and 5s lock_timeout. A batch that times out
 * rolls back whole; the row cap is then halved (floor 1,000), and doubled
 * back (ceiling 100,000) after each success. The database resumes an
 * unfinished snapshot purge from its last committed batch and splits large
 * snapshots, so a smaller cap always makes progress instead of retrying the
 * same oversized batch.
 *
 * Delete mode repeats batches (#750) until a batch deletes less than its cap
 * (nothing left in scope), the database reports a concurrent purge, the run
 * budget or the batch backstop is reached, the scoring window opens, or a
 * batch times out. What may be deleted is decided only by the database
 * function and is unchanged. A timeout on the first batch fails the step (as
 * before); after a committed batch it ends the run with 'batch_timeout'.
 * `run` reports rows deleted, batches, elapsed time and the remaining backlog.
 * Skips (returns a marker) until installed.
 */
export async function retainTrustEvidence(
  options: {
    env?: Record<string, string | undefined>
    rowCapStore?: TrustEvidenceRowCapStore
    now?: () => number
    sleep?: (ms: number) => Promise<void>
    budgetMs?: number
    maxBatches?: number
  } = {}
): Promise<TrustEvidenceRetentionReport | 'not_installed'> {
  const env = options.env ?? process.env
  const store = options.rowCapStore ?? processRowCapStore
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const budgetMs = options.budgetMs ?? TRUST_EVIDENCE_RETENTION_RUN_BUDGET_MS
  const maxBatches = options.maxBatches ?? TRUST_EVIDENCE_RETENTION_MAX_BATCHES
  const startedAt = now()
  const client = await ingestClientConnect()
  let destroyClient = false
  try {
    const { rows: installed } = await client.query<{ present: boolean }>(
      `SELECT pg_catalog.to_regprocedure(
                'arena.retain_trust_evidence(boolean,integer,integer,integer,integer)'
              ) IS NOT NULL AS present`
    )
    if (installed[0]?.present !== true) return 'not_installed'

    const { rows: settings } = await client.query<{ delete_enabled: boolean }>(
      `SELECT delete_enabled FROM arena.trust_evidence_retention_settings WHERE singleton`
    )
    const blockedBy: Array<'env' | 'db_switch'> = []
    if (env[TRUST_EVIDENCE_RETENTION_DELETE_ENV] !== '1') blockedBy.push('env')
    if (settings[0]?.delete_enabled !== true) blockedBy.push('db_switch')
    const mode: 'count' | 'delete' = blockedBy.length === 0 ? 'delete' : 'count'
    const firstRowCap = await readRowCap(store)
    let rowCap = firstRowCap

    const run: TrustEvidenceRetentionRunSummary = {
      batches: 0,
      deleted_rows: 0,
      deleted: {},
      elapsed_ms: 0,
      stop_reason: mode === 'count' ? 'count_only' : 'drained',
      backlog_eligible_snapshots: null,
      backlog_in_progress_purges: null,
    }
    let result: Record<string, unknown> = {}

    for (;;) {
      const batchCap = rowCap
      let batchResult: Record<string, unknown>
      await client.query('BEGIN')
      try {
        // 3 minutes per batch. Never the migration's 30min (that is a SET
        // LOCAL of the migration transaction only): a long purge transaction
        // would hold back autovacuum and ingest writes. A timeout halves the cap.
        await client.query(
          `SET LOCAL statement_timeout = '${TRUST_EVIDENCE_RETENTION_STATEMENT_TIMEOUT}'`
        )
        await client.query(`SET LOCAL lock_timeout = '5s'`)
        const { rows } = await client.query<{ result: Record<string, unknown> }>(
          `SELECT arena.retain_trust_evidence($1::boolean, $2::integer) AS result`,
          [mode === 'delete', batchCap]
        )
        await client.query('COMMIT')
        const value = rows[0]?.result
        if (!value) throw new Error('[retention] trust evidence retention returned no result')
        batchResult = value
      } catch (error) {
        try {
          await client.query('ROLLBACK')
        } catch {
          destroyClient = true
        }
        if (!isBatchTimeout(error)) throw error
        rowCap = nextTrustEvidenceRowCap(batchCap, true)
        await store.set(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY, String(rowCap))
        const message =
          `[retention] trust evidence batch of ${batchCap} rows timed out and rolled back; ` +
          `next run uses ${rowCap}: ${error instanceof Error ? error.message : String(error)}`
        if (run.batches === 0) throw new Error(message)
        console.warn(message)
        run.stop_reason = 'batch_timeout'
        break
      }

      run.batches += 1
      result = batchResult
      run.backlog_eligible_snapshots = finiteOrNull(batchResult.eligible_snapshots_total)
      run.backlog_in_progress_purges = finiteOrNull(batchResult.in_progress_purges)
      if (mode === 'count') break
      if (batchResult.skipped === 'concurrent_purge') {
        run.stop_reason = 'concurrent_purge'
        break
      }
      const deleted = (batchResult.deleted ?? {}) as Record<string, unknown>
      for (const [key, value] of Object.entries(deleted)) {
        const amount = finiteOrNull(value)
        if (amount !== null) run.deleted[key] = (run.deleted[key] ?? 0) + amount
      }
      const batchRows = finiteOrNull(deleted.rows) ?? 0
      run.deleted_rows += batchRows

      rowCap = nextTrustEvidenceRowCap(batchCap, false)
      if (rowCap !== batchCap) {
        await store.set(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY, String(rowCap))
      }
      // A batch ends on its row budget or after starting
      // TRUST_EVIDENCE_RETENTION_CANDIDATES_PER_BATCH new purges (the
      // function's candidate scan). Below both, nothing more was in scope.
      const purgesStarted = finiteOrNull(deleted.purges_started) ?? 0
      if (batchRows < batchCap && purgesStarted < TRUST_EVIDENCE_RETENTION_CANDIDATES_PER_BATCH) {
        run.stop_reason = 'drained'
        break
      }
      if (run.batches >= maxBatches) {
        run.stop_reason = 'max_batches'
        break
      }
      if (now() - startedAt >= budgetMs) {
        run.stop_reason = 'run_budget'
        break
      }
      if (inTrustRetentionScoringWindow(new Date(now()))) {
        run.stop_reason = 'scoring_window'
        break
      }
      await sleep(TRUST_EVIDENCE_RETENTION_BATCH_PAUSE_MS)
    }

    // The maintenance job logs the whole report ([maintenance] {...}) per run.
    run.elapsed_ms = now() - startedAt
    return {
      mode,
      delete_blocked_by: blockedBy,
      row_cap: firstRowCap,
      next_row_cap: rowCap,
      result,
      run,
    }
  } finally {
    client.release(destroyClient)
  }
}

/** Long-tail history tables pruned to `retentionDays` (position_history is retired). */
export const HISTORY_RETENTION_TABLES = [
  'order_records',
  'transfer_history',
  'copier_records',
] as const
export type HistoryRetentionTable = (typeof HISTORY_RETENTION_TABLES)[number]

/** Heap blocks per batch (8 KiB each): adaptive, halved after a timeout. */
export const HISTORY_RETENTION_DEFAULT_BLOCK_CAP = 2_048
export const HISTORY_RETENTION_MIN_BLOCK_CAP = 64
export const HISTORY_RETENTION_STATEMENT_TIMEOUT = '60s'
export const HISTORY_RETENTION_LOCK_TIMEOUT = '5s'
/** Wall-clock budget of one run; an unfinished pass resumes at the next run. */
export const HISTORY_RETENTION_RUN_BUDGET_MS = 10 * 60 * 1000
/** A run within this window of the previous run start is skipped (crash-retry guard). */
export const HISTORY_RETENTION_MIN_INTERVAL_MS = 5 * 60 * 60 * 1000
export const HISTORY_RETENTION_BLOCK_CAP_KEY = 'arena:ingest:history-retention:block-cap'
export const HISTORY_RETENTION_LAST_RUN_KEY = 'arena:ingest:history-retention:last-run'
export const historyRetentionCursorKey = (table: HistoryRetentionTable) =>
  `arena:ingest:history-retention:cursor:${table}`

/**
 * Partitions of arena.$1 whose lower bound is older than the retention cutoff
 * ($2 days), oldest first, with their current size in heap blocks. A newer
 * partition can hold no expired row, so it is never read.
 */
export const HISTORY_RETENTION_PARTITIONS_SQL = `
SELECT bounded.partition, bounded.blocks
  FROM (
    SELECT child.relname AS partition,
           (pg_catalog.regexp_match(
              pg_catalog.pg_get_expr(child.relpartbound, child.oid),
              'FROM \\(''([^'']+)''\\)'
            ))[1]::timestamptz AS lower_bound,
           (pg_catalog.pg_relation_size(child.oid)
              / pg_catalog.current_setting('block_size')::bigint)::bigint AS blocks
      FROM pg_catalog.pg_inherits AS inh
      JOIN pg_catalog.pg_class AS parent ON parent.oid = inh.inhparent
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = parent.relnamespace
      JOIN pg_catalog.pg_class AS child ON child.oid = inh.inhrelid
     WHERE ns.nspname = 'arena' AND parent.relname = $1::text
  ) AS bounded
 WHERE bounded.lower_bound < pg_catalog.now() - pg_catalog.make_interval(days => $2::int)
 ORDER BY bounded.lower_bound, bounded.partition`

/**
 * One batch: rows of the heap block range [$1, $2) of one partition that are
 * older than $3 days, minus those of traders ranked in the last 30 days. The
 * ranked check runs only for this batch's traders, through
 * idx_arena_lb_entries_trader (trader_id, timeframe, scraped_at); timeframe is
 * constrained to 7/30/90 by CHECK, so the ANY() keeps the old semantics.
 */
export function historyRetentionBatchSql(partition: string): string {
  if (!/^[a-z0-9_]+$/.test(partition)) {
    throw new Error(`[retention] refusing partition name ${JSON.stringify(partition)}`)
  }
  return `
WITH candidate AS MATERIALIZED (
  SELECT h.ctid AS row_ctid, h.trader_id
    FROM arena."${partition}" AS h
   WHERE h.ctid >= pg_catalog.format('(%s,0)', $1::bigint)::tid
     AND h.ctid < pg_catalog.format('(%s,0)', $2::bigint)::tid
     AND h.ts < pg_catalog.now() - pg_catalog.make_interval(days => $3::int)
),
ranked AS MATERIALIZED (
  -- One index probe per distinct trader of the batch. The LATERAL ... LIMIT 1
  -- keeps the planner from turning this into a semi join that reads every
  -- entry of the last 30 days (the cost of the old statement).
  SELECT batch_trader.trader_id
    FROM (SELECT DISTINCT c.trader_id FROM candidate AS c) AS batch_trader
    CROSS JOIN LATERAL (
      SELECT 1
        FROM arena.leaderboard_entries AS e
       WHERE e.trader_id = batch_trader.trader_id
         AND e.timeframe = ANY ('{7,30,90}'::smallint[])
         AND e.scraped_at > pg_catalog.now() - interval '30 days'
       LIMIT 1
    ) AS recent_entry
),
gone AS (
  DELETE FROM arena."${partition}" AS h
   USING candidate AS c
   WHERE h.ctid = c.row_ctid
     AND NOT EXISTS (SELECT 1 FROM ranked AS r WHERE r.trader_id = c.trader_id)
  RETURNING 1
)
SELECT (SELECT pg_catalog.count(*) FROM candidate)::int AS expired,
       (SELECT pg_catalog.count(*) FROM gone)::int AS deleted`
}

export function nextHistoryRetentionBlockCap(current: number, timedOut: boolean): number {
  if (timedOut) return Math.max(HISTORY_RETENTION_MIN_BLOCK_CAP, Math.floor(current / 2))
  return Math.min(HISTORY_RETENTION_DEFAULT_BLOCK_CAP, current * 2)
}

async function readHistoryBlockCap(store: TrustEvidenceRowCapStore): Promise<number> {
  const raw = await store.get(HISTORY_RETENTION_BLOCK_CAP_KEY)
  const stored = raw === null || raw.trim() === '' ? NaN : Number(raw)
  if (!Number.isSafeInteger(stored)) return HISTORY_RETENTION_DEFAULT_BLOCK_CAP
  return Math.min(
    HISTORY_RETENTION_DEFAULT_BLOCK_CAP,
    Math.max(HISTORY_RETENTION_MIN_BLOCK_CAP, stored)
  )
}

interface HistoryCursor {
  partition: string
  block: number
}

async function readHistoryCursor(
  store: TrustEvidenceRowCapStore,
  table: HistoryRetentionTable
): Promise<HistoryCursor | null> {
  const raw = await store.get(historyRetentionCursorKey(table))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<HistoryCursor>
    if (typeof parsed.partition === 'string' && Number.isSafeInteger(parsed.block)) {
      return { partition: parsed.partition, block: Math.max(0, parsed.block as number) }
    }
  } catch {
    // A malformed cursor restarts the table's pass from its oldest partition.
  }
  return null
}

const processHistoryStateStore = memoryRowCapStore()

export interface HistoryRetentionReport {
  status: 'skipped_recent_run' | 'complete' | 'budget_exhausted' | 'batch_timeout'
  deleted: number
  expired_scanned: number
  batches: number
  block_cap: number
  next_block_cap: number
  last_run_started_at?: string
}

/**
 * History retention by tier (spec §13.5): long-tail traders keep a bounded
 * window; topN/ranked traders keep full history. "Ranked" = appeared in a
 * leaderboard entry within the last 30 days.
 *
 * Bounded (2026-11-30 incident, #685): the previous single DELETE per table
 * anti-joined the whole 60 GB leaderboard_entries for every expired row and
 * ran 89-145 s right before both production database restarts. Now:
 * - only partitions whose lower bound is past the cutoff are read, in heap
 *   block ranges (no sort, no LIMIT scan), one short transaction per batch
 *   with a 60 s statement_timeout and 5 s lock_timeout;
 * - a timed-out batch rolls back, halves the block cap (kept in Redis) and
 *   ends the run; a successful batch doubles it back up to the default;
 * - each table keeps its (partition, block) cursor, so an unfinished pass
 *   resumes at the next run; a run stops after a 10-minute budget;
 * - a run starting within 5 hours of the previous run start is skipped, so a
 *   job retried after a database restart does not run the purge again.
 */
export async function pruneLongTailHistories(
  retentionDays = 180,
  options: {
    stateStore?: TrustEvidenceRowCapStore
    now?: () => number
    budgetMs?: number
  } = {}
): Promise<HistoryRetentionReport> {
  const store = options.stateStore ?? processHistoryStateStore
  const now = options.now ?? Date.now
  const budgetMs = options.budgetMs ?? HISTORY_RETENTION_RUN_BUDGET_MS
  const startedAt = now()
  let blockCap = await readHistoryBlockCap(store)
  const report: HistoryRetentionReport = {
    status: 'complete',
    deleted: 0,
    expired_scanned: 0,
    batches: 0,
    block_cap: blockCap,
    next_block_cap: blockCap,
  }

  const lastRunRaw = await store.get(HISTORY_RETENTION_LAST_RUN_KEY)
  const lastRun = lastRunRaw === null ? NaN : Number(lastRunRaw)
  if (Number.isFinite(lastRun) && startedAt - lastRun < HISTORY_RETENTION_MIN_INTERVAL_MS) {
    return {
      ...report,
      status: 'skipped_recent_run',
      last_run_started_at: new Date(lastRun).toISOString(),
    }
  }
  // Recorded before any delete: a run that dies mid-way still blocks a retry.
  await store.set(HISTORY_RETENTION_LAST_RUN_KEY, String(startedAt))

  const client = await ingestClientConnect()
  let destroyClient = false
  try {
    for (const table of HISTORY_RETENTION_TABLES) {
      const { rows: partitions } = await client.query<{ partition: string; blocks: string }>(
        HISTORY_RETENTION_PARTITIONS_SQL,
        [table, retentionDays]
      )
      const cursor = await readHistoryCursor(store, table)
      let startIndex = 0
      let block = 0
      if (cursor) {
        const at = partitions.findIndex((p) => p.partition === cursor.partition)
        if (at >= 0) {
          startIndex = at
          block = cursor.block
        }
      }

      for (let i = startIndex; i < partitions.length; i += 1) {
        const { partition } = partitions[i]
        const blocks = Number(partitions[i].blocks)
        const sql = historyRetentionBatchSql(partition)
        if (i !== startIndex) block = 0
        while (block < blocks) {
          if (now() - startedAt >= budgetMs) {
            await store.set(historyRetentionCursorKey(table), JSON.stringify({ partition, block }))
            report.status = 'budget_exhausted'
            return report
          }
          const upper = block + blockCap
          await client.query('BEGIN')
          try {
            await client.query(
              `SET LOCAL statement_timeout = '${HISTORY_RETENTION_STATEMENT_TIMEOUT}'`
            )
            await client.query(`SET LOCAL lock_timeout = '${HISTORY_RETENTION_LOCK_TIMEOUT}'`)
            const { rows } = await client.query<{ expired: number; deleted: number }>(sql, [
              block,
              upper,
              retentionDays,
            ])
            await client.query('COMMIT')
            report.deleted += Number(rows[0]?.deleted ?? 0)
            report.expired_scanned += Number(rows[0]?.expired ?? 0)
            report.batches += 1
          } catch (error) {
            try {
              await client.query('ROLLBACK')
            } catch {
              destroyClient = true
            }
            if (isBatchTimeout(error)) {
              const next = nextHistoryRetentionBlockCap(blockCap, true)
              await store.set(HISTORY_RETENTION_BLOCK_CAP_KEY, String(next))
              await store.set(
                historyRetentionCursorKey(table),
                JSON.stringify({ partition, block })
              )
              report.next_block_cap = next
              report.status = 'batch_timeout'
              return report
            }
            throw error
          }
          block = upper
          const grown = nextHistoryRetentionBlockCap(blockCap, false)
          if (grown !== blockCap) {
            blockCap = grown
            await store.set(HISTORY_RETENTION_BLOCK_CAP_KEY, String(blockCap))
          }
          report.next_block_cap = blockCap
          await store.set(historyRetentionCursorKey(table), JSON.stringify({ partition, block }))
        }
      }
      // The table's pass is complete: the next run starts from its oldest partition.
      await store.set(historyRetentionCursorKey(table), '')
    }
    return report
  } finally {
    client.release(destroyClient)
  }
}
