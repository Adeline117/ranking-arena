/**
 * 来源总表的数据库读取（worker 侧，直连 Postgres）。
 *
 * 只读小表，并且每个查询都走现有索引：
 *   - arena.sources（约 36 行）+ arena.leaderboard_capture_contract_registered
 *   - arena.leaderboard_snapshots：每个 (来源, 周期) 取最近一次通过的快照，
 *     走部分索引 idx_arena_lb_snapshots_latest_good (source_id, timeframe, scraped_at DESC)
 *   - arena.leaderboard_acquisition_attempts：每个 (来源, 周期) 取最近一次尝试，
 *     走 idx_leaderboard_acquisition_attempts_latest (source_id, timeframe, attempt_seq DESC)；
 *     outcomes 按主键取
 *   - arena.public_ranked_leaderboard_serving_sources + serving_heads（每季每来源一行），
 *     公开行数读 published_rank_count，不数公开视图
 *   - arena.leaderboard_publication_source_isolations（每季每来源最多一行）
 *   - public.arena_freshness_expected_sources()（同一张来源表上的期望集）
 * 不碰 leaderboard_entries、trader_stats、trader_series、metric_trust_*、raw_objects。
 */

import type { IngestQueryExecutor } from './db'
import {
  INVENTORY_SEASONS,
  type InventorySeason,
  type SourceAttempt,
  type SourceInventoryInput,
  type SourceSnapshotPass,
} from './source-inventory'

interface SourceRow {
  id: number
  slug: string
  public_name: string
  status: string
  serving_mode: string
  trader_kind_scope: string
  contract_registered: boolean
  legacy_platform_null_sentinel: boolean
  timeframes_native: number[]
  timeframes_derived: number[]
}

interface PassRow {
  source_id: number
  timeframe: number
  derived: boolean
  scraped_at: Date | string | null
  actual_count: number | null
}

interface AttemptRow {
  source_id: number
  timeframe: number
  terminal_state: string
  reason_code: string | null
  recorded_started_at: Date | string
}

interface PublishedRow {
  season_id: string
  source: string
  published_rank_count: number
}

interface IsolationRow {
  season_id: string
  filter_source: string
  reasons: string[]
}

interface ExpectedRow {
  registry_slug: string
  season_id: string
}

export const SOURCE_INVENTORY_SOURCES_SQL = `
SELECT s.id::int AS id,
       s.slug,
       COALESCE(NULLIF(pg_catalog.btrim(s.meta->>'legacy_platform'), ''), s.slug) AS public_name,
       s.status,
       s.serving_mode,
       s.trader_kind_scope,
       arena.leaderboard_capture_contract_registered(s.id::integer, s.adapter_slug)
         AS contract_registered,
       pg_catalog.btrim(COALESCE(s.meta->>'legacy_platform', '')) = 'null'
         AS legacy_platform_null_sentinel,
       ARRAY(SELECT DISTINCT tf FROM unnest(s.timeframes_native) AS tf
              WHERE tf IN (7, 30, 90) ORDER BY tf)::int[] AS timeframes_native,
       ARRAY(SELECT DISTINCT tf FROM unnest(s.timeframes_derived) AS tf
              WHERE tf IN (7, 30, 90) ORDER BY tf)::int[] AS timeframes_derived
  FROM arena.sources AS s
 ORDER BY s.slug`

export const SOURCE_INVENTORY_PASSES_SQL = `
SELECT s.id::int AS source_id, d.timeframe, d.derived, snap.scraped_at, snap.actual_count
  FROM arena.sources AS s
 CROSS JOIN LATERAL (
         SELECT DISTINCT tf::int AS timeframe, false AS derived
           FROM unnest(s.timeframes_native) AS tf WHERE tf IN (7, 30, 90)
         UNION
         SELECT DISTINCT tf::int, true
           FROM unnest(s.timeframes_derived) AS tf WHERE tf IN (7, 30, 90)
       ) AS d
  LEFT JOIN LATERAL (
         SELECT ls.scraped_at, ls.actual_count
           FROM arena.leaderboard_snapshots AS ls
          WHERE ls.source_id = s.id
            AND ls.timeframe = d.timeframe
            AND ls.count_check_passed
            AND ls.is_derived = d.derived
          ORDER BY ls.scraped_at DESC
          LIMIT 1
       ) AS snap ON true`

export const SOURCE_INVENTORY_ATTEMPTS_SQL = `
SELECT s.id::int AS source_id,
       tf.timeframe,
       COALESCE(o.terminal_state, 'in_progress') AS terminal_state,
       o.reason_code,
       a.recorded_started_at
  FROM arena.sources AS s
 CROSS JOIN (VALUES (7), (30), (90)) AS tf(timeframe)
  JOIN LATERAL (
         SELECT att.attempt_seq, att.recorded_started_at
           FROM arena.leaderboard_acquisition_attempts AS att
          WHERE att.source_id = s.id
            AND att.timeframe = tf.timeframe
          ORDER BY att.attempt_seq DESC
          LIMIT 1
       ) AS a ON true
  LEFT JOIN arena.leaderboard_acquisition_outcomes AS o
    ON o.attempt_seq = a.attempt_seq`

export const SOURCE_INVENTORY_PUBLISHED_SQL = `
SELECT src.season_id, src.source, src.published_rank_count
  FROM arena.public_ranked_leaderboard_serving_sources AS src
  JOIN arena.public_ranked_leaderboard_serving_heads AS head
    ON head.season_id = src.season_id
   AND head.score_cohort_id = src.score_cohort_id`

export const SOURCE_INVENTORY_ISOLATIONS_SQL = `
SELECT season_id, filter_source, reasons
  FROM arena.leaderboard_publication_source_isolations`

export const SOURCE_INVENTORY_EXPECTED_SQL = `
SELECT registry_slug, season_id FROM public.arena_freshness_expected_sources()`

function isoString(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isSeason(value: string): value is InventorySeason {
  return (INVENTORY_SEASONS as readonly string[]).includes(value)
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>()
  for (const row of rows) {
    const list = map.get(key(row)) ?? []
    list.push(row)
    map.set(key(row), list)
  }
  return map
}

/** 读出每个来源的总表输入。任一查询失败直接抛出，由调用方决定如何上报。 */
export async function readSourceInventoryInputs(
  db: IngestQueryExecutor
): Promise<SourceInventoryInput[]> {
  const sources = await db.query<SourceRow>(SOURCE_INVENTORY_SOURCES_SQL)
  const passes = await db.query<PassRow>(SOURCE_INVENTORY_PASSES_SQL)
  const attempts = await db.query<AttemptRow>(SOURCE_INVENTORY_ATTEMPTS_SQL)
  const published = await db.query<PublishedRow>(SOURCE_INVENTORY_PUBLISHED_SQL)
  const isolations = await db.query<IsolationRow>(SOURCE_INVENTORY_ISOLATIONS_SQL)
  const expected = await db.query<ExpectedRow>(SOURCE_INVENTORY_EXPECTED_SQL)

  const passesBySource = groupBy(passes.rows, (row) => row.source_id)
  const attemptsBySource = groupBy(attempts.rows, (row) => row.source_id)
  const publishedByName = groupBy(published.rows, (row) => row.source)
  const isolationsByName = groupBy(isolations.rows, (row) => row.filter_source)
  const expectedBySlug = groupBy(expected.rows, (row) => row.registry_slug)

  return sources.rows.map((source): SourceInventoryInput => {
    const publishedCounts: Partial<Record<InventorySeason, number>> = {}
    for (const row of publishedByName.get(source.public_name) ?? []) {
      if (isSeason(row.season_id)) publishedCounts[row.season_id] = row.published_rank_count
    }
    const isolationReasons: Partial<Record<InventorySeason, readonly string[]>> = {}
    for (const row of isolationsByName.get(source.public_name) ?? []) {
      if (isSeason(row.season_id)) isolationReasons[row.season_id] = row.reasons
    }
    return {
      slug: source.slug,
      publicName: source.public_name,
      status: source.status,
      servingMode: source.serving_mode,
      traderKindScope: source.trader_kind_scope,
      contractRegistered: source.contract_registered,
      legacyPlatformNullSentinel: source.legacy_platform_null_sentinel,
      nativeTimeframes: source.timeframes_native,
      derivedTimeframes: source.timeframes_derived,
      latestPasses: (passesBySource.get(source.id) ?? []).map(
        (row): SourceSnapshotPass => ({
          timeframe: row.timeframe,
          derived: row.derived,
          scrapedAt: isoString(row.scraped_at),
          count: row.actual_count,
        })
      ),
      latestAttempts: (attemptsBySource.get(source.id) ?? []).map(
        (row): SourceAttempt => ({
          timeframe: row.timeframe,
          terminalState: row.terminal_state,
          reasonCode: row.reason_code,
          startedAt: isoString(row.recorded_started_at) ?? '',
        })
      ),
      published: publishedCounts,
      isolations: isolationReasons,
      expectedSeasons: (expectedBySlug.get(source.slug) ?? [])
        .map((row) => row.season_id)
        .filter(isSeason),
    }
  })
}
