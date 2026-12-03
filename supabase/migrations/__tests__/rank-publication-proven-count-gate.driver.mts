/**
 * PG17 driver for rank-publication-proven-count-gate.pg17.sh (#883).
 *
 * Reads the 90D bundle of the isolated test cluster named by PGHOST/PGPORT
 * and runs it through the real reader of the score worker
 * (parseSourcePublicationEvidence). Prints one "alias <source> <state>
 * <reasons>" line per source alias, "FAIL ..." when the reader refuses the
 * bundle and "DRIVER DONE" at the end. Never reads application credentials.
 */
import { Pool } from 'pg'

import { parseSourcePublicationEvidence } from '@/lib/rankings/publication/source-publication-evidence'

const pool = new Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT),
  user: 'postgres',
  database: 'postgres',
  max: 1,
})

try {
  const { rows } = await pool.query(
    `SELECT public.arena_score_inputs_publish_bundle_segment_json(
              '90D', 1000, 48, NULL, NULL, NULL, NULL) AS bundle`
  )
  const parsed = parseSourcePublicationEvidence(rows[0].bundle, {
    window: '90D',
    rankLimit: 1000,
    maxAgeHours: 48,
  })
  for (const alias of parsed.aliases) {
    process.stdout.write(
      `alias ${alias.source} ${alias.state} ${alias.denial_reasons.join(',') || '-'}\n`
    )
  }
} catch (error) {
  process.stdout.write(`FAIL ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  await pool.end()
}
process.stdout.write('DRIVER DONE\n')
