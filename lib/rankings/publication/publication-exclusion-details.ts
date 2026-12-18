/**
 * Publication exclusion details (#1638).
 *
 * The publisher counts the scored rows it leaves out per reason and source
 * (RankRowExclusionSummary) and logs the counts. This module keeps WHICH
 * traders were left out, and the values the rule read, in
 * arena.rank_publication_exclusions (20261217235440).
 *
 * It is a diagnostic record and must never cost a publication:
 *   - it runs after the publishing transaction has ended, on its own
 *     transactions, so it holds no publication lock and cannot roll one back;
 *   - every statement runs under a short statement and lock timeout;
 *   - the write is bounded three ways: rows per attempt, rows per insert
 *     statement, and rows per season per 24 hours;
 *   - any failure is logged and swallowed;
 *   - while the table is not installed it logs once per process and skips.
 *
 * Retention is a bounded delete in the same job (no trigger, no schedule).
 */
import type { RankPublicationSqlExecutor } from './pg-rpc-client'
import type { PublicationWindow } from './source-publication-evidence'

/** Rows kept per publication attempt; the rest is counted, not stored. */
export const PUBLICATION_EXCLUSION_MAX_ROWS_PER_GENERATION = 20_000
/** Rows per INSERT statement. */
export const PUBLICATION_EXCLUSION_INSERT_BATCH = 1_000
/**
 * Rows one season may add in 24 hours (three full attempts). A season that
 * excludes en masse on every run (12 runs a day, plus retries) would otherwise
 * add 240,000+ rows a day to a 2 GB instance; the exclusion alert already
 * pages that case, and the first attempts of the day carry the evidence.
 */
export const PUBLICATION_EXCLUSION_SEASON_DAILY_ROW_BUDGET = 60_000
export const PUBLICATION_EXCLUSION_RETENTION_DAYS = 14
/** Rows one retention pass deletes. */
export const PUBLICATION_EXCLUSION_RETENTION_DELETE_LIMIT = 5_000
export const PUBLICATION_EXCLUSION_STATEMENT_TIMEOUT = '10s'
export const PUBLICATION_EXCLUSION_LOCK_TIMEOUT = '2s'
/** The inserts of one attempt stop (and roll back) past this wall time. */
export const PUBLICATION_EXCLUSION_WRITE_DEADLINE_MS = 30_000
/**
 * Wall time of one whole sink call (details, marker, retention). Past it the
 * call returns, whatever is still running is abandoned (an open write rolls
 * back at its next step, within one statement timeout) and the remaining
 * steps are skipped: the job's result and heartbeat never wait longer.
 */
export const PUBLICATION_EXCLUSION_OVERALL_DEADLINE_MS = 45_000
/** reason of the single marker row of an attempt whose details were capped. */
export const PUBLICATION_EXCLUSION_TRUNCATED_REASON = 'details_truncated'

const MAX_SOURCE_LENGTH = 128
const MAX_TRADER_ID_LENGTH = 256
const MAX_RANK_BOARD_LENGTH = 64
const MAX_REASON_LENGTH = 64

export interface PublicationExclusionDetail {
  source: string
  sourceTraderId: string
  /** A RankRowExclusionReason. */
  reason: string
  /** null when the source has no board (a source outside the expected set). */
  rankBoard: string | null
  roi: number | null | undefined
  pnl: number | null | undefined
  /** The other values the rule read (kept small; stored as jsonb). */
  values: Record<string, unknown>
}

export interface PublicationExclusionGeneration {
  season: PublicationWindow
  scoreCohortId: string
  /** null when the attempt was refused before it claimed a generation. */
  generationSeq: number | null
  /** true = the cohort was sealed and committed. */
  published: boolean
  /** Excluded rows seen, including those beyond the collector's limit. */
  total: number
  details: readonly PublicationExclusionDetail[]
}

/** Never rejects: a failure is logged by the sink itself. */
export type PublicationExclusionDetailSink = (
  generation: PublicationExclusionGeneration
) => Promise<void>

/**
 * Collects excluded rows during one publication attempt. Memory is bounded:
 * beyond `limit` a row is only counted.
 */
export class PublicationExclusionCollector {
  private readonly rows: PublicationExclusionDetail[] = []
  private seen = 0
  /** Set by the publisher once the generation is claimed. */
  generationSeq: number | null = null

  constructor(private readonly limit: number = PUBLICATION_EXCLUSION_MAX_ROWS_PER_GENERATION) {}

  add(detail: PublicationExclusionDetail): void {
    this.seen += 1
    if (this.rows.length < this.limit) this.rows.push(detail)
  }

  get total(): number {
    return this.seen
  }

  get details(): readonly PublicationExclusionDetail[] {
    return this.rows
  }
}

/** The database capability the recorder needs (RankPublicationDatabase fits). */
export interface PublicationExclusionDatabase {
  transaction<T>(work: (tx: RankPublicationSqlExecutor) => Promise<T>): Promise<T>
}

export interface PublicationExclusionRecorderOptions {
  maxRowsPerGeneration?: number
  insertBatch?: number
  seasonDailyRowBudget?: number
  retentionDays?: number
  retentionDeleteLimit?: number
  writeDeadlineMs?: number
  overallDeadlineMs?: number
  now?: () => number
}

/**
 * The sink, plus an optional per-call log (the worker passes the current
 * job's log; "not installed" is still reported once per recorder).
 */
export type PublicationExclusionDetailRecorder = (
  generation: PublicationExclusionGeneration,
  log?: (message: string) => void
) => Promise<void>

const INSERT_SQL = `INSERT INTO arena.rank_publication_exclusions (
     season_id, score_cohort_id, generation_seq, published,
     rank_board, source, source_trader_id, reason, roi, pnl, details
   )
   SELECT $2, $3::uuid, $4::bigint, $5::boolean,
          input.rank_board, input.source, input.source_trader_id, input.reason,
          input.roi, input.pnl, COALESCE(input.details, '{}'::jsonb)
     FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS input(
            rank_board text, source text, source_trader_id text, reason text,
            roi numeric, pnl numeric, details jsonb
          )`

const TABLE_PROBE_SQL = `SELECT pg_catalog.to_regclass('arena.rank_publication_exclusions') IS NOT NULL AS available`

const BUDGET_SQL = `SELECT pg_catalog.count(*)::integer AS used
     FROM (
       SELECT 1
         FROM arena.rank_publication_exclusions AS recent
        WHERE recent.season_id = $1
          AND recent.created_at > pg_catalog.statement_timestamp() - interval '24 hours'
        LIMIT $2::integer
     ) AS bounded`

const RETENTION_SQL = `DELETE FROM arena.rank_publication_exclusions
    WHERE id IN (
      SELECT expired.id
        FROM arena.rank_publication_exclusions AS expired
       WHERE expired.created_at
             < pg_catalog.statement_timestamp() - pg_catalog.make_interval(days => $1::integer)
       ORDER BY expired.created_at
       LIMIT $2::integer
    )`

function isMissingRelation(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (Reflect.get(error, 'code') === '42P01' || Reflect.get(error, 'code') === '3F000')
  )
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** jsonb rejects U+0000 in text; the columns are length-checked. */
function fitText(value: string, maxLength: number): string {
  const cleaned = value.includes('\u0000') ? value.split('\u0000').join('') : value
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** JSON has no NaN/Infinity: keep a non-finite number as its text. */
function jsonSafe(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'string') return fitText(value, 256)
  if (typeof value === 'boolean' || value === null) return value
  return value === undefined ? null : fitText(String(value), 256)
}

interface InsertRow {
  rank_board: string | null
  source: string
  source_trader_id: string
  reason: string
  roi: number | null
  pnl: number | null
  details: Record<string, unknown>
}

/** One detail as a row the table accepts (finite numbers, bounded text). */
export function publicationExclusionInsertRow(detail: PublicationExclusionDetail): InsertRow {
  const details: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(detail.values)) {
    if (value !== undefined) details[key] = jsonSafe(value)
  }
  const roi = finiteOrNull(detail.roi)
  const pnl = finiteOrNull(detail.pnl)
  // A value that cannot be a numeric is kept as text so it is not lost.
  if (typeof detail.roi === 'number' && roi === null) details.roi_raw = String(detail.roi)
  if (typeof detail.pnl === 'number' && pnl === null) details.pnl_raw = String(detail.pnl)
  return {
    rank_board: detail.rankBoard === null ? null : fitText(detail.rankBoard, MAX_RANK_BOARD_LENGTH),
    // The columns refuse an empty string; an unusable identity is still a row.
    source: fitText(detail.source, MAX_SOURCE_LENGTH) || '(empty)',
    source_trader_id: fitText(detail.sourceTraderId, MAX_TRADER_ID_LENGTH) || '(empty)',
    reason: fitText(detail.reason, MAX_REASON_LENGTH) || '(empty)',
    roi,
    pnl,
    details,
  }
}

/**
 * Build the sink the publisher calls after its transaction ended. `log` gets
 * every outcome; nothing is thrown.
 */
export function createPublicationExclusionDetailRecorder(
  database: PublicationExclusionDatabase,
  defaultLog: (message: string) => void,
  options: PublicationExclusionRecorderOptions = {}
): PublicationExclusionDetailRecorder {
  const maxRows = options.maxRowsPerGeneration ?? PUBLICATION_EXCLUSION_MAX_ROWS_PER_GENERATION
  const insertBatch = options.insertBatch ?? PUBLICATION_EXCLUSION_INSERT_BATCH
  const dailyBudget = options.seasonDailyRowBudget ?? PUBLICATION_EXCLUSION_SEASON_DAILY_ROW_BUDGET
  const retentionDays = options.retentionDays ?? PUBLICATION_EXCLUSION_RETENTION_DAYS
  const retentionLimit =
    options.retentionDeleteLimit ?? PUBLICATION_EXCLUSION_RETENTION_DELETE_LIMIT
  const writeDeadlineMs = options.writeDeadlineMs ?? PUBLICATION_EXCLUSION_WRITE_DEADLINE_MS
  const overallDeadlineMs = options.overallDeadlineMs ?? PUBLICATION_EXCLUSION_OVERALL_DEADLINE_MS
  const now = options.now ?? Date.now
  let missingLogged = false

  const logMissingOnce = (season: string, log: (message: string) => void) => {
    if (missingLogged) return
    missingLogged = true
    log(
      `[${season}] exclusion details not recorded: arena.rank_publication_exclusions is not installed (20261217235440); skipping until it is (logged once)`
    )
  }

  const boundedTransaction = <T>(work: (tx: RankPublicationSqlExecutor) => Promise<T>) =>
    database.transaction(async (tx) => {
      await tx.query(`SET LOCAL statement_timeout = '${PUBLICATION_EXCLUSION_STATEMENT_TIMEOUT}'`)
      await tx.query(`SET LOCAL lock_timeout = '${PUBLICATION_EXCLUSION_LOCK_TIMEOUT}'`)
      return work(tx)
    })

  const tableInstalled = async (tx: RankPublicationSqlExecutor): Promise<boolean> => {
    const probe = await tx.query<{ available: boolean }>(TABLE_PROBE_SQL)
    return probe.rows[0]?.available === true
  }

  /** One call's work; `call.abandoned` is set when the overall deadline fired. */
  const run = async (
    generation: PublicationExclusionGeneration,
    log: (message: string) => void,
    call: { abandoned: boolean }
  ): Promise<void> => {
    const { season } = generation
    let installed = true

    // 1. The details of this attempt, all or nothing.
    try {
      await boundedTransaction(async (tx) => {
        if (!(await tableInstalled(tx))) {
          installed = false
          return
        }
        if (generation.total === 0) return
        const budget = await tx.query<{ used: number }>(BUDGET_SQL, [season, dailyBudget])
        const remaining = dailyBudget - Number(budget.rows[0]?.used ?? 0)
        if (remaining <= 0) {
          log(
            `[${season}] EXCLUSION DETAILS NOT RECORDED: the season already stored ${dailyBudget} rows in 24h (budget); ${generation.total} excluded row(s) of cohort ${generation.scoreCohortId} are only in the counts`
          )
          return
        }
        const kept = generation.details.slice(0, Math.min(maxRows, remaining))
        const header = [
          season,
          generation.scoreCohortId,
          generation.generationSeq,
          generation.published,
        ]
        let written = 0
        const startedAt = now()
        for (let offset = 0; offset < kept.length; offset += insertBatch) {
          if (call.abandoned) throw new Error('abandoned at the overall deadline')
          if (now() - startedAt > writeDeadlineMs) {
            throw new Error(
              `write passed ${writeDeadlineMs}ms after ${written} of ${kept.length} row(s); rolled back`
            )
          }
          const batch = kept.slice(offset, offset + insertBatch).map(publicationExclusionInsertRow)
          const result = await tx.query(INSERT_SQL, [JSON.stringify(batch), ...header])
          written += result.rowCount ?? 0
        }
        if (call.abandoned) throw new Error('abandoned at the overall deadline')
        const truncated = generation.total > kept.length
        if (truncated) {
          const marker: InsertRow = {
            rank_board: null,
            source: '*',
            source_trader_id: '*',
            reason: PUBLICATION_EXCLUSION_TRUNCATED_REASON,
            roi: null,
            pnl: null,
            details: { excluded_total: generation.total, recorded: kept.length },
          }
          await tx.query(INSERT_SQL, [JSON.stringify([marker]), ...header])
          log(
            `[${season}] EXCLUSION DETAILS TRUNCATED: recorded ${written} of ${generation.total} excluded row(s) of cohort ${generation.scoreCohortId} (limit ${Math.min(maxRows, remaining)})`
          )
        } else {
          log(
            `[${season}] exclusion details recorded: ${written} row(s) of cohort ${generation.scoreCohortId} (published=${generation.published})`
          )
        }
      })
    } catch (error) {
      if (isMissingRelation(error)) {
        installed = false
      } else {
        log(
          `[${season}] EXCLUSION DETAILS NOT RECORDED (publication unaffected): ${describe(error)}`
        )
      }
    }
    if (!installed) {
      logMissingOnce(season, log)
      return
    }
    if (call.abandoned) return

    // 2. Retention, bounded, on its own transaction so a slow delete never
    // undoes the details above.
    try {
      const deleted = await boundedTransaction(async (tx) => {
        const result = await tx.query(RETENTION_SQL, [retentionDays, retentionLimit])
        return result.rowCount ?? 0
      })
      if (deleted > 0) {
        log(
          `[${season}] exclusion details retention: deleted ${deleted} row(s) older than ${retentionDays} days`
        )
      }
    } catch (error) {
      if (isMissingRelation(error)) {
        logMissingOnce(season, log)
        return
      }
      log(
        `[${season}] exclusion details retention failed (publication unaffected): ${describe(error)}`
      )
    }
  }

  return async (generation, callLog) => {
    const call = { abandoned: false }
    const say = callLog ?? defaultLog
    // After the deadline the abandoned work must not write into a later job's log.
    const log = (message: string) => {
      if (!call.abandoned) say(message)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), overallDeadlineMs)
    })
    try {
      const outcome = await Promise.race([
        run(generation, log, call).then(
          () => 'done' as const,
          (error: unknown) => {
            log(
              `[${generation.season}] EXCLUSION DETAILS NOT RECORDED (publication unaffected): ${describe(error)}`
            )
            return 'done' as const
          }
        ),
        deadline,
      ])
      if (outcome === 'deadline') {
        call.abandoned = true
        say(
          `[${generation.season}] EXCLUSION DETAILS: gave up after ${overallDeadlineMs}ms; remaining steps (unfinished writes, retention) skipped for cohort ${generation.scoreCohortId} (publication unaffected)`
        )
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
