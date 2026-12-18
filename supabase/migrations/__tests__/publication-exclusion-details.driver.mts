/**
 * PG17 driver for publication-exclusion-details.pg17.sh (#1638).
 *
 * Runs the real recorder (createPublicationExclusionDetailRecorder over
 * pgRankPublicationDatabase) against the isolated test cluster named by
 * PGHOST/PGPORT: three excluded rows, then a capped generation. Prints every
 * recorder log line as "log <text>" and "DRIVER DONE" at the end. Never reads
 * application credentials.
 */
import { Pool } from 'pg'

import {
  createPublicationExclusionDetailRecorder,
  type PublicationExclusionDetail,
} from '@/lib/rankings/publication/publication-exclusion-details'
import { pgRankPublicationDatabase } from '@/lib/rankings/publication/publish-season'

const pool = new Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT),
  user: 'postgres',
  database: 'postgres',
  max: 1,
})
const database = pgRankPublicationDatabase(async () => {
  const client = await pool.connect()
  return {
    query: (text: string, values?: readonly unknown[]) =>
      client.query(text, values ? [...values] : undefined),
    release: (destroy?: boolean) => client.release(destroy),
  }
})
const record = createPublicationExclusionDetailRecorder(
  database,
  (line) => process.stdout.write(`log ${line}\n`),
  { maxRowsPerGeneration: 3, insertBatch: 2 }
)
const detail = (
  id: string,
  reason: string,
  roi: number | null,
  pnl: number | null
): PublicationExclusionDetail => ({
  source: 'bybit',
  sourceTraderId: id,
  reason,
  rankBoard: 'usd',
  roi,
  pnl,
  values: { stage: 'scored', arena_score: Number.NaN, is_outlier: reason === 'outlier' },
})

try {
  await record({
    season: '90D',
    scoreCohortId: '11111111-1111-4111-8111-111111111111',
    generationSeq: 7,
    published: true,
    total: 3,
    details: [
      detail('Trader-A', 'outlier', 12000.5, -5),
      detail('trader-b\u0000', 'roi_out_of_range', Number.POSITIVE_INFINITY, 1e12),
      detail('trader-c', 'filtered_by_scorer', null, null),
    ],
  })
  await record({
    season: '7D',
    scoreCohortId: '22222222-2222-4222-8222-222222222222',
    generationSeq: null,
    published: false,
    total: 9,
    details: Array.from({ length: 5 }, (_, index) => detail(`capped-${index}`, 'outlier', 1, 1)),
  })
} catch (error) {
  process.stdout.write(`FAIL ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  await pool.end()
}
process.stdout.write('DRIVER DONE\n')
