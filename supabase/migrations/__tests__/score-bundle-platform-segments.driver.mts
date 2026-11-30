/**
 * PG17 driver for score-bundle-platform-segments.pg17.sh (#727).
 *
 * Runs the real segmented reader (lib/rankings/publication/
 * read-segmented-publication-bundle.ts) through the real
 * pgRankPublicationDatabase.readOnlySnapshot against the isolated test cluster
 * named by PGHOST/PGPORT, and compares it with the one-call columnar bundle
 * read in the same snapshot. Prints "ok: ..." lines, "FAIL ..." on a mismatch
 * and "DRIVER DONE" at the end. Never reads application credentials.
 */
import { Pool } from 'pg'

import { decodeColumnarScoreBundle } from '@/lib/rankings/publication/columnar-score-bundle'
import type { RankPublicationSqlExecutor } from '@/lib/rankings/publication/pg-rpc-client'
import { pgRankPublicationDatabase } from '@/lib/rankings/publication/publish-season'
import {
  readSegmentedPublicationBundle,
  SOURCE_PUBLICATION_SEGMENT_RPC,
} from '@/lib/rankings/publication/read-segmented-publication-bundle'

type Bundle = { scoreRows: unknown[]; physicalBoards: unknown[] }

const pool = new Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT),
  user: 'postgres',
  database: 'postgres',
  max: 3,
})

const connect = async () => {
  const client = await pool.connect()
  return {
    query: (text: string, values?: readonly unknown[]) =>
      client.query(text, values ? [...values] : undefined),
    release: (destroy?: boolean) => client.release(destroy),
  }
}
const database = pgRankPublicationDatabase(connect)

let failed = false
function check(label: string, condition: boolean, detail = ''): void {
  if (condition) {
    process.stdout.write(`ok: ${label}\n`)
  } else {
    failed = true
    process.stdout.write(`FAIL ${label}${detail ? `: ${detail}` : ''}\n`)
  }
}

async function wholeBundle(tx: RankPublicationSqlExecutor, window: string): Promise<Bundle> {
  const result = await tx.query<{ bundle: unknown }>(
    'SELECT public.arena_score_inputs_publish_bundle_columnar_json($1, 1000, 48) AS bundle',
    [window]
  )
  return decodeColumnarScoreBundle(result.rows[0].bundle) as Bundle
}

const boardKey = (board: unknown) => String((board as { registry_slug: string }).registry_slug)
function sameBundle(left: Bundle, right: Bundle): { rows: boolean; boards: boolean } {
  const sortBoards = (boards: unknown[]) =>
    JSON.stringify([...boards].sort((a, b) => (boardKey(a) < boardKey(b) ? -1 : 1)))
  return {
    rows: JSON.stringify(left.scoreRows) === JSON.stringify(right.scoreRows),
    boards:
      left.physicalBoards.length === right.physicalBoards.length &&
      sortBoards(left.physicalBoards) === sortBoards(right.physicalBoards),
  }
}

try {
  // 1. The reader's merged bundle is the one-call bundle of the same snapshot.
  for (const window of ['7D', '30D', '90D'] as const) {
    for (const rowBudget of [500, 3000]) {
      await database.readOnlySnapshot!(async (tx) => {
        const reference = await wholeBundle(tx, window)
        const read = await readSegmentedPublicationBundle(tx, window, { rowBudget })
        const same = sameBundle(read.bundle, reference)
        check(
          `reader ${window} budget ${rowBudget}: ${read.segments.length} segments give the one-call rows in order`,
          same.rows && reference.scoreRows.length > 0,
          `${read.bundle.scoreRows.length} vs ${reference.scoreRows.length}`
        )
        check(`reader ${window} budget ${rowBudget}: and exactly its physical boards`, same.boards)
        if (rowBudget === 500) {
          check(
            `reader ${window} budget 500: the large board is read in rank windows`,
            read.segments.some((segment) => segment.rankAfter !== null) &&
              read.segments.every((segment) => segment.expectedRows <= 500)
          )
        }
      })
    }
  }

  // 2. Writes committed by another connection between two segments are not
  // seen: the merged bundle stays the one-call bundle of the snapshot.
  let reference: Bundle | null = null
  let merged: Bundle | null = null
  let segmentCalls = 0
  let wroteBetween = false
  await database.readOnlySnapshot!(async (tx) => {
    reference = await wholeBundle(tx, '90D')
    const interleaved: RankPublicationSqlExecutor = {
      async query(text, values) {
        const result = await tx.query(text, values)
        if (text.includes(SOURCE_PUBLICATION_SEGMENT_RPC)) {
          segmentCalls += 1
          if (segmentCalls === 1) {
            const writer = await pool.connect()
            try {
              await writer.query(`
                -- A new passed board for alpha_futures (other traders, other ranks).
                SELECT fixture.board(90901, 1, 90, '1 minute', true, 120, 120);
                -- Changed trader_stats of a later platform.
                UPDATE arena.trader_stats SET roi = roi + 1, evidence_metrics = '{roi,pnl}'
                 WHERE trader_id BETWEEN 1200001 AND 1201200 AND timeframe = 90;
                -- A platform leaves serving, another arrives.
                UPDATE arena.sources SET status = 'inactive' WHERE slug = 'gateio';
                INSERT INTO arena.sources (id, slug, adapter_slug) VALUES (17, 'omega', 'omega');
                SELECT fixture.board(90917, 17, 90, '1 minute', true, 25, 25);
              `)
              wroteBetween = true
            } finally {
              writer.release()
            }
          }
        }
        return result
      },
    }
    merged = (await readSegmentedPublicationBundle(interleaved, '90D', { rowBudget: 500 })).bundle
  })
  const snapshotSame = sameBundle(merged!, reference!)
  check(
    `concurrency: another connection committed between segment 1 and segment 2 (${segmentCalls} segment calls)`,
    wroteBetween && segmentCalls > 2
  )
  check('concurrency: the merged rows are still those of the snapshot', snapshotSame.rows)
  check('concurrency: the merged boards are still those of the snapshot', snapshotSame.boards)
  const after = await database.readOnlySnapshot!((tx) => wholeBundle(tx, '90D'))
  const afterSame = sameBundle(after, reference!)
  check(
    'concurrency: a fresh read after the commit does see the writes (they were material)',
    !afterSame.rows && !afterSame.boards
  )
  const afterRead = await database.readOnlySnapshot!(async (tx) => {
    const whole = await wholeBundle(tx, '90D')
    const read = await readSegmentedPublicationBundle(tx, '90D', { rowBudget: 500 })
    return sameBundle(read.bundle, whole)
  })
  check(
    'concurrency: and a fresh segmented read equals the fresh one-call read',
    afterRead.rows && afterRead.boards
  )

  // 3. Outside a REPEATABLE READ READ ONLY snapshot the reader refuses.
  const outside = await database
    .transaction((tx) => readSegmentedPublicationBundle(tx, '90D'))
    .then(
      () => 'read',
      // By name: tsx may load the alias and the relative import as two module
      // instances, so instanceof is not reliable here.
      (error: unknown) =>
        error instanceof Error && error.name === 'SourcePublicationBundleReaderError'
          ? String((error as { code?: unknown }).code)
          : String(error)
    )
  check(
    'refuse: the reader refuses a READ COMMITTED transaction',
    outside === 'snapshot_required',
    outside
  )
} catch (error) {
  failed = true
  process.stdout.write(
    `FAIL driver threw: ${error instanceof Error ? error.stack : String(error)}\n`
  )
} finally {
  await pool.end()
}
if (!failed) process.stdout.write('DRIVER DONE\n')
