import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  ARCHIVE_BUCKET,
  ARCHIVE_CONTRACT,
  LEGACY_ARCHIVE_RELATIONS,
  assertArchiveBucket,
  assertDumpCovers,
  buildPgDumpArgs,
  dumpFileName,
  objectKey,
  readManifest,
  runVerifyRemote,
} from './archive-legacy-tables.mjs'

const relation = (name) => LEGACY_ARCHIVE_RELATIONS.find((entry) => entry.name === name)

test('the archive list is exactly the #735 drop set', () => {
  assert.deepEqual(LEGACY_ARCHIVE_RELATIONS.map((entry) => entry.name).sort(), [
    'public.leaderboard_history',
    'public.leaderboard_snapshots',
    'public.mv_popular_tokens_90d',
    'public.mv_token_trader_daily_90d',
    'public.rank_history',
    'public.refresh_jobs',
    'public.score_backtest_snapshots',
    'public.trader_position_history',
  ])
})

test('pg_dump args: custom format, data included, partitions through --table-and-children', () => {
  const tph = buildPgDumpArgs(relation('public.trader_position_history'))
  assert.ok(tph.includes('--format=custom'))
  assert.ok(tph.includes('--table-and-children=public.trader_position_history'))
  assert.ok(!tph.some((arg) => arg.startsWith('--schema-only') || arg.startsWith('--exclude')))
  assert.deepEqual(
    buildPgDumpArgs(relation('public.rank_history')).at(-1),
    '--table=public.rank_history'
  )
  assert.equal(dumpFileName(relation('public.rank_history')), 'public__rank_history.dump.enc')
})

test('a dump must carry its data (or partition data, or view definition)', () => {
  const tableListing = '201; 0 16400 TABLE DATA public rank_history postgres\n'
  assertDumpCovers(relation('public.rank_history'), tableListing)
  assert.throws(
    () =>
      assertDumpCovers(
        relation('public.rank_history'),
        '200; 1259 16400 TABLE public rank_history postgres\n'
      ),
    /no TABLE DATA/
  )

  const tph = relation('public.trader_position_history')
  const children = ['public.tph_2026_05', 'public.tph_2026_06']
  const partitionListing =
    '301; 0 1 TABLE DATA public tph_2026_05 postgres\n302; 0 2 TABLE DATA public tph_2026_06 postgres\n'
  assertDumpCovers(tph, partitionListing, children)
  assert.throws(
    () => assertDumpCovers(tph, partitionListing.split('\n')[0], children),
    /tph_2026_06/
  )
  assert.throws(() => assertDumpCovers(tph, partitionListing, []), /none listed/)

  const view = relation('public.mv_popular_tokens_90d')
  assertDumpCovers(view, '400; 1259 9 MATERIALIZED VIEW public mv_popular_tokens_90d postgres\n')
  assert.throws(() => assertDumpCovers(view, ''), /materialized view/)
})

test('uploads go only to the private archive bucket', () => {
  assert.equal(
    assertArchiveBucket({ BACKUP_R2_BUCKET: ARCHIVE_BUCKET, R2_BUCKET: 'arena-cdn' }),
    ARCHIVE_BUCKET
  )
  assert.throws(
    () => assertArchiveBucket({ BACKUP_R2_BUCKET: 'arena-cdn' }),
    /only to arena-backups-private/
  )
  assert.throws(() => assertArchiveBucket({}), /unset/)
})

test('remote verification compares every object with the manifest sha256', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-archive-'))
  try {
    const files = LEGACY_ARCHIVE_RELATIONS.map((entry) => ({
      relation: entry.name,
      children: [],
      file: dumpFileName(entry),
      // sha256 of the empty string
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    }))
    const manifest = { contract: ARCHIVE_CONTRACT, stamp: '20261201T030000Z', files }
    const manifestPath = join(dir, 'manifest.json')
    writeFileSync(manifestPath, JSON.stringify(manifest))
    assert.equal(
      objectKey(manifest, files[0].file),
      `legacy-table-archive/20261201T030000Z/${files[0].file}`
    )

    const env = { BACKUP_R2_BUCKET: ARCHIVE_BUCKET }
    const keys = []
    const client = (body) => ({
      send: async (command) => {
        keys.push(command.input.Key)
        return { Body: Readable.from([Buffer.from(body)]) }
      },
    })
    const ok = await runVerifyRemote({ manifestPath, env, client: client('') })
    assert.equal(ok.verified, LEGACY_ARCHIVE_RELATIONS.length)
    assert.ok(keys.every((key) => key.startsWith('legacy-table-archive/20261201T030000Z/')))
    await assert.rejects(
      runVerifyRemote({ manifestPath, env, client: client('tampered') }),
      /sha256/
    )

    writeFileSync(manifestPath, JSON.stringify({ ...manifest, files: files.slice(1) }))
    assert.throws(() => readManifest(manifestPath), /exactly the archived relations/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
