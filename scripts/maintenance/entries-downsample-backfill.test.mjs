import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  countBlockSql,
  cursorIdentity,
  deleteBatchSql,
  inScoringWindow,
  isRetryableBatchError,
  loadCursor,
  msUntilWorkAllowed,
  nextBatchSize,
  parseArgs,
  timeBlocks,
  victimSnapshotsSql,
  MIN_BATCH,
  OPTIONAL_PIN_RELATIONS,
} from './entries-downsample-backfill.mjs'

const allPresent = Object.fromEntries(Object.keys(OPTIONAL_PIN_RELATIONS).map((key) => [key, true]))
const at = (iso) => new Date(iso)

test('scoring window: even hours :00-:14 and the last five minutes of odd hours', () => {
  assert.equal(inScoringWindow(at('2026-12-01T02:00:00Z')), true)
  assert.equal(inScoringWindow(at('2026-12-01T02:14:59Z')), true)
  assert.equal(inScoringWindow(at('2026-12-01T02:15:00Z')), false)
  assert.equal(inScoringWindow(at('2026-12-01T03:54:59Z')), false)
  assert.equal(inScoringWindow(at('2026-12-01T03:55:00Z')), true)
  assert.equal(inScoringWindow(at('2026-12-01T23:58:00Z')), true)
  assert.equal(msUntilWorkAllowed(at('2026-12-01T03:20:00Z')), 0)
  assert.equal(msUntilWorkAllowed(at('2026-12-01T02:10:00Z')), 5 * 60_000)
  assert.equal(msUntilWorkAllowed(at('2026-12-01T23:58:00Z')), 17 * 60_000)
})

test('batch size halves on a timeout (floor) and doubles back (ceiling)', () => {
  assert.equal(nextBatchSize(20_000, true, 20_000), 10_000)
  assert.equal(nextBatchSize(MIN_BATCH, true, 20_000), MIN_BATCH)
  assert.equal(nextBatchSize(10_000, false, 20_000), 20_000)
  assert.equal(nextBatchSize(20_000, false, 20_000), 20_000)
  assert.equal(isRetryableBatchError({ code: '57014' }), true)
  assert.equal(isRetryableBatchError({ code: '55P03' }), true)
  // A RESTRICT violation means the keep rule missed a reference: stop, never retry.
  assert.equal(isRetryableBatchError({ code: '23503' }), false)
})

test('time blocks are half-open, aligned and cover the range exactly', () => {
  const blocks = [...timeBlocks(at('2026-06-01T03:00:00Z'), at('2026-06-01T20:00:00Z'), 6)]
  assert.deepEqual(
    blocks.map(([start, end]) => [start.toISOString(), end.toISOString()]),
    [
      ['2026-06-01T03:00:00.000Z', '2026-06-01T06:00:00.000Z'],
      ['2026-06-01T06:00:00.000Z', '2026-06-01T12:00:00.000Z'],
      ['2026-06-01T12:00:00.000Z', '2026-06-01T18:00:00.000Z'],
      ['2026-06-01T18:00:00.000Z', '2026-06-01T20:00:00.000Z'],
    ]
  )
})

test('count mode is the default; delete is explicit; bounds are enforced', () => {
  const defaults = parseArgs([])
  assert.equal(defaults.delete, false)
  assert.equal(defaults.cursor, 'entries-downsample-backfill.count.cursor.json')
  assert.equal(parseArgs(['--delete']).cursor, 'entries-downsample-backfill.delete.cursor.json')
  assert.throws(() => parseArgs(['--batch', '100']), /between/)
  assert.throws(() => parseArgs(['--statement-timeout', '900']), /at most 300/)
  assert.throws(() => parseArgs(['--partition', 'trader_series_y2026m06']), /partition/)
  assert.throws(() => parseArgs(['--bogus']), /unknown option/)
})

test('a cursor written with other parameters is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'entries-backfill-'))
  try {
    const path = join(dir, 'cursor.json')
    const range = { from: at('2026-06-01T00:00:00Z'), to: at('2026-11-20T00:00:00Z') }
    const identity = cursorIdentity(parseArgs(['--delete']), range)
    writeFileSync(path, JSON.stringify({ identity }))
    assert.ok(loadCursor(path, identity))
    assert.throws(() => loadCursor(path, cursorIdentity(parseArgs([]), range)), /mode/)
    assert.throws(
      () => loadCursor(path, cursorIdentity(parseArgs(['--delete', '--block-hours', '3']), range)),
      /block_hours/
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every pin is in the keep rule when its relation exists', () => {
  const sql = victimSnapshotsSql(allPresent)
  for (const fragment of [
    "(later.scraped_at AT TIME ZONE 'UTC')::date = (block.scraped_at AT TIME ZONE 'UTC')::date",
    'arena.leaderboard_rank_publications',
    'public.leaderboard_source_freshness',
    'arena.leaderboard_rank_publication_source_evidence',
    'arena.leaderboard_rank_generation_publication_plan_sources',
    'arena.metric_trust_runs',
    'arena.metric_trust_observations',
    'arena.tier_a_execution_window_receipts',
    'arena.derived_leaderboard_evidence',
    'derived.cohort_snapshot_ids',
  ]) {
    assert.ok(sql.includes(fragment), `missing ${fragment}`)
  }
  const none = victimSnapshotsSql({})
  assert.ok(!none.includes('metric_trust'))
  assert.ok(none.includes('later.count_check_passed'))
})

test('delete batches are capped, block-bounded and skip observation-pinned entries', () => {
  const sql = deleteBatchSql('leaderboard_entries_y2026m06', allPresent)
  assert.match(sql, /LIMIT \$3/)
  assert.match(sql, /DELETE FROM arena\.leaderboard_entries_y2026m06 AS entry/)
  assert.match(sql, /entry\.scraped_at >= \$1 AND entry\.scraped_at < \$2/)
  assert.match(sql, /observation\.trader_id = entry\.trader_id/)
  assert.doesNotMatch(sql, /leaderboard_snapshots AS snapshot\s+WHERE[^)]*DELETE/)
  assert.throws(() => deleteBatchSql('leaderboard_entries; DROP TABLE x', allPresent), /unexpected/)
  assert.match(countBlockSql('leaderboard_entries_y2026m07', allPresent), /victim_entries/)
})
