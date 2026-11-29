/**
 * Driver for supabase/migrations/__tests__/derived-board-worker-evidence.pg17.sh:
 * runs the worker's own processDeriveBoards (real SQL, real publish
 * transaction, real arena.record_derived_leaderboard_evidence) against the
 * disposable PG17 cluster the script prepares (INGEST_DATABASE_URL).
 */
import type { Job } from 'bullmq'
import { closeIngestPool, getIngestPool } from '@/lib/ingest/db'
import { resetDerivedLeaderboardEvidenceRpcMissingReporter } from '@/lib/ingest/serving/publish'
import { processDeriveBoards } from '@/worker/src/ingest/processors/derive-boards'
import { createConsumedRegionContext } from '@/worker/src/ingest/consumed-region-context'
import type { TierJobData } from '@/worker/src/ingest/queues'

function check(label: string, condition: boolean, detail?: unknown): void {
  if (!condition) {
    // stderr directly: the driver captures console.error to assert on it.
    process.stderr.write(`FAIL: ${label} ${detail === undefined ? '' : JSON.stringify(detail)}\n`)
    process.exit(1)
  }
  console.log(`ok: ${label}`)
}

const context = createConsumedRegionContext('local', 'local')
function job(n: number, sourceSlug = 'okx_futures'): Job<TierJobData> {
  return {
    id: `repeat:derive:${sourceSlug}:${n}`,
    timestamp: 1_784_678_400_000 + n,
    data: { sourceSlug },
  } as unknown as Job<TierJobData>
}

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await getIngestPool().query(sql, params)
  return Object.values(rows[0] ?? {})[0] as T
}

async function main(): Promise<void> {
  const db = getIngestPool()
  const errors: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  }
  const logs: string[] = []
  const originalLog = console.log
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
    originalLog(...args)
  }
  try {
    // legacy: mexc_futures has no profile capture contract. Its board is the
    // pre-#616 one and the (deployed) RPC is never called for it.
    for (let n = 1; n <= 5; n += 1) {
      await db.query(`SELECT public.tier_b_stats($1, 30, $2, $3, 50, NULL)`, [
        1900 + n,
        200 - n,
        2000 - n,
      ])
    }
    const legacyRun = await processDeriveBoards(job(10, 'mexc_futures'), context)
    check(
      'a source with no contract publishes its legacy board',
      legacyRun.length === 1 &&
        legacyRun[0].timeframe === 30 &&
        legacyRun[0].actualCount === 5 &&
        legacyRun[0].passed &&
        legacyRun[0].evidence === 'unproven_legacy',
      { legacyRun, errors }
    )
    check(
      'it is logged once as unproven-legacy',
      logs.filter((line) =>
        line.includes(
          '[derive-boards] mexc_futures [30d]: unproven-legacy (no profile capture contract for roi)'
        )
      ).length === 1,
      logs
    )
    const legacyBoard = await db.query(
      `SELECT trader_id, headline_roi, headline_win_rate FROM arena.leaderboard_entries
        WHERE snapshot_id = $1 ORDER BY rank`,
      [legacyRun[0].snapshotId]
    )
    check(
      'the legacy board keeps today’s rows and headlines (win_rate as stored)',
      legacyBoard.rows.map((row) => Number(row.trader_id)).join(',') ===
        '1901,1902,1903,1904,1905' &&
        legacyBoard.rows.every((row) => Number(row.headline_win_rate) === 50),
      legacyBoard.rows
    )
    check(
      'no evidence was recorded for the legacy board',
      (await scalar<number>(`SELECT count(*)::int FROM arena.derived_leaderboard_evidence`)) === 0
    )

    // 3419: a capture that will be older than the derived max age at board time.
    const staleSeq = await scalar<number>(`SELECT public.capture(34, 3419, 7, 81, 8100)`)
    await db.query(`SELECT public.tier_b_stats(3419, 7, 81, 8100, NULL, $1)`, [staleSeq])
    // Wait until it is 6 s old, then make the fresh captures and run with a
    // 3.6 s max age: the RPC and the worker must agree on the boundary.
    await db.query(
      `SELECT pg_sleep(GREATEST(0, 6 - EXTRACT(EPOCH FROM clock_timestamp() - recorded_started_at)))
         FROM arena.profile_acquisition_attempts WHERE attempt_seq = $1`,
      [staleSeq]
    )
    for (let n = 1; n <= 18; n += 1) {
      const trader = 3400 + n
      const roi = 100 - n + 0.125 // fractional, round-trips through the worker
      const pnl = 1000 * n
      const seq = await scalar<number>(`SELECT public.capture(34, $1, 7, $2, $3)`, [
        trader,
        roi,
        pnl,
      ])
      // 3402 also has a win_rate no contract attests.
      await db.query(`SELECT public.tier_b_stats($1, 7, $2, $3, $4, $5)`, [
        trader,
        roi,
        pnl,
        n === 2 ? 60 : null,
        seq,
      ])
    }
    // 3420: fresh stats with no evidence at all.
    await db.query(`SELECT public.tier_b_stats(3420, 7, 500, 5, NULL, NULL)`)
    await db.query(
      `UPDATE arena.sources SET meta = meta || '{"derived_stats_max_age_hours": "0.001"}'
        WHERE id = 34`
    )
    check(
      'the trigger kept the evidence pointer on the 18 fresh rows and 3419',
      (await scalar<number>(
        `SELECT count(*)::int FROM arena.trader_stats
          WHERE timeframe = 7 AND profile_evidence_metrics = ARRAY['pnl','roi']`
      )) === 19
    )

    // proven: 18 of 20 eligible rows are proven (90%) -> published and recorded.
    const first = await processDeriveBoards(job(1), context)
    check(
      'derive-boards publishes the 7D board with a recorded evidence chain',
      first.length === 1 &&
        first[0].timeframe === 7 &&
        first[0].actualCount === 18 &&
        first[0].passed &&
        first[0].evidence === 'recorded',
      { first, errors }
    )
    const snapshotId = first[0].snapshotId
    check(
      '30D (no stats) fails the proven coverage gate and keeps last good',
      errors.some((line) => line.includes('okx_futures 30d: proven=0/20')),
      errors
    )
    const recorded = await db.query(
      `SELECT evidence.cohort_snapshot_ids, evidence.sort_metric, evidence.eligible_count,
              (SELECT count(*)::int FROM arena.derived_leaderboard_entry_evidence AS entry
                WHERE entry.snapshot_id = evidence.snapshot_id) AS entries
         FROM arena.derived_leaderboard_evidence AS evidence
        WHERE evidence.snapshot_id = $1`,
      [snapshotId]
    )
    check(
      'the RPC recorded the cohort, sort metric and every entry',
      recorded.rows.length === 1 &&
        recorded.rows[0].cohort_snapshot_ids.map(Number).join(',') === '1001' &&
        recorded.rows[0].sort_metric === 'roi' &&
        recorded.rows[0].eligible_count === 20 &&
        recorded.rows[0].entries === 18,
      recorded.rows
    )
    const board = await db.query(
      `SELECT trader_id, rank, headline_roi, headline_pnl, headline_win_rate
         FROM arena.leaderboard_entries WHERE snapshot_id = $1 ORDER BY rank`,
      [snapshotId]
    )
    const traders = board.rows.map((row) => Number(row.trader_id))
    check(
      'only proven rows are ranked: the stale capture and the unproven row are absent',
      !traders.includes(3419) && !traders.includes(3420) && traders.length === 18,
      traders
    )
    check(
      'the board is ranked by roi with the captured values',
      traders.join(',') === Array.from({ length: 18 }, (_, i) => 3401 + i).join(',') &&
        Number(board.rows[0].headline_roi) === 99.125 &&
        Number(board.rows[0].headline_pnl) === 1000,
      board.rows.slice(0, 2)
    )
    check(
      'win_rate is published NULL (3402 had an unattested 60)',
      board.rows.every((row) => row.headline_win_rate === null),
      board.rows[1]
    )

    // rollback: the cohort is no longer trust-bound -> RPC refuses, nothing kept.
    await db.query(
      `UPDATE arena.sources SET meta = meta - 'derived_stats_max_age_hours' WHERE id = 34`
    )
    await db.query(`DELETE FROM arena.metric_trust_runs`)
    const snapshotsBefore = await scalar<number>(
      `SELECT count(*)::int FROM arena.leaderboard_snapshots WHERE is_derived`
    )
    errors.length = 0
    const second = await processDeriveBoards(job(2), context)
    check('an RPC refusal publishes nothing', second.length === 0, second)
    check(
      'the refusal is logged with the RPC message',
      errors.some(
        (line) =>
          line.includes('P0 evidence refused okx_futures 7d') &&
          line.includes('cohort snapshot(s) 1001 are not trust-bound') &&
          line.includes('rolled back, keeping last good')
      ),
      errors
    )
    check(
      'the whole derived publication rolled back (no new snapshot, entries or evidence)',
      (await scalar<number>(
        `SELECT count(*)::int FROM arena.leaderboard_snapshots WHERE is_derived`
      )) === snapshotsBefore &&
        (await scalar<number>(`SELECT count(*)::int FROM arena.derived_leaderboard_evidence`)) ===
          1 &&
        (await scalar<number>(
          `SELECT count(DISTINCT snapshot_id)::int FROM arena.leaderboard_entries
            WHERE timeframe = 7 AND snapshot_id IN (SELECT id FROM arena.leaderboard_snapshots WHERE is_derived AND source_id = 34)`
        )) === 1
    )

    // fallback: the RPC is not deployed -> the pre-#616 board, no evidence.
    await db.query(
      `DROP FUNCTION arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb)`
    )
    resetDerivedLeaderboardEvidenceRpcMissingReporter()
    errors.length = 0
    const third = await processDeriveBoards(job(3), context)
    check(
      'without the RPC the board is published exactly as before',
      third.length === 1 &&
        third[0].timeframe === 7 &&
        third[0].actualCount === 20 &&
        third[0].evidence === 'rpc_missing',
      third
    )
    check(
      'the missing RPC is reported once',
      errors.filter((line) => line.includes('is not deployed')).length === 1,
      errors
    )
    const legacy = await db.query(
      `SELECT headline_win_rate FROM arena.leaderboard_entries
        WHERE snapshot_id = $1 AND trader_id = 3402`,
      [third[0].snapshotId]
    )
    check(
      'the legacy board keeps today’s headlines (unattested win_rate included)',
      Number(legacy.rows[0]?.headline_win_rate) === 60,
      legacy.rows
    )
  } finally {
    console.error = originalError
    console.log = originalLog
    await closeIngestPool()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
