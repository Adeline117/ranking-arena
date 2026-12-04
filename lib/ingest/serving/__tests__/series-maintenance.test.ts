const mockPoolQuery = jest.fn()

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: jest.fn(() => ({ query: mockPoolQuery })),
  ingestClientConnect: jest.fn(),
}))

import { ingestClientConnect } from '@/lib/ingest/db'
import {
  TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP,
  TRUST_EVIDENCE_RETENTION_DELETE_ENV,
  TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP,
  TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY,
  ensurePartitions,
  nextTrustEvidenceRowCap,
  HISTORY_RETENTION_BLOCK_CAP_KEY,
  HISTORY_RETENTION_DEFAULT_BLOCK_CAP,
  HISTORY_RETENTION_LAST_RUN_KEY,
  HISTORY_RETENTION_MIN_BLOCK_CAP,
  HISTORY_RETENTION_MIN_INTERVAL_MS,
  HISTORY_RETENTION_PARTITIONS_SQL,
  HISTORY_RETENTION_STATEMENT_TIMEOUT,
  historyRetentionBatchSql,
  historyRetentionCursorKey,
  inTrustRetentionScoringWindow,
  nextHistoryRetentionBlockCap,
  pruneLongTailHistories,
  retainTrustEvidence,
} from '../series'

describe('position-history maintenance retirement', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('never creates a child under the retired arena.position_history parent', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [{ ensure_month_partitions: 1 }] })

    await expect(ensurePartitions()).resolves.toBe(5)

    expect(mockPoolQuery.mock.calls.map(([, values]) => values?.[0])).toEqual([
      'leaderboard_entries',
      'trader_series',
      'order_records',
      'transfer_history',
      'copier_records',
    ])
    expect(JSON.stringify(mockPoolQuery.mock.calls)).not.toContain('position_history')
  })

  function historyStore(initial: Record<string, string> = {}) {
    const values = new Map<string, string>(Object.entries(initial))
    return {
      values,
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: string) => values.set(key, value),
    }
  }

  /** A client whose partition list per table and batch results are scripted. */
  function historyClient(
    partitions: Record<string, Array<{ partition: string; blocks: string }>>,
    batch: (sql: string, params: unknown[]) => Promise<unknown> = async () => ({
      rows: [{ expired: 10, deleted: 4 }],
    })
  ) {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql === HISTORY_RETENTION_PARTITIONS_SQL) {
        return { rows: partitions[String(params?.[0])] ?? [] }
      }
      if (sql.includes('WITH candidate AS MATERIALIZED')) return batch(sql, params ?? [])
      return { rows: [] }
    })
    const release = jest.fn()
    jest.mocked(ingestClientConnect).mockResolvedValue({
      query,
      release,
    } as unknown as Awaited<ReturnType<typeof ingestClientConnect>>)
    return { query, release }
  }

  it('prunes each history table in block-range batches without touching position evidence', async () => {
    const store = historyStore()
    const { query, release } = historyClient({
      order_records: [{ partition: 'order_records_2026_04', blocks: '5000' }],
      transfer_history: [{ partition: 'transfer_history_2026_04', blocks: '10' }],
      copier_records: [],
    })

    const report = await pruneLongTailHistories(180, { stateStore: store, now: () => 1_000 })

    const batches = query.mock.calls.filter(([sql]) => String(sql).includes('WITH candidate'))
    // 5000 blocks at the default cap of 2048 → 3 batches; 10 blocks → 1 batch.
    expect(batches.map(([, params]) => params)).toEqual([
      [0, 2048, 180],
      [2048, 4096, 180],
      [4096, 6144, 180],
      [0, 2048, 180],
    ])
    expect(String(batches[0][0])).toContain('arena."order_records_2026_04"')
    expect(String(batches[3][0])).toContain('arena."transfer_history_2026_04"')
    expect(report).toMatchObject({
      status: 'complete',
      deleted: 16,
      expired_scanned: 40,
      batches: 4,
    })
    // Every batch is its own short transaction with both timeouts.
    const statements = query.mock.calls.map(([sql]) => String(sql))
    expect(statements.filter((s) => s === 'BEGIN')).toHaveLength(4)
    expect(statements.filter((s) => s === 'COMMIT')).toHaveLength(4)
    expect(statements).toContain(
      `SET LOCAL statement_timeout = '${HISTORY_RETENTION_STATEMENT_TIMEOUT}'`
    )
    expect(statements).toContain("SET LOCAL lock_timeout = '5s'")
    expect(statements.join('\n')).not.toContain('position_history')
    // Completed passes clear their cursors; the run start is recorded.
    expect(store.values.get(historyRetentionCursorKey('order_records'))).toBe('')
    expect(store.values.get(HISTORY_RETENTION_LAST_RUN_KEY)).toBe('1000')
    expect(release).toHaveBeenCalledWith(false)
  })

  it('checks the ranked exemption only for the batch traders, through the trader index', () => {
    const sql = historyRetentionBatchSql('order_records_2026_04')
    expect(sql).toContain("e.timeframe = ANY ('{7,30,90}'::smallint[])")
    expect(sql).toContain("e.scraped_at > pg_catalog.now() - interval '30 days'")
    expect(sql).toContain('FROM candidate AS c')
    expect(sql).not.toMatch(/DELETE FROM arena\.order_records\b/)
    expect(() => historyRetentionBatchSql('order_records; DROP TABLE x')).toThrow(
      /refusing partition/
    )
  })

  it('skips a run that starts within five hours of the previous run start', async () => {
    const lastRun = 10_000
    const store = historyStore({ [HISTORY_RETENTION_LAST_RUN_KEY]: String(lastRun) })
    const { query } = historyClient({})

    const report = await pruneLongTailHistories(180, {
      stateStore: store,
      now: () => lastRun + HISTORY_RETENTION_MIN_INTERVAL_MS - 1,
    })

    expect(report.status).toBe('skipped_recent_run')
    expect(query).not.toHaveBeenCalled()
    expect(ingestClientConnect).not.toHaveBeenCalled()
  })

  it('rolls a timed-out batch back, halves the block cap and resumes there next run', async () => {
    const store = historyStore()
    const timeout = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    })
    let calls = 0
    const { query } = historyClient(
      { order_records: [{ partition: 'order_records_2026_04', blocks: '9000' }] },
      async () => {
        calls += 1
        if (calls === 2) throw timeout
        return { rows: [{ expired: 5, deleted: 5 }] }
      }
    )

    const report = await pruneLongTailHistories(180, { stateStore: store, now: () => 0 })

    expect(report).toMatchObject({
      status: 'batch_timeout',
      deleted: 5,
      next_block_cap: HISTORY_RETENTION_DEFAULT_BLOCK_CAP / 2,
    })
    expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK')
    expect(store.values.get(HISTORY_RETENTION_BLOCK_CAP_KEY)).toBe(
      String(HISTORY_RETENTION_DEFAULT_BLOCK_CAP / 2)
    )
    expect(JSON.parse(store.values.get(historyRetentionCursorKey('order_records'))!)).toEqual({
      partition: 'order_records_2026_04',
      block: 2048,
    })
    expect(nextHistoryRetentionBlockCap(HISTORY_RETENTION_MIN_BLOCK_CAP, true)).toBe(
      HISTORY_RETENTION_MIN_BLOCK_CAP
    )
  })

  it('stops at the run budget and continues from the saved cursor', async () => {
    const store = historyStore()
    let clock = 0
    historyClient(
      { order_records: [{ partition: 'order_records_2026_04', blocks: '9000' }] },
      async () => {
        clock += 400
        return { rows: [{ expired: 1, deleted: 1 }] }
      }
    )

    const first = await pruneLongTailHistories(180, {
      stateStore: store,
      now: () => clock,
      budgetMs: 1_000,
    })
    expect(first).toMatchObject({ status: 'budget_exhausted', batches: 3 })
    expect(JSON.parse(store.values.get(historyRetentionCursorKey('order_records'))!)).toEqual({
      partition: 'order_records_2026_04',
      block: 6144,
    })

    // The next scheduled run (past the 5-hour guard) resumes at block 6144.
    store.values.delete(HISTORY_RETENTION_LAST_RUN_KEY)
    const { query } = historyClient(
      { order_records: [{ partition: 'order_records_2026_04', blocks: '9000' }] },
      async () => ({ rows: [{ expired: 1, deleted: 1 }] })
    )
    await pruneLongTailHistories(180, { stateStore: store, now: () => 0 })
    const resumed = query.mock.calls.filter(([sql]) => String(sql).includes('WITH candidate'))
    expect(resumed[0][1]).toEqual([6144, 8192, 180])
  })
})

describe('trust evidence retention entrypoint', () => {
  const clientQuery = jest.fn()
  const release = jest.fn()

  function memoryStore(initial?: string) {
    const values = new Map<string, string>()
    if (initial !== undefined) values.set(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY, initial)
    return {
      values,
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: string) => values.set(key, value),
    }
  }

  function fakeClient(
    installed: boolean,
    deleteEnabled: boolean,
    retain: (params: unknown[]) => Promise<unknown> = async () => ({
      rows: [{ result: { mode: 'count', would_delete: { rows_in_scope: 2 } } }],
    })
  ) {
    clientQuery.mockReset().mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('to_regprocedure')) return { rows: [{ present: installed }] }
      if (sql.includes('SELECT delete_enabled')) {
        return { rows: [{ delete_enabled: deleteEnabled }] }
      }
      if (sql.includes('retain_trust_evidence($1')) return retain(params ?? [])
      return { rows: [] }
    })
    release.mockReset()
    jest.mocked(ingestClientConnect).mockResolvedValue({
      query: clientQuery,
      release,
    } as unknown as Awaited<ReturnType<typeof ingestClientConnect>>)
  }

  const retentionCalls = () =>
    clientQuery.mock.calls.filter(([sql]) => String(sql).includes('retain_trust_evidence($1'))
  const timeout = () =>
    Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    })

  it('is a no-op before the migration is installed', async () => {
    fakeClient(false, false)
    await expect(retainTrustEvidence({ env: {}, rowCapStore: memoryStore() })).resolves.toBe(
      'not_installed'
    )
    expect(retentionCalls()).toHaveLength(0)
  })

  it('counts only by default, inside a bounded transaction, without touching the row cap', async () => {
    fakeClient(true, true)
    const store = memoryStore()
    const report = await retainTrustEvidence({ env: {}, rowCapStore: store })
    expect(report).toEqual({
      mode: 'count',
      delete_blocked_by: ['env'],
      row_cap: TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP,
      next_row_cap: TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP,
      result: { mode: 'count', would_delete: { rows_in_scope: 2 } },
      run: {
        batches: 1,
        deleted_rows: 0,
        deleted: {},
        elapsed_ms: expect.any(Number),
        stop_reason: 'count_only',
        backlog_eligible_snapshots: null,
        backlog_in_progress_purges: null,
      },
    })
    expect(retentionCalls()).toHaveLength(1)
    expect(retentionCalls()[0][1]).toEqual([false, TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP])
    expect(store.values.size).toBe(0)
    const sql = clientQuery.mock.calls.map(([statement]) => String(statement))
    expect(sql).toEqual(
      expect.arrayContaining([
        'BEGIN',
        "SET LOCAL statement_timeout = '180s'",
        "SET LOCAL lock_timeout = '5s'",
        'COMMIT',
      ])
    )
  })

  it('stays count-only when only the env key is on', async () => {
    fakeClient(true, false)
    const report = await retainTrustEvidence({
      env: { [TRUST_EVIDENCE_RETENTION_DELETE_ENV]: '1' },
      rowCapStore: memoryStore(),
    })
    expect(report).toMatchObject({ mode: 'count', delete_blocked_by: ['db_switch'] })
    expect(retentionCalls()[0][1][0]).toBe(false)
  })

  it('requests delete mode only when both keys are on', async () => {
    fakeClient(true, true)
    const report = await retainTrustEvidence({
      env: { [TRUST_EVIDENCE_RETENTION_DELETE_ENV]: '1' },
      rowCapStore: memoryStore(),
    })
    expect(report).toMatchObject({ mode: 'delete', delete_blocked_by: [] })
    expect(retentionCalls()[0][1][0]).toBe(true)
  })

  it('halves the row cap after a timed-out batch and keeps shrinking until a batch fits', async () => {
    const store = memoryStore()
    const env = { [TRUST_EVIDENCE_RETENTION_DELETE_ENV]: '1' }
    const attempted: number[] = []
    // Batches above 20,000 rows time out (one huge snapshot); smaller ones fit.
    fakeClient(true, true, async (params) => {
      const cap = params[1] as number
      attempted.push(cap)
      if (cap > 20_000) throw timeout()
      return { rows: [{ result: { mode: 'delete', deleted: { rows: cap } } }] }
    })

    for (let run = 0; run < 3; run += 1) {
      await expect(retainTrustEvidence({ env, rowCapStore: store })).rejects.toThrow(
        /timed out and rolled back; next run uses/
      )
      const sql = clientQuery.mock.calls.map(([statement]) => String(statement))
      expect(sql).toContain('ROLLBACK')
      expect(sql).not.toContain('COMMIT')
    }
    const report = await retainTrustEvidence({ env, rowCapStore: store, maxBatches: 1 })
    expect(attempted).toEqual([100_000, 50_000, 25_000, 12_500])
    expect(report).toMatchObject({
      mode: 'delete',
      row_cap: 12_500,
      next_row_cap: 25_000,
      run: { batches: 1, deleted_rows: 12_500, stop_reason: 'max_batches' },
    })
    expect(store.values.get(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY)).toBe('25000')
  })

  it('never shrinks below the floor, and passes other errors through unchanged', async () => {
    expect(nextTrustEvidenceRowCap(1_500, true)).toBe(TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP)
    expect(nextTrustEvidenceRowCap(TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP, true)).toBe(
      TRUST_EVIDENCE_RETENTION_MIN_ROW_CAP
    )
    expect(nextTrustEvidenceRowCap(80_000, false)).toBe(TRUST_EVIDENCE_RETENTION_DEFAULT_ROW_CAP)

    const store = memoryStore('4000')
    fakeClient(true, true, async () => {
      throw Object.assign(new Error('switch is off'), { code: '55000' })
    })
    await expect(
      retainTrustEvidence({
        env: { [TRUST_EVIDENCE_RETENTION_DELETE_ENV]: '1' },
        rowCapStore: store,
      })
    ).rejects.toThrow('switch is off')
    expect(store.values.get(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY)).toBe('4000')
  })

  describe('several batches per run (#750)', () => {
    const env = { [TRUST_EVIDENCE_RETENTION_DELETE_ENV]: '1' }
    // 2026-12-03 03:30 UTC: outside the scoring window.
    const OUTSIDE_WINDOW = Date.UTC(2026, 11, 3, 3, 30)

    function deleteBatches(rowsPerBatch: Array<number | 'timeout'>) {
      const attempted: number[] = []
      fakeClient(true, true, async (params) => {
        const cap = params[1] as number
        attempted.push(cap)
        const next = rowsPerBatch.shift() ?? 0
        if (next === 'timeout') throw timeout()
        return {
          rows: [
            {
              result: {
                mode: 'delete',
                row_cap: cap,
                eligible_snapshots_total: 900 - attempted.length,
                in_progress_purges: 1,
                deleted: {
                  rows: Math.min(next, cap),
                  metric_trust_observations: Math.min(next, cap) - 10,
                  leaderboard_entries: 10,
                },
              },
            },
          ],
        }
      })
      return attempted
    }

    it('repeats bounded batches until one deletes less than its cap, and sums the run', async () => {
      const attempted = deleteBatches([100_000, 100_000, 100_000, 4_000])
      const sleep = jest.fn(async () => undefined)
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => OUTSIDE_WINDOW,
        sleep,
      })
      expect(attempted).toEqual([100_000, 100_000, 100_000, 100_000])
      expect(report).toMatchObject({
        mode: 'delete',
        run: {
          batches: 4,
          deleted_rows: 304_000,
          deleted: { rows: 304_000, metric_trust_observations: 303_960, leaderboard_entries: 40 },
          stop_reason: 'drained',
          backlog_eligible_snapshots: 896,
          backlog_in_progress_purges: 1,
        },
      })
      // One transaction per batch, each with its own timeouts.
      const sql = clientQuery.mock.calls.map(([statement]) => String(statement))
      expect(sql.filter((s) => s === 'BEGIN')).toHaveLength(4)
      expect(sql.filter((s) => s === 'COMMIT')).toHaveLength(4)
      expect(sql.filter((s) => s === "SET LOCAL statement_timeout = '180s'")).toHaveLength(4)
      expect(sql.filter((s) => s === "SET LOCAL lock_timeout = '5s'")).toHaveLength(4)
      expect(sleep).toHaveBeenCalledTimes(3)
    })

    it('stops at the run budget', async () => {
      deleteBatches(Array(50).fill(100_000))
      let clock = OUTSIDE_WINDOW
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => clock,
        sleep: async () => {
          clock += 5 * 60_000
        },
        budgetMs: 20 * 60_000,
      })
      expect(report).toMatchObject({
        run: { batches: 5, deleted_rows: 500_000, stop_reason: 'run_budget' },
      })
    })

    it('stops at the batch backstop when the clock does not move', async () => {
      deleteBatches(Array(250).fill(100_000))
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => OUTSIDE_WINDOW,
        sleep: async () => undefined,
      })
      expect(report).toMatchObject({
        run: { batches: 200, deleted_rows: 20_000_000, stop_reason: 'max_batches' },
      })
    })

    it('always runs the first batch, but starts no extra batch inside the scoring window', async () => {
      const attempted = deleteBatches([100_000, 100_000])
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => Date.UTC(2026, 11, 3, 4, 5),
        sleep: async () => undefined,
      })
      expect(attempted).toHaveLength(1)
      expect(report).toMatchObject({ run: { batches: 1, stop_reason: 'scoring_window' } })
      expect(inTrustRetentionScoringWindow(new Date(Date.UTC(2026, 11, 3, 4, 14)))).toBe(true)
      expect(inTrustRetentionScoringWindow(new Date(Date.UTC(2026, 11, 3, 4, 15)))).toBe(false)
      expect(inTrustRetentionScoringWindow(new Date(Date.UTC(2026, 11, 3, 5, 54)))).toBe(false)
      expect(inTrustRetentionScoringWindow(new Date(Date.UTC(2026, 11, 3, 5, 55)))).toBe(true)
    })

    it('ends the run (without failing) when a later batch times out, and halves the cap', async () => {
      const store = memoryStore()
      deleteBatches([100_000, 'timeout'])
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
      const report = await retainTrustEvidence({
        env,
        rowCapStore: store,
        now: () => OUTSIDE_WINDOW,
        sleep: async () => undefined,
      })
      warn.mockRestore()
      expect(report).toMatchObject({
        next_row_cap: 50_000,
        run: { batches: 1, deleted_rows: 100_000, stop_reason: 'batch_timeout' },
      })
      expect(store.values.get(TRUST_EVIDENCE_RETENTION_ROW_CAP_KEY)).toBe('50000')
      const sql = clientQuery.mock.calls.map(([statement]) => String(statement))
      expect(sql.filter((s) => s === 'COMMIT')).toHaveLength(1)
      expect(sql.filter((s) => s === 'ROLLBACK')).toHaveLength(1)
    })

    it('keeps going through tiny batches that hit the 200-candidate scan, not the row cap', async () => {
      // Eligible snapshots of one row each: a call starts 200 purges, deletes 200 rows.
      const started = [200, 200, 37]
      fakeClient(true, true, async () => {
        const purges = started.shift() ?? 0
        return {
          rows: [
            {
              result: {
                mode: 'delete',
                eligible_snapshots_total: 437,
                deleted: { rows: purges, snapshot_rows: purges, purges_started: purges },
              },
            },
          ],
        }
      })
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => OUTSIDE_WINDOW,
        sleep: async () => undefined,
      })
      expect(retentionCalls()).toHaveLength(3)
      expect(report).toMatchObject({
        run: { batches: 3, deleted_rows: 437, stop_reason: 'drained' },
      })
    })

    it('stops when another purge holds the database lock', async () => {
      fakeClient(true, true, async () => ({
        rows: [{ result: { mode: 'delete', skipped: 'concurrent_purge' } }],
      }))
      const report = await retainTrustEvidence({
        env,
        rowCapStore: memoryStore(),
        now: () => OUTSIDE_WINDOW,
      })
      expect(retentionCalls()).toHaveLength(1)
      expect(report).toMatchObject({
        run: { batches: 1, deleted_rows: 0, stop_reason: 'concurrent_purge' },
      })
    })
  })
})
