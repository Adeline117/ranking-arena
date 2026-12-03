-- Migration: 20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql
-- Description: A crawl that read the whole board and only waits for the
--   count gate to adopt the board's new size no longer takes the source off
--   the public ranking: the board stays judged on its last PASSED snapshot
--   (#883).
--
-- Why: the score-input bundle (public.arena_score_inputs_publish_bundle_segment_json,
--   20261130113729) reports a board as 'latest_attempt_failed' whenever the
--   newest snapshot row of the source and timeframe has count_check_passed =
--   false and is not older than the newest PASSED one, and the publisher then
--   retains the whole source. The count gate adopts a new board size only
--   after 3 independent cycles (5 hours apart), so every time a board's size
--   moves by more than 10% the source leaves the public ranking for 10-15
--   hours, although each of those crawls read the complete board and says so:
--   lib/ingest/serving/publish.ts writes meta.count_population_proof
--   ('exhausted' or 'reported_population_verified', lib/ingest/staging/
--   count-check.ts) on every snapshot whose capture is proven complete,
--   passing or not. 2026-12-03 (#871): gate_futures 7D/30D/90D, bitget_cfd
--   7D, binance_web3_bsc 30D (twice in two days, 247 -> 201 -> 245). The
--   capture side already keeps the last PASSED board serving in this state;
--   only the rank publication dropped the source.
--
-- What: one CTE of that one function, latest_snapshot_attempt, gains a WHERE
--   clause (proven-count-gate@1): a snapshot with count_check_passed = false
--   whose meta is a JSON object carrying count_population_proof 'exhausted'
--   or 'reported_population_verified' is not an attempt of the board. Every
--   other byte of the body is the 20261130113729 one.
--     - Such a crawl after the newest PASSED snapshot: the latest attempt is
--       that PASSED snapshot again, so the board is graded by the rules that
--       follow, unchanged: 'future', 'stale' (p_max_age_hours, 48 by default,
--       counted from the PASSED snapshot), 'entry_count_mismatch', else
--       'passed'. A board whose size keeps moving therefore still goes stale.
--     - A failed crawl without the proof (lost page, untrusted capture,
--       unknown population, a proof key with any other value, a meta that is
--       not an object): 'latest_attempt_failed', as before, also when it
--       follows a proven one.
--     - A board with no PASSED snapshot whose only attempts are proven ones
--       reports 'missing' (no snapshot, no attempt) instead of 'failed'; with
--       an unproven failed attempt among them it stays 'failed', reporting
--       that attempt. Both are retained, as before; no such board can pass.
--   The output keys and their types are unchanged, and every shape the
--   function can now return is one it could return before, so the reader
--   (lib/rankings/publication/source-publication-evidence.ts) is untouched
--   and no worker release is coupled to this file. No table, column, index,
--   trigger, grant, owner, setting or caller changes; count_check_passed is
--   NOT NULL and meta is jsonb NOT NULL (20260610223901).
--
-- Guards: the current body must be the reviewed 20261130113729 one (prosrc
--   sha256 cbd9bf9f...) or this migration's own (replay). POSTDEPLOY, after
--   20261130113729.
--
-- Rollback: scripts/maintenance/rollbacks/20261203111529_rank_publication_proven_count_gate_keeps_last_passed.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  IF pg_catalog.to_regprocedure(
       'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)'
     ) IS NULL
     OR (
       SELECT pg_catalog.count(*)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = pg_catalog.to_regclass('arena.leaderboard_snapshots')
          AND NOT attribute.attisdropped
          AND attribute.attnotnull
          AND (attribute.attname, attribute.atttypid) IN (
            ('count_check_passed', 'pg_catalog.bool'::pg_catalog.regtype),
            ('meta', 'pg_catalog.jsonb'::pg_catalog.regtype)
          )
     ) <> 2 THEN
    RAISE EXCEPTION
      'the score bundle segment function or arena.leaderboard_snapshots (count_check_passed boolean NOT NULL, meta jsonb NOT NULL) is not as reviewed';
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure(
          'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)');
  IF v_sha256 NOT IN (
    -- 20261130113729
    'cbd9bf9f3b16e0ab9cc5cd1b53c8902f2708e7c7ce1b6acc7df46badb2892687',
    -- this migration (replay)
    '488bf2f85f9e8c9958f80d677ce4d149f84a935e0cf258d76ea7ae56155013e9'
  ) THEN
    RAISE EXCEPTION
      'arena_score_inputs_publish_bundle_segment_json is not the reviewed 20261130113729 body: %',
      v_sha256;
  END IF;
END
$preflight$;

-- The 20261130113729 body with the proven-count-gate@1 WHERE clause in
-- latest_snapshot_attempt; nothing else differs.
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(
  p_window text,
  p_per_platform_limit integer,
  p_max_age_hours integer,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after integer,
  p_rank_upto integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_window IS NULL OR p_window NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid score-input publish window: %', p_window
      USING ERRCODE = '22023';
  END IF;

  IF p_per_platform_limit IS NULL OR p_per_platform_limit <= 0 THEN
    RAISE EXCEPTION 'score-input publish limit must be positive: %',
      p_per_platform_limit
      USING ERRCODE = '22023';
  END IF;

  IF p_max_age_hours IS NULL OR p_max_age_hours <= 0 THEN
    RAISE EXCEPTION 'score-input publish max age must be positive: %',
      p_max_age_hours
      USING ERRCODE = '22023';
  END IF;

  -- score-bundle-segment@1. A segment is part of one season's bundle; the
  -- parts are one bundle only when they read one snapshot, so a partial read
  -- is refused outside REPEATABLE READ / SERIALIZABLE (one snapshot for the
  -- whole transaction). The full read (every filter NULL) is one statement
  -- and stays allowed everywhere, as before.
  IF (p_platforms IS NOT NULL OR p_excluded_platforms IS NOT NULL
      OR p_rank_after IS NOT NULL OR p_rank_upto IS NOT NULL)
     AND pg_catalog.current_setting('transaction_isolation')
         NOT IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION 'a score bundle segment must be read in a REPEATABLE READ transaction (isolation: %)',
      pg_catalog.current_setting('transaction_isolation')
      USING ERRCODE = '25001';
  END IF;
  IF pg_catalog.array_position(p_platforms, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_excluded_platforms, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'score bundle segment platforms must not contain NULL'
      USING ERRCODE = '22004';
  END IF;
  IF p_rank_after IS NOT NULL AND p_rank_upto IS NOT NULL
     AND p_rank_upto <= p_rank_after THEN
    RAISE EXCEPTION 'score bundle segment rank window is empty: (%, %]',
      p_rank_after, p_rank_upto
      USING ERRCODE = '22023';
  END IF;

  -- Physical boards belong to the window that starts at the top of the
  -- board (p_rank_after NULL); a later window of the same platforms carries
  -- only its score rows.
  IF p_rank_after IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'scoreRows', arena.publication_score_rows_segment_json(
        p_window, p_per_platform_limit, p_max_age_hours,
        p_platforms, p_excluded_platforms, p_rank_after, p_rank_upto
      ),
      'physicalBoards', '[]'::pg_catalog.jsonb
    );
  END IF;

  -- Every arena relation and the legacy score-row RPC are read by this one SQL
  -- statement, so scoreRows and physicalBoards share one statement snapshot.
  RETURN (
  WITH requested_window AS MATERIALIZED (
    SELECT CASE p_window
      WHEN '7D' THEN 7::pg_catalog.int2
      WHEN '30D' THEN 30::pg_catalog.int2
      WHEN '90D' THEN 90::pg_catalog.int2
      ELSE NULL::pg_catalog.int2
    END AS timeframe
  ),
  registry_boards AS MATERIALIZED (
    SELECT
      source_row.id AS source_id,
      source_row.slug AS registry_slug,
      COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      ) AS filter_source,
      requested.timeframe
    FROM arena.sources AS source_row
    CROSS JOIN requested_window AS requested
    WHERE requested.timeframe IS NOT NULL
      AND source_row.status = 'active'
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
      AND requested.timeframe = ANY (
        COALESCE(source_row.timeframes_native, ARRAY[]::pg_catalog.int4[])
        || COALESCE(source_row.timeframes_derived, ARRAY[]::pg_catalog.int4[])
      )
      AND pg_catalog.btrim(
        COALESCE(source_row.meta->>'legacy_platform', '')
      ) <> 'null'
      AND (
        p_platforms IS NULL
        OR COALESCE(
             NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
             source_row.slug
           ) = ANY (p_platforms)
      )
      AND NOT (
        COALESCE(
          NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
          source_row.slug
        ) = ANY (COALESCE(p_excluded_platforms, ARRAY[]::pg_catalog.text[]))
      )
  ),
  latest_snapshot_attempt AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.source_id,
      snapshot.id AS latest_attempt_id,
      snapshot.scraped_at AS latest_attempt_scraped_at,
      snapshot.count_check_passed AS latest_attempt_passed
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    -- proven-count-gate@1 (#883): a crawl that read the whole board (its
    -- snapshot carries a population proof, lib/ingest/staging/count-check.ts)
    -- and only waits for the count gate to adopt the board's new size is not
    -- an attempt of the board; the board stays judged on its last PASSED
    -- snapshot by the rules below.
    WHERE NOT (
      snapshot.count_check_passed IS FALSE
      AND COALESCE(
        pg_catalog.jsonb_typeof(snapshot.meta) = 'object'
        AND snapshot.meta->>'count_population_proof'
            IN ('exhausted', 'reported_population_verified'),
        false
      )
    )
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  passed_snapshots AS MATERIALIZED (
    SELECT
      snapshot.source_id,
      snapshot.id AS snapshot_id,
      snapshot.scraped_at,
      snapshot.actual_count,
      pg_catalog.count(*) OVER (
        PARTITION BY snapshot.source_id, snapshot.scraped_at
      )::bigint AS latest_passed_tie_count,
      pg_catalog.row_number() OVER (
        PARTITION BY snapshot.source_id
        ORDER BY snapshot.scraped_at DESC, snapshot.id DESC
      ) AS selected_order
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    WHERE snapshot.count_check_passed
  ),
  latest_passed_snapshot AS MATERIALIZED (
    SELECT
      passed.source_id,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      passed.latest_passed_tie_count
    FROM passed_snapshots AS passed
    WHERE passed.selected_order = 1
  ),
  -- entry-counts:begin
  -- Same two numbers as before, answered from indexes (20261122): the old
  -- join fetched every entry row from the heap to read its rank (90,840 rows,
  -- 56,000 buffers, 5.5 s in production for 23 snapshots).
  --   entry_count: the primary key (scraped_at, snapshot_id, trader_id).
  --   rank_limited_entry_count: the (snapshot_id, rank) index, which does not
  --   carry scraped_at. It is used only when the snapshot has no entry with a
  --   different scraped_at (count by snapshot_id = count by primary key; the
  --   first set contains the second), in which case both sets are the same
  --   rows. Otherwise the exact heap count is taken, as before.
  passed_entry_counts AS MATERIALIZED (
    SELECT
      passed.snapshot_id,
      exact.entry_count,
      CASE
        WHEN any_time.entry_count = exact.entry_count
          THEN any_time.rank_limited_entry_count
        ELSE (
          SELECT pg_catalog.count(*)::bigint
          FROM arena.leaderboard_entries AS entry
          WHERE entry.snapshot_id = passed.snapshot_id
            AND entry.scraped_at = passed.scraped_at
            AND entry.rank <= p_per_platform_limit
        )
      END AS rank_limited_entry_count
    FROM latest_passed_snapshot AS passed
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*)::bigint AS entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
        AND entry.scraped_at = passed.scraped_at
    ) AS exact
    CROSS JOIN LATERAL (
      SELECT
        pg_catalog.count(*)::bigint AS entry_count,
        pg_catalog.count(*) FILTER (
          WHERE entry.rank <= p_per_platform_limit
        )::bigint AS rank_limited_entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
    ) AS any_time
  ),
  -- entry-counts:end
  physical_board_evidence AS MATERIALIZED (
    SELECT
      registry.registry_slug,
      registry.filter_source,
      registry.timeframe,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.entry_count, 0::bigint)
      END AS entry_count,
      p_per_platform_limit AS rank_limit,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.rank_limited_entry_count, 0::bigint)
      END AS rank_limited_entry_count,
      COALESCE(passed.latest_passed_tie_count, 0::bigint)
        AS latest_passed_tie_count,
      CASE
        WHEN passed.snapshot_id IS NULL
             AND attempt.latest_attempt_id IS NULL THEN 'missing'
        WHEN passed.snapshot_id IS NULL THEN 'failed'
        WHEN passed.latest_passed_tie_count > 1 THEN 'ambiguous_latest'
        WHEN attempt.latest_attempt_passed IS FALSE
             AND attempt.latest_attempt_scraped_at >= passed.scraped_at
          THEN 'latest_attempt_failed'
        WHEN passed.scraped_at
             > pg_catalog.statement_timestamp() + interval '5 minutes'
          THEN 'future'
        WHEN passed.scraped_at
             <= pg_catalog.statement_timestamp()
                - pg_catalog.make_interval(hours => p_max_age_hours)
          THEN 'stale'
        WHEN passed.actual_count::bigint
             IS DISTINCT FROM COALESCE(entry_count.entry_count, 0::bigint)
          THEN 'entry_count_mismatch'
        ELSE 'passed'
      END AS evidence_status,
      attempt.latest_attempt_id,
      attempt.latest_attempt_scraped_at,
      attempt.latest_attempt_passed
    FROM registry_boards AS registry
    LEFT JOIN latest_passed_snapshot AS passed
      ON passed.source_id = registry.source_id
    LEFT JOIN passed_entry_counts AS entry_count
      ON entry_count.snapshot_id = passed.snapshot_id
    LEFT JOIN latest_snapshot_attempt AS attempt
      ON attempt.source_id = registry.source_id
  ),
  physical_boards_json AS MATERIALIZED (
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'registry_slug', evidence.registry_slug,
          'filter_source', evidence.filter_source,
          'window', evidence.timeframe::text || 'D',
          'snapshot_id', evidence.snapshot_id,
          'scraped_at', evidence.scraped_at,
          'actual_count', evidence.actual_count,
          'entry_count', evidence.entry_count,
          'rank_limit', evidence.rank_limit,
          'rank_limited_entry_count', evidence.rank_limited_entry_count,
          'latest_passed_tie_count', evidence.latest_passed_tie_count,
          'evidence_status', evidence.evidence_status,
          'latest_attempt_id', evidence.latest_attempt_id,
          'latest_attempt_scraped_at', evidence.latest_attempt_scraped_at,
          'latest_attempt_passed', evidence.latest_attempt_passed
        )
        ORDER BY evidence.registry_slug
      ),
      '[]'::pg_catalog.jsonb
    ) AS payload
    FROM physical_board_evidence AS evidence
  )
  SELECT pg_catalog.jsonb_build_object(
    'scoreRows', arena.publication_score_rows_segment_json(
      p_window,
      p_per_platform_limit,
      p_max_age_hours,
      p_platforms,
      p_excluded_platforms,
      p_rank_after,
      p_rank_upto
    ),
    'physicalBoards', physical_boards.payload
  )
  FROM physical_boards_json AS physical_boards
  );
END;
$function$;

ALTER FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  OWNER TO postgres;
REVOKE ALL
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  TO service_role;

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
  v_sha256 text;
BEGIN
  SELECT function_row.* INTO STRICT v_row
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)');
  v_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_sha256 <> '488bf2f85f9e8c9958f80d677ce4d149f84a935e0cf258d76ea7ae56155013e9'
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE') THEN
    RAISE EXCEPTION
      'arena_score_inputs_publish_bundle_segment_json was not installed as reviewed: %',
      v_sha256;
  END IF;
END
$postflight$;

COMMIT;
