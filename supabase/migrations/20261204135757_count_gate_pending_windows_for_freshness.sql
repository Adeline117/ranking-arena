-- Migration: 20261204135757_count_gate_pending_windows_for_freshness.sql
-- Created: 2026-12-04T21:57:57Z
-- Description: read-only monitoring function listing the registry boards whose
--   newest failed crawl read the whole board and failed only the count gate
--   (#925), with the time of the board's newest passed crawl.
--
-- Why: the count gate (lib/ingest/staging/count-check.ts) adopts a board's new
--   size only after 2-3 independent crawl cycles. At the 5-hour Tier-A cadence
--   that is 10-15 hours after the last PASSED snapshot, plus up to 2 hours
--   until the next rank publication. The public freshness report
--   (lib/rankings/build-freshness-report.ts) calls a source stale after 8
--   hours, so every size change beyond the tolerance turned /api/health to 503
--   and opened a "data stalled" alert although every crawl was complete:
--   binance_web3_bsc 7D on 2026-12-04, 157 -> 173 rows, held 06:00Z -> 21:04Z
--   (#923). 20261203111529 (#883) already keeps such a board in the rank
--   publication on its last PASSED snapshot; the freshness report had no way
--   to tell this deliberate hold from a crawl that stopped.
--
-- What: one new function, public.arena_count_gate_pending_windows(). For each
--   active+serving registry board (the same board set and public-name mapping
--   as 20261203111529's registry_boards, without its platform filters) it
--   reads the newest count_check_passed = false snapshot and the newest
--   count_check_passed = true snapshot of the last 3 days, one index probe
--   each on idx_arena_lb_snapshots_baseline
--   (source_id, timeframe, count_check_passed, scraped_at DESC). A row is
--   returned only when that newest failed snapshot carries a population proof
--   (meta.count_population_proof 'exhausted' or 'reported_population_verified',
--   the proven-count-gate@1 predicate of 20261203111529). The row also carries
--   the newest passed snapshot's time (NULL when none in range) and the time
--   of the FIRST passed snapshot at or after the proven one (adopted_scraped_at,
--   NULL while the gate still waits), so the reader can tell the two states it
--   treats as a hold:
--     - the gate is still waiting: no passed snapshot after the proven one;
--     - the gate has just adopted the new size: a passed snapshot follows the
--       proven one, but the public watermark only moves at the next rank
--       publication (every 2 hours). Without this the report would turn stale
--       exactly when the board recovers (binance_web3 on 2026-12-04: adopted
--       21:04Z, published 22:01Z). The reader bounds this state in time from
--       adopted_scraped_at, which later crawls do not move, so a stalled rank
--       publication is still reported.
--   A newest failed crawl without the proof returns nothing: the report keeps
--   calling that source stale.
--   The 3-day bound keeps the read small whatever the snapshot retention is;
--   the report only acts on holds younger than its 8-hour stale threshold and
--   on sources below its 24-hour critical threshold.
--
-- No table, column, index, trigger or existing function changes. The reader
--   treats a missing function as "nothing is held", so the web release and
--   this file may ship in either order. service_role only, like
--   public.arena_publication_source_isolations (20261113011058).
--
-- Rollback: DROP FUNCTION public.arena_count_gate_pending_windows();
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('arena.sources') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_snapshots') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL
     OR pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL THEN
    RAISE EXCEPTION
      'count gate pending windows requires arena.sources, arena.leaderboard_snapshots and Supabase roles';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_count_gate_pending_windows()
RETURNS TABLE (
  season_id text,
  filter_source text,
  registry_slug text,
  held_snapshot_id bigint,
  held_scraped_at timestamptz,
  held_actual_count integer,
  held_baseline_used integer,
  population_proof text,
  last_passed_scraped_at timestamptz,
  adopted_scraped_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  WITH registry_boards AS MATERIALIZED (
    SELECT
      source_row.id AS source_id,
      source_row.slug AS registry_slug,
      COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      ) AS filter_source,
      board.timeframe::pg_catalog.int2 AS timeframe
    FROM arena.sources AS source_row
    CROSS JOIN LATERAL pg_catalog.unnest(
      ARRAY[7, 30, 90]::pg_catalog.int4[]
    ) AS board(timeframe)
    WHERE source_row.status = 'active'
      AND source_row.serving_mode = 'serving'
      -- bitget-bot-cumulative-rank-quarantine@1
      AND NOT (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      )
      AND board.timeframe = ANY (
        COALESCE(source_row.timeframes_native, ARRAY[]::pg_catalog.int4[])
        || COALESCE(source_row.timeframes_derived, ARRAY[]::pg_catalog.int4[])
      )
      AND pg_catalog.btrim(
        COALESCE(source_row.meta->>'legacy_platform', '')
      ) <> 'null'
  )
  SELECT
    (registry.timeframe::pg_catalog.text || 'D') AS season_id,
    registry.filter_source,
    registry.registry_slug,
    held.id AS held_snapshot_id,
    held.scraped_at AS held_scraped_at,
    held.actual_count AS held_actual_count,
    held.baseline_used AS held_baseline_used,
    held.meta->>'count_population_proof' AS population_proof,
    passed.scraped_at AS last_passed_scraped_at,
    adopted.scraped_at AS adopted_scraped_at
  FROM registry_boards AS registry
  CROSS JOIN LATERAL (
    SELECT snapshot.id, snapshot.scraped_at, snapshot.actual_count,
           snapshot.baseline_used, snapshot.meta
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = false
      AND snapshot.scraped_at >= pg_catalog.statement_timestamp() - interval '3 days'
    ORDER BY snapshot.scraped_at DESC
    LIMIT 1
  ) AS held
  LEFT JOIN LATERAL (
    SELECT snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = true
      AND snapshot.scraped_at >= pg_catalog.statement_timestamp() - interval '3 days'
    ORDER BY snapshot.scraped_at DESC
    LIMIT 1
  ) AS passed ON true
  -- The FIRST passed crawl after the hold: the moment the gate adopted the
  -- new size. Later crawls must not move it, or each one would restart the
  -- reader's bounded wait for the rank publication.
  LEFT JOIN LATERAL (
    SELECT snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = true
      AND snapshot.scraped_at >= held.scraped_at
    ORDER BY snapshot.scraped_at ASC
    LIMIT 1
  ) AS adopted ON true
  -- proven-count-gate@1 (20261203111529): the crawl read the whole board.
  WHERE COALESCE(
          pg_catalog.jsonb_typeof(held.meta) = 'object'
          AND held.meta->>'count_population_proof'
              IN ('exhausted', 'reported_population_verified'),
          false
        )
  ORDER BY registry.filter_source, registry.timeframe, registry.registry_slug;
$function$;

ALTER FUNCTION public.arena_count_gate_pending_windows() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_count_gate_pending_windows()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_count_gate_pending_windows() TO service_role;

COMMENT ON FUNCTION public.arena_count_gate_pending_windows() IS
  'Registry boards whose newest failed crawl failed only the count gate while carrying a population proof, with the newest passed crawl time (#925). Monitoring read for the freshness report; service_role only.';

COMMIT;
