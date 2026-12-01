-- Migration: 20261130113155_gtrade_attempt_bound_capture_contract.sql
-- Description: Register attempt-bound V3 capture for `gtrade` (#724), whose
--   adapter now implements captureLeaderboard (exhausted mode, one verbatim
--   window response re-read once).
--
-- Every row mirrors the code registry exactly:
--   * arena.metric_source_contracts          <- lib/metric-trust.ts `gtrade`
--     (pnl only, [].total_pnl_usd, 7/30/90 days, USDC; no ROI basis exists)
--   * arena.leaderboard_exhaustion_contracts <- GTRADE_LEADERBOARD_EXHAUSTION
--     (lib/ingest/adapters/gtrade): list_path [] (the payload is the row
--     array), short_page end, first-page re-read, no duplicate row
--   * arena.leaderboard_capture_contracts (manifest@3)
--
-- Why: gtrade had no captureLeaderboard, so every Tier-A run failed before a
--   session ("adapter has no attempt-bound capture implementation") and the
--   shadow source collected nothing. GET /api/leaderboard/{7|30|90}?chainId
--   answers one window's whole published board (top 25 wallets by USD PnL;
--   spec #34: 35 wallets across the three windows) as a bare JSON array with
--   no pagination (public probe 2026-11-30: limit/offset/page ignored,
--   identical bytes on a re-read, the same wallets as /api/leaderboard/all).
--   Complete means that whole published board, not every gTrade wallet.
--
-- What:
--   * arena.leaderboard_exhaustion_declaration_valid also accepts list_path
--     [] (the payload itself is the row array). Every other path (row key,
--     end-signal path, version-token path, identity path) still needs at
--     least one segment, and every declaration valid before is valid with the
--     same result. Mirrors leaderboardExhaustionDeclarationSchema
--     (lib/ingest/acquisition-exhaustion.ts). The proof function
--     (leaderboard_exhaustion_completeness_holds) never reads list_path and is
--     unchanged.
--   * gtrade page_size 25 -> 1000: the short-page proof compares the one
--     response with the source's page_size, a declared ceiling far above the
--     25-row board (as hyperliquid); the adapter refuses any other value.
--     expected_count (25) stays: it is the real board size.
--   * the metric, exhaustion and V3 capture rows above.
--
-- Serving: gtrade is serving_mode 'shadow'. arena.freshness_expected_sources_internal
--   admits only status 'active' AND serving_mode 'serving', so registering a
--   capture contract does not put gtrade into any expected set (production
--   read-only 2026-11-30: 56 expected rows, none for gtrade or bitfinex), and
--   no serving head can disagree with it. This file therefore has no
--   serving-continuity step; it refuses unless gtrade is shadow.
--
-- POSTDEPLOY, after 20261127101312 (whose declaration_valid body this
-- replaces) and 20261115160917, before 20261111192134. The worker release
-- that ships the gtrade capture must be deployed before or with this file:
-- until both are in place every gtrade Tier-A run fails as it does now.
--
-- A replaced body that is not the reviewed 20261127101312 one, a missing,
-- re-adaptered, non-shadow or re-configured gtrade, or an existing gtrade
-- registration (including a replay) refuses the whole migration.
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

-- Session-local seeds (pg_temp); they disappear with the applying session.
CREATE TEMPORARY TABLE gtrade_capture_seed (
  source_slug text PRIMARY KEY,
  adapter_slug text NOT NULL,
  page_size integer NOT NULL,
  declaration jsonb NOT NULL
);

INSERT INTO gtrade_capture_seed VALUES
  ('gtrade', 'gtrade', 1000,
   '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}');

CREATE TEMPORARY TABLE gtrade_metric_seed (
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

INSERT INTO gtrade_metric_seed VALUES
  ('gtrade', 'gtrade', '1', 'pnl', '[].total_pnl_usd', 'source_reported', 'gtrade-board-pnl@1', 'gtrade-board-roi-pnl@1', ARRAY[7, 30, 90]::smallint[], 'currency', ARRAY['USDC']::text[]);

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF pg_catalog.to_regclass('arena.metric_source_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_capture_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_exhaustion_contracts') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_declaration_valid(jsonb)'
     ) IS NULL THEN
    RAISE EXCEPTION 'gtrade capture registration requires the capture, metric-contract and exhaustion registries (20261115141050)';
  END IF;

  -- The replaced function must be its exact 20261127101312 body.
  IF (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_exhaustion_declaration_valid(jsonb)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM '470ab4cfd56123fc80efbd10d917ad57a2fb5ac91735a685a68754fd58af7ef7' THEN
    RAISE EXCEPTION 'gtrade capture registration requires the 20261127101312 exhaustion declaration validator';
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

  -- gtrade as production holds it (read-only 2026-11-30): adapter gtrade,
  -- active, shadow, USDC, page_size 25.
  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM gtrade_capture_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = seed.adapter_slug
        AND source_row.serving_mode = 'shadow'
        AND source_row.currency = 'USDC'
        AND source_row.page_size = 25
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'gtrade capture registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM arena.sources AS source_row
   WHERE source_row.slug IN (SELECT seed.source_slug FROM gtrade_capture_seed AS seed)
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
    RAISE EXCEPTION 'gtrade capture registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

-- Validator: the 20261127101312 body with list_path [] admitted.
CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT COALESCE(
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
$function$;

-- Source configuration the reviewed capture requires (seeded value only).
UPDATE arena.sources AS source_row
   SET page_size = seed.page_size
  FROM gtrade_capture_seed AS seed
 WHERE source_row.slug = seed.source_slug
   AND source_row.adapter_slug = seed.adapter_slug
   AND source_row.page_size = 25;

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
FROM gtrade_metric_seed AS seed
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
FROM gtrade_capture_seed AS seed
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
FROM gtrade_capture_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY source_row.slug;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM gtrade_capture_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
   WHERE source_row.page_size IS DISTINCT FROM seed.page_size
      OR source_row.serving_mode IS DISTINCT FROM 'shadow'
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
          JOIN gtrade_metric_seed AS metric_seed
            ON metric_seed.source_slug = source_row.slug
           AND metric_seed.metric = contract.metric
           AND metric_seed.field_path = contract.field_path
           AND metric_seed.methodology_version = contract.methodology_version
         WHERE contract.source_id = source_row.id AND contract.active
      ) <> (SELECT pg_catalog.count(*) FROM gtrade_metric_seed)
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
    RAISE EXCEPTION 'gtrade capture registration postflight failed: %', v_bad;
  END IF;
END
$postflight$;

COMMIT;
