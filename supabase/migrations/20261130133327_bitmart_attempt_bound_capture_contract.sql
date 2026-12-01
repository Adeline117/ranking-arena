-- Migration: 20261130133327_bitmart_attempt_bound_capture_contract.sql
-- Description: A fourth exhausted-completeness end signal, the page count
--   derived from a reported row total (reported_total_pages), and
--   attempt-bound V3 capture for `bitmart_futures` (#712), whose adapter now
--   implements captureLeaderboard over three native boards (7D/30D/90D).
--
-- Every row mirrors the code registry exactly:
--   * arena.metric_source_contracts          <- lib/metric-trust.ts
--     `bitmart_futures` (roi data.list[].roi source_normalized, pnl
--     data.list[].pnl source_reported, 7/30/90 days, USDT)
--   * arena.leaderboard_exhaustion_contracts <- BITMART_LEADERBOARD_EXHAUSTION
--     (lib/ingest/adapters/bitmart): list data.list, row key uuid,
--     reported_total_pages end at data.total, first-page re-read, no
--     duplicate row
--   * arena.leaderboard_capture_contracts (manifest@3)
--
-- Why: bitmart_futures had no captureLeaderboard, so every Tier-A run failed
--   before a session (last snapshot 2026-10-31). No existing proof can bind
--   its board. An SG VPS read-only probe (2026-11-30, owner-approved; raw
--   responses kept on the VPS) found, for window_type 2/3/4 (7D/30D/90D),
--   data.total = 98 on every page while pages 1..5 of 20 held 9/7/2/1/2 =
--   21 visible masters (hidden masters are dropped after paging), the same
--   masters in the same order in every window with window-specific values,
--   and an identical page-one re-read. The total is therefore not the
--   population (reported-total mode fails), a short page is not the end
--   (short_page fails), and no page count is reported (page_count fails).
--   The page count follows from the total: ceil(98/20) = 5.
--
-- What:
--   * arena.leaderboard_exhaustion_declaration_valid also accepts the end
--     signal {"kind": "reported_total_pages", "path": [...]}, except with a
--     reported_total_drift board version (the derived page count needs a
--     fixed total). Every declaration valid before is valid with the same
--     result.
--   * arena.leaderboard_exhaustion_completeness_holds: for that end signal
--     the proof holds only when page one reports a total T, the capture
--     holds exactly ceil(T / page_size) + 1 pages, pages 1..ceil(T/page_size)
--     each report T and hold at most page_size rows (fewer, or none, is
--     allowed), the last page holds no row and reports T or nothing, the
--     capture ended on that empty page, and the rows read do not exceed T.
--     Row identity, outcome facts and the first-page re-read are judged as
--     for every declaration. Every other end signal takes its unchanged
--     branch. Mirrors exhaustionCompletenessHolds
--     (lib/ingest/acquisition-exhaustion.ts).
--   * bitmart_futures: timeframes_native {7,30} -> {7,30,90} and
--     timeframes_derived {90} -> {} (window_type 4 is a native 90-day board;
--     the derived 90D board is no longer built); expected_count 85 -> 21,
--     the visible masters the probe read in every window: the count gate
--     counts visible rows, never the hidden-inclusive total; and the metric,
--     exhaustion and V3 capture rows above. page_size stays 20 (the probed
--     page size the derived page count depends on; the adapter refuses any
--     other). fetch_region stays vps_sg.
--
-- Serving continuity (2026-11-29 P0, #508): bitmart_futures is active and
--   serving, so registering its capture contract puts it into
--   arena.freshness_expected_sources_internal at once, while every sealed
--   serving head still carries the expected set of its own publication. In
--   the same transaction, every season whose serving head does not list a
--   newly expected bitmart_futures board gets a publication isolation row
--   with reason awaiting_first_capture and the head's cohort, plus its
--   'isolated' event (as 20261118114212). The next publication clears and
--   rewrites the season's isolation rows as usual.
--
-- POSTDEPLOY, after 20261130132622 (whose function bodies this replaces),
-- before 20261111192134. The worker release that ships the bitmart capture
-- must be deployed on the vps_sg node before or with this file: until both
-- are in place every bitmart_futures Tier-A run fails as it does now.
-- No table, column, constraint, trigger or caller changes; the replaced
-- functions keep owner and grants. A file that replaces these functions
-- first (#745) means this pin must be re-done against its bodies.
--
-- Replaced bodies that are not the reviewed ones, a missing, re-adaptered,
-- non-serving or re-configured bitmart_futures, or an existing registration
-- (including a replay) refuse the whole migration.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.sources IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.metric_source_contracts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_capture_contracts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_exhaustion_contracts IN SHARE ROW EXCLUSIVE MODE;
-- A publication sealing concurrently cannot seal a head this transaction did
-- not see. If one is sealing right now, this migration fails fast (3s) and is
-- re-run, rather than holding the publication behind it.
SET LOCAL lock_timeout = '3s';
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolation_events IN SHARE ROW EXCLUSIVE MODE;
SET LOCAL lock_timeout = '5s';

-- Session-local seeds (pg_temp); they disappear with the applying session.
CREATE TEMPORARY TABLE bitmart_capture_seed (
  source_slug text PRIMARY KEY,
  adapter_slug text NOT NULL,
  page_size integer NOT NULL,
  expected_count integer NOT NULL,
  declaration jsonb NOT NULL
);

INSERT INTO bitmart_capture_seed VALUES
  ('bitmart_futures', 'bitmart', 20, 21,
   '{"completeness_mode": "exhausted", "list_path": ["data", "list"], "row_key_path": ["uuid"], "end_signal": {"kind": "reported_total_pages", "path": ["data", "total"]}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}');

CREATE TEMPORARY TABLE bitmart_metric_seed (
  source_slug text NOT NULL,
  adapter_slug text NOT NULL,
  contract_version text NOT NULL,
  metric text NOT NULL,
  field_path text NOT NULL,
  provenance text NOT NULL,
  methodology_version text NOT NULL,
  metric_set_id text NOT NULL,
  timeframes smallint[] NOT NULL,
  value_unit text NOT NULL,
  currencies text[] NOT NULL
);

INSERT INTO bitmart_metric_seed VALUES
  ('bitmart_futures', 'bitmart', '1', 'roi', 'data.list[].roi', 'source_normalized', 'bitmart-board-roi@1', 'bitmart-board-roi-pnl@1', ARRAY[7, 30, 90]::smallint[], 'percent', ARRAY['USDT']::text[]),
  ('bitmart_futures', 'bitmart', '1', 'pnl', 'data.list[].pnl', 'source_reported', 'bitmart-board-pnl@1', 'bitmart-board-roi-pnl@1', ARRAY[7, 30, 90]::smallint[], 'currency', ARRAY['USDT']::text[]);

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF pg_catalog.to_regclass('arena.metric_source_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_capture_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_exhaustion_contracts') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_declaration_valid(jsonb)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)'
     ) IS NULL THEN
    RAISE EXCEPTION 'bitmart capture registration requires the capture, metric-contract and exhaustion registries (20261115141050)';
  END IF;

  IF pg_catalog.to_regclass('arena.public_ranked_leaderboard_serving_heads') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_publication_source_isolations') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_publication_source_isolation_events') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.freshness_expected_sources_internal(boolean)'
     ) IS NULL THEN
    RAISE EXCEPTION 'bitmart capture registration requires the serving heads, publication isolation (20261113011058) and the capture-gated expected set (20261118113759)';
  END IF;

  -- Both replaced functions must be their exact 20261130132622 bodies
  -- (the latest on main when this file was written).
  IF (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_exhaustion_declaration_valid(jsonb)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM 'cd85a68b8e4d492b414d05a7a186980b4040b4bc82ed7b3b0fdd59d02eef24df'
     OR (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM '4831aa50e32f7d0ab4e461225b99d2a39541320a55e11585e1258b0f3e885dbf' THEN
    RAISE EXCEPTION 'bitmart capture registration requires the 20261130132622 validator and proof';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid = 'arena.leaderboard_capture_contracts'::pg_catalog.regclass
       AND constraint_row.conname = 'leaderboard_capture_contracts_capture_contract_check'
       AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid),
             'arena.ingest.leaderboard-acquisition-manifest@3'
           ) > 0
  ) THEN
    RAISE EXCEPTION 'capture registry does not admit manifest V3';
  END IF;

  -- bitmart_futures as production holds it (read-only 2026-11-30, #712):
  -- adapter bitmart, active, serving, USDT, vps_sg, page_size 20,
  -- expected_count 85, native {7,30}, derived {90}.
  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bitmart_capture_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = seed.adapter_slug
        AND source_row.status = 'active'
        AND source_row.serving_mode = 'serving'
        AND source_row.currency = 'USDT'
        AND source_row.fetch_region = 'vps_sg'
        AND source_row.page_size = seed.page_size
        AND source_row.expected_count = 85
        AND source_row.timeframes_native = ARRAY[7, 30]
        AND source_row.timeframes_derived = ARRAY[90]
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitmart capture registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM arena.sources AS source_row
   WHERE source_row.slug IN (SELECT seed.source_slug FROM bitmart_capture_seed AS seed)
     AND (
       EXISTS (
         SELECT 1 FROM arena.metric_source_contracts AS contract
          WHERE contract.source_id = source_row.id AND contract.active
       )
       OR EXISTS (
         SELECT 1 FROM arena.leaderboard_capture_contracts AS capture
          WHERE capture.source_id = source_row.id
       )
       OR EXISTS (
         SELECT 1 FROM arena.leaderboard_exhaustion_contracts AS contract
          WHERE contract.source_id = source_row.id
       )
     );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitmart capture registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

-- Validator: the 20261130132622 body (signed_boundary and every earlier
-- branch kept) that also accepts reported_total_pages.
CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT CASE
    -- signed_boundary goes only with segment_reread (20261130132622).
    WHEN p_declaration->'end_signal'->>'kind' = 'signed_boundary'
      OR p_declaration->'board_version'->>'kind' = 'segment_reread' THEN
      arena.leaderboard_exhaustion_signed_boundary_declaration_valid(p_declaration)
    ELSE COALESCE(
    (
      arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
        'board_version', 'completeness_mode', 'end_signal', 'list_path',
        'max_duplicate_rows', 'row_key_path'
      ]
      OR (
        -- One ranked row per identity: only with a reported total that the
        -- rows must equal, and no duplicate row tolerated.
        arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
          'board_version', 'completeness_mode', 'end_signal', 'identity_merge',
          'list_path', 'max_duplicate_rows', 'row_key_path'
        ]
        AND arena.leaderboard_exhaustion_keys(p_declaration->'identity_merge') =
            ARRAY['identity_path', 'kind']
        AND p_declaration->'identity_merge'->'kind' = '"best_rank"'::jsonb
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'identity_merge'->'identity_path'
        )
        AND p_declaration->'board_version'->>'kind' = 'reported_total_drift'
        AND p_declaration->'max_duplicate_rows' = '0'::jsonb
      )
      OR (
        -- A ranked snapshot with anonymous placeholder rows (bitfinex): only
        -- with a short_page end, a first-page re-read and no duplicate row.
        arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
          'board_version', 'completeness_mode', 'end_signal', 'list_path',
          'max_duplicate_rows', 'ranked_snapshot', 'row_key_path'
        ]
        AND arena.leaderboard_exhaustion_keys(p_declaration->'ranked_snapshot') =
            ARRAY['kind', 'placeholder_keys', 'rank_path', 'timestamp_path']
        AND p_declaration->'ranked_snapshot'->'kind' = '"contiguous_rank"'::jsonb
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'ranked_snapshot'->'timestamp_path'
        )
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'ranked_snapshot'->'rank_path'
        )
        AND pg_catalog.jsonb_typeof(p_declaration->'ranked_snapshot'->'placeholder_keys') = 'array'
        AND pg_catalog.jsonb_array_length(p_declaration->'ranked_snapshot'->'placeholder_keys')
            BETWEEN 1 AND 8
        AND NOT EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              p_declaration->'ranked_snapshot'->'placeholder_keys'
            ) AS placeholder(value)
           WHERE pg_catalog.jsonb_typeof(placeholder.value) IS DISTINCT FROM 'string'
              OR pg_catalog.length(placeholder.value #>> '{}') NOT BETWEEN 1 AND 256
        )
        AND p_declaration->'end_signal' = '{"kind": "short_page"}'::jsonb
        AND p_declaration->'board_version' = '{"kind": "first_page_reread"}'::jsonb
        AND p_declaration->'max_duplicate_rows' = '0'::jsonb
      )
    )
    AND p_declaration->>'completeness_mode' = 'exhausted'
    AND pg_catalog.jsonb_typeof(p_declaration->'completeness_mode') = 'string'
    -- The row array may be the payload itself (gtrade): [] names the root.
    AND (
      p_declaration->'list_path' = '[]'::jsonb
      OR arena.leaderboard_exhaustion_path_valid(p_declaration->'list_path')
    )
    AND arena.leaderboard_exhaustion_path_valid(p_declaration->'row_key_path')
    AND arena.leaderboard_exhaustion_count_valid(p_declaration->'max_duplicate_rows')
    AND CASE p_declaration->'end_signal'->>'kind'
      WHEN 'flag' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') =
          ARRAY['end_values', 'kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'end_signal'->'path')
        AND pg_catalog.jsonb_typeof(p_declaration->'end_signal'->'end_values') = 'array'
        AND pg_catalog.jsonb_array_length(p_declaration->'end_signal'->'end_values')
            BETWEEN 1 AND 8
        AND NOT EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              p_declaration->'end_signal'->'end_values'
            ) AS end_value(value)
           WHERE NOT arena.leaderboard_exhaustion_scalar_valid(end_value.value)
        )
      WHEN 'page_count' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') = ARRAY['kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'end_signal'->'path')
      WHEN 'short_page' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') = ARRAY['kind']
      WHEN 'reported_total_pages' THEN
        -- A row total that counts rows hidden after paging (bitmart_futures):
        -- the page count is derived from it, so it must not drift.
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') = ARRAY['kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'end_signal'->'path')
        AND p_declaration->'board_version'->>'kind' IS DISTINCT FROM 'reported_total_drift'
      ELSE false
    END
    AND CASE p_declaration->'board_version'->>'kind'
      WHEN 'token' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') = ARRAY['kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'board_version'->'path')
      WHEN 'first_page_reread' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') = ARRAY['kind']
      WHEN 'reported_total_drift' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') =
          ARRAY['kind', 'max_drift_bps', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'board_version'->'path')
        AND arena.leaderboard_exhaustion_count_valid(
          p_declaration->'board_version'->'max_drift_bps'
        )
        -- At most 1% of the board.
        AND (p_declaration->'board_version'->>'max_drift_bps')::integer <= 100
      ELSE false
    END,
    false
  )
  END
$function$;

-- Proof: the 20261130132622 body (signed_boundary and every earlier branch
-- kept) with the reported_total_pages branch.
CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_completeness_holds(
  p_source_id smallint,
  p_completeness jsonb,
  p_termination_reason text,
  p_source_page_count integer,
  p_population_report_state text,
  p_observed_population integer,
  p_accepted_population integer,
  p_rejected_row_count integer,
  p_deduplicated_row_count integer
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_declaration jsonb;
  v_page_size integer;
  v_pages jsonb;
  v_page_count integer;
  v_last jsonb;
  v_rows jsonb;
  v_board_version jsonb;
  v_reread jsonb;
  v_end_values jsonb;
  v_totals jsonb;
  v_allowance bigint;
  v_merge jsonb;
  v_snapshot jsonb;
  v_total jsonb;
BEGIN
  IF p_completeness->>'data_contract' IS DISTINCT FROM
       'arena.ingest.leaderboard-exhaustion-completeness@1' THEN
    RETURN false;
  END IF;

  SELECT contract.declaration, source_row.page_size
    INTO v_declaration, v_page_size
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE contract.source_id = p_source_id;
  IF NOT FOUND OR p_completeness->'declaration' IS DISTINCT FROM v_declaration THEN
    RETURN false;
  END IF;

  -- signed_boundary: the non-zero population of a two-segment board (20261130132622).
  IF v_declaration->'end_signal'->>'kind' = 'signed_boundary' THEN
    RETURN arena.leaderboard_exhaustion_signed_boundary_holds(
      v_declaration,
      v_page_size,
      p_completeness,
      p_termination_reason,
      p_source_page_count,
      p_population_report_state,
      p_observed_population,
      p_accepted_population,
      p_rejected_row_count,
      p_deduplicated_row_count
    );
  END IF;

  -- identity_merge evidence is present exactly when the declaration merges
  -- identities; every other declaration keeps the five-key block.
  IF v_declaration ? 'identity_merge' THEN
    v_merge := p_completeness->'identity_merge';
    IF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
         'board_version', 'data_contract', 'declaration', 'identity_merge', 'pages', 'row_keys'
       ]
       OR arena.leaderboard_exhaustion_keys(v_merge) IS DISTINCT FROM
          ARRAY['identities', 'merged_rows']
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'identities')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'merged_rows') THEN
      RETURN false;
    END IF;
  ELSIF v_declaration ? 'ranked_snapshot' THEN
    -- ranked_snapshot evidence is present exactly when the declaration ranks
    -- a snapshot: placeholder rows, timestamps and ranks over every row.
    v_snapshot := p_completeness->'ranked_snapshot';
    IF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
         'board_version', 'data_contract', 'declaration', 'pages', 'ranked_snapshot', 'row_keys'
       ]
       OR arena.leaderboard_exhaustion_keys(v_snapshot) IS DISTINCT FROM ARRAY[
         'distinct_ranks', 'latest_timestamp', 'placeholder_rows', 'rank_max', 'rank_min',
         'snapshot_timestamps'
       ]
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'placeholder_rows')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'snapshot_timestamps')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'rank_min')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'rank_max')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'distinct_ranks')
       -- A millisecond timestamp exceeds the nine-digit counts.
       OR pg_catalog.jsonb_typeof(v_snapshot->'latest_timestamp') IS DISTINCT FROM 'number'
       OR (v_snapshot->'latest_timestamp' #>> '{}') !~ '^[1-9][0-9]{0,15}$' THEN
      RETURN false;
    END IF;
  ELSIF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
          'board_version', 'data_contract', 'declaration', 'pages', 'row_keys'
        ] THEN
    RETURN false;
  END IF;

  -- Outcome facts: no reported total, nothing rejected, a non-empty board.
  IF p_population_report_state IS DISTINCT FROM 'unknown'
     OR p_rejected_row_count IS DISTINCT FROM 0
     OR p_accepted_population IS NULL
     OR p_accepted_population < 1
     OR p_observed_population IS NULL
     OR p_deduplicated_row_count IS NULL THEN
    RETURN false;
  END IF;

  -- One entry per source page, contiguous from one.
  v_pages := p_completeness->'pages';
  IF pg_catalog.jsonb_typeof(v_pages) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  v_page_count := pg_catalog.jsonb_array_length(v_pages);
  IF v_page_count < 1 OR v_page_count IS DISTINCT FROM p_source_page_count THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
     WHERE arena.leaderboard_exhaustion_keys(page.value) IS DISTINCT FROM ARRAY[
             'end_signal_value', 'ordinal', 'request_sha256', 'response_sha256',
             'row_count', 'row_keys_sha256', 'version_token_sha256'
           ]
        OR pg_catalog.jsonb_typeof(page.value->'ordinal') IS DISTINCT FROM 'number'
        OR page.value->>'ordinal' IS DISTINCT FROM page.ordinal::text
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'request_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'response_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'row_keys_sha256')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'row_count')
        OR NOT arena.leaderboard_exhaustion_scalar_valid(page.value->'end_signal_value')
  ) THEN
    RETURN false;
  END IF;
  IF (
    SELECT pg_catalog.sum((page.value->>'row_count')::bigint)
      FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
  ) IS DISTINCT FROM p_observed_population::numeric THEN
    RETURN false;
  END IF;
  v_last := v_pages->(v_page_count - 1);

  -- Cross-page row identity.
  v_rows := p_completeness->'row_keys';
  IF arena.leaderboard_exhaustion_keys(v_rows) IS DISTINCT FROM
       ARRAY['distinct', 'duplicate', 'observed']
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'observed')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'distinct')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'duplicate')
     -- ranked_snapshot: row_keys counts the identity rows; with the
     -- placeholder rows they make up every observed row.
     OR (v_rows->>'observed')::integer
        + COALESCE((v_snapshot->>'placeholder_rows')::integer, 0)
        IS DISTINCT FROM p_observed_population
     OR (v_rows->>'duplicate')::integer IS DISTINCT FROM
        (v_rows->>'observed')::integer - (v_rows->>'distinct')::integer
     OR (v_rows->>'duplicate')::integer > (v_declaration->>'max_duplicate_rows')::integer THEN
    RETURN false;
  END IF;
  IF v_snapshot IS NOT NULL THEN
    -- One snapshot ranked exactly 1..N over every row (placeholders included),
    -- no identity read twice, and the only rows not accepted are the
    -- placeholders: counted apart, never rejected.
    IF (v_rows->>'duplicate')::integer IS DISTINCT FROM 0
       OR (v_rows->>'distinct')::integer IS DISTINCT FROM p_accepted_population
       OR (v_snapshot->>'placeholder_rows')::integer IS DISTINCT FROM p_deduplicated_row_count
       OR (v_snapshot->>'snapshot_timestamps')::integer IS DISTINCT FROM 1
       OR (v_snapshot->>'rank_min')::integer IS DISTINCT FROM 1
       OR (v_snapshot->>'rank_max')::integer IS DISTINCT FROM p_observed_population
       OR (v_snapshot->>'distinct_ranks')::integer IS DISTINCT FROM p_observed_population
       OR v_declaration->'max_duplicate_rows' IS DISTINCT FROM '0'::jsonb
       OR v_declaration->'end_signal'->>'kind' IS DISTINCT FROM 'short_page'
       OR v_declaration->'board_version'->>'kind' IS DISTINCT FROM 'first_page_reread' THEN
      RETURN false;
    END IF;
  ELSIF v_merge IS NULL THEN
    -- One ranked row per row key (every declaration without identity_merge).
    IF (v_rows->>'distinct')::integer IS DISTINCT FROM p_accepted_population
       OR (v_rows->>'duplicate')::integer IS DISTINCT FROM p_deduplicated_row_count THEN
      RETURN false;
    END IF;
  ELSIF (v_rows->>'duplicate')::integer IS DISTINCT FROM 0
     OR v_declaration->'board_version'->>'kind' IS DISTINCT FROM 'reported_total_drift'
     OR (v_merge->>'identities')::integer < 1
     OR (v_merge->>'identities')::integer > (v_rows->>'distinct')::integer
     OR (v_merge->>'identities')::integer IS DISTINCT FROM p_accepted_population
     OR (v_merge->>'merged_rows')::integer IS DISTINCT FROM
        (v_rows->>'distinct')::integer - (v_merge->>'identities')::integer
     OR (v_merge->>'merged_rows')::integer IS DISTINCT FROM p_deduplicated_row_count THEN
    -- One ranked row per identity: every row read once, and the only rows the
    -- capture drops are those merged into their identity's best-ranked row.
    RETURN false;
  END IF;

  -- The declared end signal: "more" on every page but the last, "end" on the last.
  CASE v_declaration->'end_signal'->>'kind'
    WHEN 'flag' THEN
      v_end_values := v_declaration->'end_signal'->'end_values';
      IF NOT (v_end_values @> pg_catalog.jsonb_build_array(v_last->'end_signal_value'))
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
            WHERE page.ordinal < v_page_count
              AND v_end_values @> pg_catalog.jsonb_build_array(page.value->'end_signal_value')
         )
         OR NOT (
           (p_termination_reason = 'cursor_exhausted' AND (v_last->>'row_count')::integer > 0)
           OR (p_termination_reason = 'empty_page' AND (v_last->>'row_count')::integer = 0)
         ) THEN
        RETURN false;
      END IF;
    WHEN 'page_count' THEN
      IF p_termination_reason IS DISTINCT FROM 'reported_page_count_reached'
         OR (v_last->>'row_count')::integer < 1
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'end_signal_value' IS DISTINCT FROM pg_catalog.to_jsonb(v_page_count)
         ) THEN
        RETURN false;
      END IF;
    WHEN 'short_page' THEN
      IF v_page_size IS NULL
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
            WHERE page.value->'end_signal_value' IS DISTINCT FROM 'null'::jsonb
               OR (
                 page.ordinal < v_page_count
                 AND (page.value->>'row_count')::integer IS DISTINCT FROM v_page_size
               )
         )
         OR NOT (
           (
             p_termination_reason = 'short_page'
             AND (v_last->>'row_count')::integer BETWEEN 1 AND v_page_size - 1
           )
           OR (p_termination_reason = 'empty_page' AND (v_last->>'row_count')::integer = 0)
         ) THEN
        RETURN false;
      END IF;
    WHEN 'reported_total_pages' THEN
      -- Pages 1..N with N = ceil(T / page size) all report the same total T
      -- (a page may hold fewer rows, or none), page N + 1 is empty and may
      -- report no total, and the rows read never exceed T.
      v_total := v_pages->0->'end_signal_value';
      IF v_page_size IS NULL
         OR v_page_size < 1
         OR NOT arena.leaderboard_exhaustion_count_valid(v_total)
         OR v_page_count::bigint IS DISTINCT FROM
            ((v_total #>> '{}')::bigint + v_page_size - 1) / v_page_size + 1
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
            WHERE page.ordinal < v_page_count
              AND (
                page.value->'end_signal_value' IS DISTINCT FROM v_total
                OR (page.value->>'row_count')::integer > v_page_size
              )
         )
         OR NOT (
           v_last->'end_signal_value' = v_total
           OR v_last->'end_signal_value' = 'null'::jsonb
         )
         OR p_termination_reason IS DISTINCT FROM 'empty_page'
         OR (v_last->>'row_count')::integer IS DISTINCT FROM 0
         OR p_observed_population::bigint > (v_total #>> '{}')::bigint THEN
        RETURN false;
      END IF;
    ELSE
      RETURN false;
  END CASE;

  -- Board stability.
  v_board_version := p_completeness->'board_version';
  CASE v_declaration->'board_version'->>'kind'
    WHEN 'token' THEN
      IF v_board_version IS DISTINCT FROM '{"kind": "token"}'::jsonb
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'version_token_sha256')
         )
         OR (
           SELECT pg_catalog.count(DISTINCT page.value->>'version_token_sha256')
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
         ) IS DISTINCT FROM 1 THEN
        RETURN false;
      END IF;
    WHEN 'first_page_reread' THEN
      v_reread := v_board_version->'reread';
      IF arena.leaderboard_exhaustion_keys(v_board_version) IS DISTINCT FROM ARRAY['kind', 'reread']
         OR v_board_version->>'kind' IS DISTINCT FROM 'first_page_reread'
         OR arena.leaderboard_exhaustion_keys(v_reread) IS DISTINCT FROM ARRAY[
              'http_status', 'request_sha256', 'response_sha256', 'row_keys_sha256'
            ]
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'request_sha256')
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'response_sha256')
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'row_keys_sha256')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_reread->'http_status')
         OR (v_reread->>'http_status')::integer NOT BETWEEN 200 AND 299
         OR v_reread->'row_keys_sha256' IS DISTINCT FROM v_pages->0->'row_keys_sha256'
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'version_token_sha256' IS DISTINCT FROM 'null'::jsonb
         ) THEN
        RETURN false;
      END IF;
    WHEN 'reported_total_drift' THEN
      -- A live board: the total every page reports, the distinct rows against
      -- the last total, and the duplicate rows each stay within the declared
      -- share of the last total, never above max_duplicate_rows.
      v_totals := v_board_version->'reported_totals';
      IF arena.leaderboard_exhaustion_keys(v_board_version) IS DISTINCT FROM
           ARRAY['kind', 'reported_totals']
         OR v_board_version->>'kind' IS DISTINCT FROM 'reported_total_drift'
         OR arena.leaderboard_exhaustion_keys(v_totals) IS DISTINCT FROM
            ARRAY['last', 'max', 'min']
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'min')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'max')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'last')
         OR (v_totals->>'last')::integer NOT BETWEEN
            (v_totals->>'min')::integer AND (v_totals->>'max')::integer THEN
        RETURN false;
      END IF;
      -- identity_merge declares max_duplicate_rows 0 and forbids any duplicate
      -- and any distinct-vs-total gap on its own (below); the drift share then
      -- bounds only how far the reported total may move between pages.
      v_allowance := CASE WHEN v_merge IS NULL THEN LEAST(
        (v_totals->>'last')::bigint
          * (v_declaration->'board_version'->>'max_drift_bps')::bigint / 10000,
        (v_declaration->>'max_duplicate_rows')::bigint
      ) ELSE
        (v_totals->>'last')::bigint
          * (v_declaration->'board_version'->>'max_drift_bps')::bigint / 10000
      END;
      -- A NULL allowance must refuse, never fall through to true.
      IF v_allowance IS NULL
         OR (v_totals->>'max')::bigint - (v_totals->>'min')::bigint > v_allowance
         OR pg_catalog.abs((v_totals->>'last')::bigint - (v_rows->>'distinct')::bigint) >
            v_allowance
         OR (v_rows->>'duplicate')::bigint > v_allowance
         -- identity_merge: the rows equal the last reported total exactly.
         OR (
           v_merge IS NOT NULL
           AND (v_rows->>'distinct')::bigint IS DISTINCT FROM (v_totals->>'last')::bigint
         )
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'version_token_sha256' IS DISTINCT FROM 'null'::jsonb
         ) THEN
        RETURN false;
      END IF;
    ELSE
      RETURN false;
  END CASE;

  RETURN true;
END
$function$;


-- Source configuration the reviewed capture requires (seeded values only).
UPDATE arena.sources AS source_row
   SET timeframes_native = ARRAY[7, 30, 90],
       timeframes_derived = ARRAY[]::integer[],
       expected_count = seed.expected_count
  FROM bitmart_capture_seed AS seed
 WHERE source_row.slug = seed.source_slug
   AND source_row.adapter_slug = seed.adapter_slug
   AND source_row.timeframes_native = ARRAY[7, 30]
   AND source_row.timeframes_derived = ARRAY[90]
   AND source_row.expected_count = 85;

INSERT INTO arena.metric_source_contracts (
  source_id,
  contract_version,
  metric,
  field_path,
  provenance,
  methodology_version,
  metric_set_id,
  timeframes,
  value_unit,
  currencies,
  required_raw_roles,
  source_payload_scope,
  max_freshness,
  max_window_end_lag
)
SELECT
  source_row.id,
  seed.contract_version,
  seed.metric,
  seed.field_path,
  seed.provenance,
  seed.methodology_version,
  seed.metric_set_id,
  seed.timeframes,
  seed.value_unit,
  seed.currencies,
  ARRAY['source_payload', 'population_manifest']::text[],
  'population_snapshot',
  interval '6 hours',
  interval '5 minutes'
FROM bitmart_metric_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY seed.source_slug, seed.metric;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id,
  completeness_contract,
  declaration
)
SELECT
  source_row.id,
  'arena.ingest.leaderboard-exhaustion-completeness@1',
  seed.declaration
FROM bitmart_capture_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY source_row.slug;

INSERT INTO arena.leaderboard_capture_contracts (
  source_id,
  capture_contract,
  adapter_slug,
  attempt_binding_contract,
  requires_runner_git_sha
)
SELECT
  source_row.id,
  'arena.ingest.leaderboard-acquisition-manifest@3',
  source_row.adapter_slug,
  'arena.ingest.leaderboard-acquisition-attempt-binding@1',
  true
FROM bitmart_capture_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY source_row.slug;

-- BEGIN serving continuity
-- Serving continuity: isolate every newly expected bitmart_futures board from
-- each season whose sealed serving head does not list it (see the header).
WITH newly_expected AS (
  SELECT DISTINCT
    head.season_id,
    expected.filter_source,
    head.score_cohort_id
  FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
  JOIN arena.freshness_expected_sources_internal(false) AS expected
    ON expected.season_id = head.season_id
  JOIN bitmart_capture_seed AS seed
    ON seed.source_slug = expected.registry_slug
  WHERE NOT (expected.filter_source = ANY (head.expected_sources))
),
isolated AS (
  INSERT INTO arena.leaderboard_publication_source_isolations (
    season_id,
    filter_source,
    reasons,
    first_isolated_at,
    isolated_at,
    score_cohort_id
  )
  SELECT
    newly.season_id,
    newly.filter_source,
    ARRAY['awaiting_first_capture']::text[],
    pg_catalog.statement_timestamp(),
    pg_catalog.statement_timestamp(),
    newly.score_cohort_id
  FROM newly_expected AS newly
  ORDER BY newly.season_id, newly.filter_source
  ON CONFLICT (season_id, filter_source) DO NOTHING
  RETURNING season_id, filter_source, score_cohort_id
)
INSERT INTO arena.leaderboard_publication_source_isolation_events (
  season_id,
  filter_source,
  action,
  reasons,
  score_cohort_id
)
SELECT
  isolated.season_id,
  isolated.filter_source,
  'isolated',
  ARRAY['awaiting_first_capture']::text[],
  isolated.score_cohort_id
FROM isolated
ORDER BY isolated.season_id, isolated.filter_source;
-- END serving continuity

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM bitmart_capture_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
   WHERE source_row.page_size IS DISTINCT FROM seed.page_size
      OR source_row.expected_count IS DISTINCT FROM seed.expected_count
      OR source_row.timeframes_native IS DISTINCT FROM ARRAY[7, 30, 90]
      OR source_row.timeframes_derived IS DISTINCT FROM ARRAY[]::integer[]
      OR source_row.serving_mode IS DISTINCT FROM 'serving'
      OR source_row.fetch_region IS DISTINCT FROM 'vps_sg'
      -- Tier-A refuses a V3 window without a reviewed population contract in
      -- the source's currency, so every native window must be covered.
      OR EXISTS (
        SELECT 1
          FROM pg_catalog.unnest(source_row.timeframes_native) AS window_days
         WHERE NOT EXISTS (
           SELECT 1
             FROM arena.metric_source_contracts AS contract
            WHERE contract.source_id = source_row.id
              AND contract.active
              AND contract.source_payload_scope = 'population_snapshot'
              AND window_days::smallint = ANY (contract.timeframes)
              AND source_row.currency = ANY (contract.currencies)
         )
      )
      OR (
        SELECT pg_catalog.count(*)
          FROM arena.metric_source_contracts AS contract
          JOIN bitmart_metric_seed AS metric_seed
            ON metric_seed.source_slug = source_row.slug
           AND metric_seed.metric = contract.metric
           AND metric_seed.field_path = contract.field_path
           AND metric_seed.methodology_version = contract.methodology_version
         WHERE contract.source_id = source_row.id AND contract.active
      ) <> (SELECT pg_catalog.count(*) FROM bitmart_metric_seed)
      OR NOT EXISTS (
        SELECT 1
          FROM arena.leaderboard_exhaustion_contracts AS contract
         WHERE contract.source_id = source_row.id
           AND contract.declaration = seed.declaration
      )
      OR NOT EXISTS (
        SELECT 1
          FROM arena.leaderboard_capture_contracts AS capture
         WHERE capture.source_id = source_row.id
           AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
           AND capture.adapter_slug = seed.adapter_slug
           AND capture.attempt_binding_contract =
               'arena.ingest.leaderboard-acquisition-attempt-binding@1'
           AND capture.requires_runner_git_sha
      )
      -- Every contract registered before stays valid.
      OR EXISTS (
        SELECT 1
          FROM arena.leaderboard_exhaustion_contracts AS contract
         WHERE NOT arena.leaderboard_exhaustion_declaration_valid(contract.declaration)
      );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitmart capture registration postflight failed: %', v_bad;
  END IF;

  -- BEGIN serving continuity postflight
  -- No serving head may now disagree with the expected set about bitmart.
  IF EXISTS (
    SELECT 1
      FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
      JOIN arena.freshness_expected_sources_internal(false) AS expected
        ON expected.season_id = head.season_id
      JOIN bitmart_capture_seed AS seed
        ON seed.source_slug = expected.registry_slug
     WHERE NOT (expected.filter_source = ANY (head.expected_sources))
  ) THEN
    RAISE EXCEPTION 'bitmart capture registration would leave a serving head without its expected set';
  END IF;
  -- END serving continuity postflight
END
$postflight$;

COMMIT;
