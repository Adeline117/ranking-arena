#!/usr/bin/env node

/**
 * One-off, resumable backfill of the leaderboard_entries downsampling rule
 * (lib/ingest/serving/series.ts snapshotEntryDownsampleSql) over history the
 * worker no longer examines.
 *
 * Since #656 the worker only examines a window just past 7 days (since #762
 * [now - 8d, now - 7d); the 10-day cap below is kept as margin). This
 * program walks every older partition in fixed time blocks and deletes, in
 * row-capped batches, the entries of snapshots that the downsampling rule
 * would not keep. Its keep rule is STRICTER than the worker's:
 *
 *   kept snapshot (all of its entries survive):
 *     * the day's last count-check-passed snapshot per source x timeframe
 *       (UTC day; every snapshot tied at that last scraped_at is kept);
 *     * the latest count-check-passed snapshot per source x timeframe, however old;
 *     * a board a publication or the current freshness row was built from
 *       (source alias + source_as_of, same match as prune_leaderboard_snapshots),
 *       whether or not that publication is still current;
 *     * a snapshot named by publication source evidence or a generation plan;
 *     * a snapshot referenced by metric_trust_runs, metric_trust_observations,
 *       a Tier-A execution window receipt, or derived-leaderboard evidence
 *       (as the derived board or as one of its cohort boards);
 *   kept entry: any entry referenced by metric_trust_observations (that edge
 *     is ON DELETE RESTRICT; the trust evidence retention removes it together
 *     with its observations when the owner switch is on).
 *
 * Everything else in a block (entries of superseded intra-day crawls and of
 * failed crawls) is deleted. Snapshot rows are never deleted here.
 *
 * Load bounds: one advisory lock (one instance at a time); every statement runs
 * under statement_timeout (default 60s) and lock_timeout (5s); each batch
 * deletes at most --batch rows (adaptive: halved after a timeout, doubled back
 * after a success, between 500 and --batch); a pause between batches; a
 * wall-clock budget (--max-minutes). The program pauses outside the window
 * between the scoring runs (even UTC hours :00-:12, with margin: it does no
 * work from hh:55 of an odd hour to hh:15 of the following even hour).
 *
 * Progress is a cursor file (default ./entries-downsample-backfill.<count|delete>.cursor.json),
 * rewritten atomically after every committed batch. Ctrl-C finishes the batch in
 * flight and exits; running the same command again resumes from the cursor.
 *
 *   DATABASE_URL=… node scripts/maintenance/entries-downsample-backfill.mjs            # count only
 *   DATABASE_URL=… node scripts/maintenance/entries-downsample-backfill.mjs --delete   # delete
 *
 * Options: --from <iso> (default: lower bound of the oldest non-empty partition)
 *          --to <iso> (default and maximum: now - 10 days, where the worker takes over)
 *          --partition <name> (only this child of arena.leaderboard_entries)
 *          --block-hours <n> (default 6) --batch <n> (default 20000)
 *          --pause-ms <n> (default 2000) --max-minutes <n> (default 60)
 *          --statement-timeout <s> (default 60) --cursor <file>
 *
 * DATABASE_URL must be a session (port 5432) connection: the advisory lock and
 * the SET of the session timeouts do not survive a transaction pooler.
 */

import { readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CONTRACT = 'arena.entries-downsample-backfill@1'
/**
 * The worker examines [now - keepAllDays - lookbackDays, now - keepAllDays) = [now-8d, now-7d)
 * since #762 (it was [now-10d, now-7d) under #656). Every entry passes through that window,
 * so stopping this program at now-10d leaves no gap; the 2-day difference is margin.
 */
export const WORKER_WINDOW_START_DAYS = 10
export const MIN_BATCH = 500
export const DEFAULTS = Object.freeze({
  blockHours: 6,
  batch: 20_000,
  pauseMs: 2_000,
  maxMinutes: 60,
  statementTimeoutSeconds: 60,
  lockTimeout: '5s',
})
export const defaultCursorPath = (deleteMode) =>
  `entries-downsample-backfill.${deleteMode ? 'delete' : 'count'}.cursor.json`
const ADVISORY_LOCK_SQL = `pg_catalog.hashtextextended('${CONTRACT}', 0)`
const PARTITION_NAME = /^leaderboard_entries_y\d{4}m\d{2}$/

/**
 * Scoring runs start at even UTC hours and take ~12 minutes. No work from
 * hh:55 of an odd hour through hh:14 of the next even hour.
 */
export function inScoringWindow(date) {
  const hour = date.getUTCHours()
  const minute = date.getUTCMinutes()
  if (hour % 2 === 0) return minute < 15
  return minute >= 55
}

/** Milliseconds until the scoring window (and its margin) is over. */
export function msUntilWorkAllowed(date) {
  if (!inScoringWindow(date)) return 0
  const next = new Date(date.getTime())
  next.setUTCSeconds(0, 0)
  if (next.getUTCHours() % 2 === 1) next.setUTCHours(next.getUTCHours() + 1, 15)
  else next.setUTCMinutes(15)
  return Math.max(0, next.getTime() - date.getTime())
}

export function nextBatchSize(current, timedOut, max) {
  if (timedOut) return Math.max(MIN_BATCH, Math.floor(current / 2))
  return Math.min(max, current * 2)
}

/** SQLSTATEs that mean "this batch was too big or contended": shrink and retry. */
export function isRetryableBatchError(error) {
  const code = error?.code
  return code === '57014' || code === '55P03' || code === '40P01'
}

function parsePositiveInt(name, value) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${name} must be a positive integer`)
  }
  return number
}

function parseInstant(name, value) {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) throw new Error(`${name} must be an ISO timestamp`)
  return new Date(time)
}

export function parseArgs(argv) {
  const options = {
    delete: false,
    from: null,
    to: null,
    partition: null,
    blockHours: DEFAULTS.blockHours,
    batch: DEFAULTS.batch,
    pauseMs: DEFAULTS.pauseMs,
    maxMinutes: DEFAULTS.maxMinutes,
    statementTimeoutSeconds: DEFAULTS.statementTimeoutSeconds,
    cursor: null,
    fixtureAllowAnyTime: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = () => {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
      index += 1
      return next
    }
    switch (flag) {
      case '--delete':
        options.delete = true
        break
      case '--from':
        options.from = parseInstant(flag, value())
        break
      case '--to':
        options.to = parseInstant(flag, value())
        break
      case '--partition': {
        const name = value()
        if (!PARTITION_NAME.test(name))
          throw new Error(`--partition must look like leaderboard_entries_y2026m06`)
        options.partition = name
        break
      }
      case '--block-hours':
        options.blockHours = parsePositiveInt(flag, value())
        if (options.blockHours > 24) throw new Error('--block-hours must be at most 24')
        break
      case '--batch':
        options.batch = parsePositiveInt(flag, value())
        if (options.batch < MIN_BATCH || options.batch > 100_000) {
          throw new Error(`--batch must be between ${MIN_BATCH} and 100000`)
        }
        break
      case '--pause-ms':
        options.pauseMs = Number(value())
        if (!Number.isSafeInteger(options.pauseMs) || options.pauseMs < 0) {
          throw new Error('--pause-ms must be a non-negative integer')
        }
        break
      case '--max-minutes':
        options.maxMinutes = parsePositiveInt(flag, value())
        break
      case '--statement-timeout':
        options.statementTimeoutSeconds = parsePositiveInt(flag, value())
        if (options.statementTimeoutSeconds > 300) {
          throw new Error('--statement-timeout must be at most 300 seconds')
        }
        break
      case '--cursor':
        options.cursor = value()
        break
      case '--fixture-allow-any-time':
        // Accepted only against a local socket (checked at connect time).
        options.fixtureAllowAnyTime = true
        break
      default:
        throw new Error(`unknown option ${flag}`)
    }
  }
  options.cursor ??= defaultCursorPath(options.delete)
  return options
}

/** Half-open [start, end) blocks of `hours`, aligned to the UTC epoch. */
export function* timeBlocks(start, end, hours) {
  const step = hours * 3_600_000
  let cursor = Math.floor(start.getTime() / step) * step
  if (cursor < start.getTime()) cursor = start.getTime()
  while (cursor < end.getTime()) {
    const aligned = (Math.floor(cursor / step) + 1) * step
    const blockEnd = Math.min(aligned, end.getTime())
    yield [new Date(cursor), new Date(blockEnd)]
    cursor = blockEnd
  }
}

/**
 * The cursor is bound to the parameters that decide what gets deleted; a
 * resumed run with different ones is refused instead of silently mixing.
 */
export function cursorIdentity(options, range) {
  return {
    contract: CONTRACT,
    mode: options.delete ? 'delete' : 'count',
    partition: options.partition,
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    block_hours: options.blockHours,
  }
}

export function loadCursor(path, identity) {
  if (!existsSync(path)) return null
  const stored = JSON.parse(readFileSync(path, 'utf8'))
  for (const [key, expected] of Object.entries(identity)) {
    if (stored.identity?.[key] !== expected) {
      throw new Error(
        `cursor ${path} was written with ${key}=${JSON.stringify(stored.identity?.[key])}, ` +
          `this run has ${JSON.stringify(expected)}; pass the same options or a new --cursor`
      )
    }
  }
  return stored
}

export function saveCursor(path, state) {
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}

/**
 * Pins, by optional relation. A relation absent from the catalog cannot hold a
 * reference, so its pin is omitted (the preflight reports which were found).
 */
export const OPTIONAL_PIN_RELATIONS = Object.freeze({
  publications: 'arena.leaderboard_rank_publications',
  freshness: 'public.leaderboard_source_freshness',
  publicationSourceEvidence: 'arena.leaderboard_rank_publication_source_evidence',
  planSources: 'arena.leaderboard_rank_generation_publication_plan_sources',
  trustRuns: 'arena.metric_trust_runs',
  trustObservations: 'arena.metric_trust_observations',
  tierAReceipts: 'arena.tier_a_execution_window_receipts',
  derivedEvidence: 'arena.derived_leaderboard_evidence',
})

/**
 * Victim snapshots of one block: $1 = block start, $2 = block end.
 * `present` maps OPTIONAL_PIN_RELATIONS keys to whether the relation exists.
 */
export function victimSnapshotsSql(present) {
  const pins = [
    // Day's last passed crawl per source x timeframe (ties all kept).
    `SELECT block.id FROM block
      WHERE block.count_check_passed
        AND NOT EXISTS (
          SELECT 1 FROM arena.leaderboard_snapshots AS later
           WHERE later.source_id = block.source_id
             AND later.timeframe = block.timeframe
             AND later.count_check_passed
             AND later.scraped_at > block.scraped_at
             AND (later.scraped_at AT TIME ZONE 'UTC')::date = (block.scraped_at AT TIME ZONE 'UTC')::date
        )`,
    // Latest passed snapshot per source x timeframe.
    `SELECT block.id FROM block
      WHERE block.count_check_passed
        AND NOT EXISTS (
          SELECT 1 FROM arena.leaderboard_snapshots AS later
           WHERE later.source_id = block.source_id
             AND later.timeframe = block.timeframe
             AND later.count_check_passed
             AND later.scraped_at > block.scraped_at
        )`,
  ]
  const boardPins = []
  if (present.publications) {
    boardPins.push(`SELECT proof.value->>'source' AS source,
              (proof.value->>'source_as_of')::timestamptz AS source_as_of
         FROM arena.leaderboard_rank_publications AS publication
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(publication.proofs) AS proof(value)
        WHERE pg_catalog.jsonb_typeof(proof.value->'source_as_of') = 'string'
          AND (proof.value->>'source_as_of')::timestamptz >= $1
          AND (proof.value->>'source_as_of')::timestamptz < $2`)
  }
  if (present.freshness) {
    boardPins.push(`SELECT freshness.source, freshness.source_as_of
         FROM public.leaderboard_source_freshness AS freshness
        WHERE freshness.source_as_of >= $1 AND freshness.source_as_of < $2`)
  }
  if (boardPins.length > 0) {
    pins.push(`SELECT block.id FROM block
        JOIN arena.sources AS source_row ON source_row.id = block.source_id
        JOIN (${boardPins.join('\n        UNION ALL\n        ')}) AS board
          ON board.source_as_of = block.scraped_at
         AND board.source = COALESCE(
               NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
               source_row.slug
             )`)
  }
  if (present.publicationSourceEvidence) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (
          SELECT 1 FROM arena.leaderboard_rank_publication_source_evidence AS evidence
           WHERE block.id = ANY (evidence.snapshot_ids)
        )`)
  }
  if (present.planSources) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (
          SELECT 1 FROM arena.leaderboard_rank_generation_publication_plan_sources AS plan_source
           WHERE plan_source.snapshot_ids @> pg_catalog.to_jsonb(block.id)
              OR plan_source.snapshot_ids @> pg_catalog.jsonb_build_array(block.id::text)
        )`)
  }
  if (present.trustRuns) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (SELECT 1 FROM arena.metric_trust_runs AS run WHERE run.snapshot_id = block.id)`)
  }
  if (present.trustObservations) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (
          SELECT 1 FROM arena.metric_trust_observations AS observation
           WHERE observation.snapshot_scraped_at = block.scraped_at
             AND observation.snapshot_id = block.id
        )`)
  }
  if (present.tierAReceipts) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (
          SELECT 1 FROM arena.tier_a_execution_window_receipts AS receipt
           WHERE receipt.snapshot_id = block.id
        )`)
  }
  if (present.derivedEvidence) {
    pins.push(`SELECT block.id FROM block
        WHERE EXISTS (
          SELECT 1 FROM arena.derived_leaderboard_evidence AS derived
           WHERE derived.snapshot_id = block.id OR block.id = ANY (derived.cohort_snapshot_ids)
        )`)
  }
  return `block AS MATERIALIZED (
       SELECT snapshot.id, snapshot.scraped_at, snapshot.source_id, snapshot.timeframe,
              snapshot.count_check_passed
         FROM arena.leaderboard_snapshots AS snapshot
        WHERE snapshot.scraped_at >= $1 AND snapshot.scraped_at < $2
     ),
     protected AS MATERIALIZED (
       ${pins.join('\n       UNION\n       ')}
     ),
     victims AS MATERIALIZED (
       SELECT block.id, block.scraped_at FROM block
        WHERE NOT EXISTS (SELECT 1 FROM protected WHERE protected.id = block.id)
     )`
}

/** Entry-level pin: never touch an entry an observation references (RESTRICT edge). */
function entryPinSql(present) {
  if (!present.trustObservations) return ''
  return `
          AND NOT EXISTS (
            SELECT 1 FROM arena.metric_trust_observations AS observation
             WHERE observation.snapshot_scraped_at = entry.scraped_at
               AND observation.snapshot_id = entry.snapshot_id
               AND observation.trader_id = entry.trader_id
          )`
}

function quotePartition(name) {
  if (!PARTITION_NAME.test(name)) throw new Error(`unexpected partition name ${name}`)
  return `arena.${name}`
}

/** Count-only: $1 block start, $2 block end. */
export function countBlockSql(partition, present) {
  return `WITH ${victimSnapshotsSql(present)}
     SELECT pg_catalog.count(*)::bigint AS victim_entries,
            (SELECT pg_catalog.count(*) FROM victims)::bigint AS victim_snapshots,
            (SELECT pg_catalog.count(*) FROM block)::bigint AS block_snapshots
       FROM victims
       JOIN ${quotePartition(partition)} AS entry
         ON entry.snapshot_id = victims.id AND entry.scraped_at = victims.scraped_at
      WHERE true${entryPinSql(present)}`
}

/** One delete batch: $1 block start, $2 block end, $3 row cap. */
export function deleteBatchSql(partition, present) {
  const table = quotePartition(partition)
  return `WITH ${victimSnapshotsSql(present)},
     doomed AS MATERIALIZED (
       SELECT entry.ctid AS row_id
         FROM victims
         JOIN ${table} AS entry
           ON entry.snapshot_id = victims.id AND entry.scraped_at = victims.scraped_at
        WHERE true${entryPinSql(present)}
        LIMIT $3
     )
     DELETE FROM ${table} AS entry
      USING doomed
      WHERE entry.ctid = doomed.row_id
        AND entry.scraped_at >= $1 AND entry.scraped_at < $2`
}

export const PARTITIONS_SQL = `SELECT child.relname AS name,
       (pg_catalog.regexp_match(pg_catalog.pg_get_expr(child.relpartbound, child.oid),
          'FROM \\(''([^'']+)''\\) TO \\(''([^'']+)''\\)'))[1]::timestamptz AS lower_bound,
       (pg_catalog.regexp_match(pg_catalog.pg_get_expr(child.relpartbound, child.oid),
          'FROM \\(''([^'']+)''\\) TO \\(''([^'']+)''\\)'))[2]::timestamptz AS upper_bound,
       pg_catalog.pg_relation_size(child.oid) AS heap_bytes
  FROM pg_catalog.pg_inherits AS inheritance
  JOIN pg_catalog.pg_class AS child ON child.oid = inheritance.inhrelid
 WHERE inheritance.inhparent = 'arena.leaderboard_entries'::pg_catalog.regclass
 ORDER BY 2`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export async function run(options, { client, log = console.log, now = () => new Date() } = {}) {
  const startedAt = now().getTime()
  const budgetMs = options.maxMinutes * 60_000
  let stopRequested = false
  const onSignal = () => {
    stopRequested = true
    log('[backfill] stop requested; finishing the batch in flight')
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    await client.query(`SET statement_timeout = '${options.statementTimeoutSeconds}s'`)
    await client.query(`SET lock_timeout = '${DEFAULTS.lockTimeout}'`)
    await client.query(`SET idle_in_transaction_session_timeout = '60s'`)
    await client.query(`SET TimeZone = 'UTC'`)
    await client.query(`SET application_name = 'entries-downsample-backfill'`)

    const { rows: version } = await client.query(
      `SELECT pg_catalog.current_setting('server_version_num')::integer AS num`
    )
    if (version[0].num < 170000) throw new Error('requires PostgreSQL 17')
    for (const required of [
      'arena.leaderboard_entries',
      'arena.leaderboard_snapshots',
      'arena.sources',
    ]) {
      const { rows } = await client.query(`SELECT pg_catalog.to_regclass($1) IS NOT NULL AS ok`, [
        required,
      ])
      if (!rows[0].ok) throw new Error(`missing ${required}`)
    }
    const present = {}
    for (const [key, relation] of Object.entries(OPTIONAL_PIN_RELATIONS)) {
      const { rows } = await client.query(`SELECT pg_catalog.to_regclass($1) IS NOT NULL AS ok`, [
        relation,
      ])
      present[key] = rows[0].ok
    }
    log(`[backfill] pins present: ${JSON.stringify(present)}`)

    const { rows: lock } = await client.query(
      `SELECT pg_catalog.pg_try_advisory_lock(${ADVISORY_LOCK_SQL}) AS locked`
    )
    if (!lock[0].locked) throw new Error('another backfill holds the advisory lock')

    const { rows: partitions } = await client.query(PARTITIONS_SQL)
    const workerStart = new Date(now().getTime() - WORKER_WINDOW_START_DAYS * 86_400_000)
    const to = options.to && options.to < workerStart ? options.to : workerStart
    const selected = partitions.filter(
      (partition) =>
        partition.lower_bound !== null &&
        (options.partition === null || partition.name === options.partition) &&
        Number(partition.heap_bytes) > 0
    )
    if (options.partition !== null && selected.length === 0) {
      throw new Error(`partition ${options.partition} not found or empty`)
    }
    const earliest = selected.length > 0 ? new Date(selected[0].lower_bound) : to
    const from = options.from && options.from > earliest ? options.from : earliest
    // The cursor identity is stable across resumed runs only if `to` is fixed:
    // the first run records it and later runs reuse it.
    const cursorPath = resolve(options.cursor)
    const identityProbe = cursorIdentity(options, { from, to })
    let state = existsSync(cursorPath) ? JSON.parse(readFileSync(cursorPath, 'utf8')) : null
    const range = state
      ? { from: new Date(state.identity.from), to: new Date(state.identity.to) }
      : { from, to }
    if (state)
      loadCursor(cursorPath, { ...identityProbe, from: state.identity.from, to: state.identity.to })
    if (range.to > workerStart) throw new Error('cursor range reaches into the worker window')
    state ??= {
      identity: cursorIdentity(options, range),
      next_block_start: range.from.toISOString(),
      batch: options.batch,
      totals: { deleted_entries: 0, counted_entries: 0, counted_snapshots: 0, batches: 0 },
      per_partition: {},
      completed: false,
    }
    if (state.completed) {
      log('[backfill] cursor says this range is complete; nothing to do')
      return state
    }

    let batch = Math.min(options.batch, Math.max(MIN_BATCH, Number(state.batch) || options.batch))
    const resumeAt = new Date(state.next_block_start)
    for (const partition of selected) {
      const partStart = new Date(
        Math.max(
          new Date(partition.lower_bound).getTime(),
          resumeAt.getTime(),
          range.from.getTime()
        )
      )
      const partEnd = new Date(
        Math.min(new Date(partition.upper_bound).getTime(), range.to.getTime())
      )
      if (partStart >= partEnd) continue
      const perPartition = (state.per_partition[partition.name] ??= {
        deleted_entries: 0,
        counted_entries: 0,
      })
      for (const [blockStart, blockEnd] of timeBlocks(partStart, partEnd, options.blockHours)) {
        let blockDone = false
        while (!blockDone) {
          if (stopRequested) return state
          if (now().getTime() - startedAt > budgetMs) {
            log('[backfill] time budget used; rerun the same command to resume')
            return state
          }
          if (!options.fixtureAllowAnyTime) {
            const wait = msUntilWorkAllowed(now())
            if (wait > 0) {
              log(`[backfill] scoring window: pausing ${Math.ceil(wait / 1000)}s`)
              await sleep(wait)
              continue
            }
          }
          if (!options.delete) {
            const { rows } = await client.query(countBlockSql(partition.name, present), [
              blockStart,
              blockEnd,
            ])
            const counted = Number(rows[0].victim_entries)
            state.totals.counted_entries += counted
            state.totals.counted_snapshots += Number(rows[0].victim_snapshots)
            perPartition.counted_entries += counted
            blockDone = true
          } else {
            try {
              await client.query('BEGIN')
              const result = await client.query(deleteBatchSql(partition.name, present), [
                blockStart,
                blockEnd,
                batch,
              ])
              await client.query('COMMIT')
              const deleted = result.rowCount ?? 0
              state.totals.deleted_entries += deleted
              state.totals.batches += 1
              perPartition.deleted_entries += deleted
              blockDone = deleted < batch
              batch = nextBatchSize(batch, false, options.batch)
              if (deleted > 0)
                log(`[backfill] ${partition.name} ${blockStart.toISOString()} deleted ${deleted}`)
            } catch (error) {
              await client.query('ROLLBACK').catch(() => {})
              if (!isRetryableBatchError(error)) throw error
              batch = nextBatchSize(batch, true, options.batch)
              log(`[backfill] batch rolled back (${error.code}); next batch ${batch} rows`)
            }
            if (options.pauseMs > 0) await sleep(options.pauseMs)
          }
          if (blockDone) state.next_block_start = blockEnd.toISOString()
          state.batch = batch
          state.updated_at = now().toISOString()
          saveCursor(cursorPath, state)
        }
      }
    }
    state.completed = true
    state.next_block_start = range.to.toISOString()
    saveCursor(cursorPath, state)
    log(`[backfill] range complete: ${JSON.stringify(state.totals)}`)
    return state
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await client.query(`SELECT pg_catalog.pg_advisory_unlock_all()`).catch(() => {})
  }
}

async function main(argv) {
  const options = parseArgs(argv)
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required (session connection, port 5432)')
  const { default: pg } = await import('pg')
  const client = new pg.Client({
    connectionString: databaseUrl,
    application_name: 'entries-downsample-backfill',
  })
  await client.connect()
  try {
    if (options.fixtureAllowAnyTime && !String(client.host ?? '').startsWith('/')) {
      throw new Error('--fixture-allow-any-time is only accepted on a local socket connection')
    }
    const state = await run(options, { client })
    console.log(JSON.stringify({ contract: CONTRACT, ...state }, null, 2))
  } finally {
    await client.end()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`entries downsample backfill failed: ${error.message}`)
    process.exit(1)
  })
}
