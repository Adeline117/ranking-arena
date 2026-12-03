/**
 * Daily refresh of the trader lifecycle labels (migration 20261130114537,
 * issue #736), run by the ingest worker's maintenance job (every 6h).
 *
 * Each batch is its own short transaction with a statement timeout; the run
 * stops at the time budget and the database cursor resumes the pass on the
 * next run. arena.refresh_trader_lifecycle_batch returns 'fresh' while the
 * last completed pass is younger than minPassHours, so a 6-hourly caller
 * refreshes once a day. Before the migration is applied the step reports
 * 'not_installed' and does nothing.
 */

export const TRADER_LIFECYCLE_BATCH_SIZE = 2000
export const TRADER_LIFECYCLE_MIN_PASS_HOURS = 20
export const TRADER_LIFECYCLE_BUDGET_MS = 60_000
export const TRADER_LIFECYCLE_STATEMENT_TIMEOUT_MS = 15_000

interface QueryResultLike<R> {
  rows: R[]
}
export interface LifecycleClient {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResultLike<R>>
  release(error?: Error | boolean): void
}
export interface LifecyclePool {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResultLike<R>>
  connect(): Promise<LifecycleClient>
}

export type TraderLifecycleRefreshReport =
  | { status: 'not_installed' }
  | {
      status: 'fresh' | 'busy' | 'completed' | 'budget_exhausted'
      batches: number
      processed: number
      changed: number
      cursor: number
      passCounts?: Record<string, number>
    }

interface BatchResult {
  status?: unknown
  processed?: unknown
  changed?: unknown
  cursor?: unknown
  pass_counts?: unknown
}

const count = (value: unknown) => (Number.isSafeInteger(value) ? (value as number) : 0)

export async function refreshTraderLifecycle(
  pool: LifecyclePool,
  options: {
    batchSize?: number
    minPassHours?: number
    budgetMs?: number
    statementTimeoutMs?: number
    now?: () => number
  } = {}
): Promise<TraderLifecycleRefreshReport> {
  const batchSize = options.batchSize ?? TRADER_LIFECYCLE_BATCH_SIZE
  const minPassHours = options.minPassHours ?? TRADER_LIFECYCLE_MIN_PASS_HOURS
  const budgetMs = options.budgetMs ?? TRADER_LIFECYCLE_BUDGET_MS
  const statementTimeoutMs = Math.trunc(
    options.statementTimeoutMs ?? TRADER_LIFECYCLE_STATEMENT_TIMEOUT_MS
  )
  const now = options.now ?? Date.now

  const probe = await pool.query<{ installed: boolean }>(
    `SELECT pg_catalog.to_regprocedure(
       'arena.refresh_trader_lifecycle_batch(integer,integer)'
     ) IS NOT NULL AS installed`
  )
  if (probe.rows[0]?.installed !== true) return { status: 'not_installed' }

  const startedAt = now()
  let batches = 0
  let processed = 0
  let changed = 0
  let cursor = 0
  while (true) {
    const client = await pool.connect()
    let result: BatchResult
    try {
      await client.query('BEGIN')
      await client.query(`SET LOCAL statement_timeout = ${statementTimeoutMs}`)
      const response = await client.query<{ result: BatchResult }>(
        'SELECT arena.refresh_trader_lifecycle_batch($1, $2) AS result',
        [batchSize, minPassHours]
      )
      await client.query('COMMIT')
      result = response.rows[0]?.result ?? {}
      client.release()
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release(error instanceof Error ? error : true)
      throw error
    }

    const status = result.status
    if (status === 'fresh' || status === 'busy') {
      return { status, batches, processed, changed, cursor }
    }
    if (status !== 'progress' && status !== 'completed') {
      throw new Error(`trader lifecycle refresh returned status ${String(status)}`)
    }
    batches += 1
    processed += count(result.processed)
    changed += count(result.changed)
    cursor = count(result.cursor)
    if (status === 'completed') {
      return {
        status: 'completed',
        batches,
        processed,
        changed,
        cursor,
        passCounts: (result.pass_counts ?? {}) as Record<string, number>,
      }
    }
    if (now() - startedAt >= budgetMs) {
      return { status: 'budget_exhausted', batches, processed, changed, cursor }
    }
  }
}

/**
 * SQL fragment for a worker crawl query over arena.traders aliased `alias`:
 * skips the crawl surface's archive candidates when TRADER_LIFECYCLE_FILTER
 * enables `crawl` and the label table exists; '' otherwise (no behaviour
 * change). Labels are fixed constants, never environment text.
 */
export async function crawlLifecycleExclusionSql(
  pool: Pick<LifecyclePool, 'query'>,
  alias: string,
  excluded: readonly string[]
): Promise<string> {
  if (excluded.length === 0) return ''
  if (!/^[a-z_][a-z0-9_]*$/.test(alias) || excluded.some((label) => !/^T[1-7]$/.test(label))) {
    throw new Error('invalid lifecycle exclusion arguments')
  }
  const table = await pool.query<{ present: boolean }>(
    `SELECT pg_catalog.to_regclass('arena.trader_lifecycle') IS NOT NULL AS present`
  )
  if (table.rows[0]?.present !== true) return ''
  const labels = excluded.map((label) => `'${label}'`).join(', ')
  return ` AND NOT EXISTS (SELECT 1 FROM arena.trader_lifecycle AS lifecycle_label
    WHERE lifecycle_label.trader_id = ${alias}.id AND lifecycle_label.lifecycle IN (${labels}))`
}
