-- Migration: 20261202212443_bingx_futures_attempt_bound_capture_contract.sql
-- Description: Register attempt-bound V3 capture for `bingx_futures` (#711),
--   whose adapter now implements captureLeaderboard over the futures
--   "All Traders" board (exhausted mode, reported_total_pages).
--
-- Every row mirrors the code registry exactly:
--   * arena.metric_source_contracts          <- lib/metric-trust.ts
--     `bingx_futures` (per window: roi data.result[].rankStat.
--     strRecent{7,30,90}DaysRate source_normalized, pnl data.result[].
--     rankStat.cumulativeProfitLoss{7,30,90}d source_reported, USDT)
--   * arena.leaderboard_exhaustion_contracts <- BINGX_FUTURES_LEADERBOARD_EXHAUSTION
--     (lib/ingest/adapters/bingx): list data.result, row key
--     traderAccountGradeVO.uidAndApi, reported_total_pages end at data.total,
--     first-page re-read, no duplicate row
--   * arena.leaderboard_capture_contracts (manifest@3)
--
-- Why: bingx_futures had no captureLeaderboard, so every Tier-A run failed
--   before a session; its last snapshot is 2026-08-16 with 71 rows per window
--   (production read-only 2026-12-03 04:58Z). The legacy stream replayed the
--   page's default request (rankType=recommend, a 99-row curated list) from
--   pageId 1, although the board counts pages from 0.
--   Public-page probe 2026-12-03 (owner's browser, not signed in; figures in
--   #711): trader/search without rankType is the "All Traders" board. In the
--   two clean passes every page reported one total (1100; 1091), pageId
--   0..ceil(total/12)-1 held 8 to 12 rows each (1020; 1012 rows), the next
--   page was empty, and every row had a distinct
--   traderAccountGradeVO.uidAndApi ("{uid}_{apiIdentity}": a row is one
--   copy-trading account, and 7 of 1,005 users led two). The total is
--   therefore not the population (reported-total mode fails) and a short page
--   is not the end (short_page fails); the page count follows from the total,
--   as on bitmart_futures (20261130133327), whose proof this reuses unchanged.
--
-- ASSUMPTION, not proven: the rows missing against the total (80 and 79 in
--   the two clean passes) are rows the board hides after paging. No response
--   field reports them separately.
--
-- Known behaviour: the board is recomputed from time to time. A pass that
--   straddles a recompute sees its total change and rows repeat (one probed
--   pass: total 1100 -> 1090, 31 repeated rows); the proof refuses it and the
--   window is not published until a later clean pass. No drift allowance is
--   registered.
--
-- Windows: timeframes_native stays {7,30,90}, as phemex_futures: the board is
--   the 30-day board (filterDays 30 is in the signed request body) and each
--   row reports its 7/30/90-day figures in rankStat, so each window reads its
--   own source-reported field. The 7D and 90D windows are that board's
--   MEMBERS IN ITS ORDER with the window's values; they are NOT separately
--   ranked 7-day or 90-day boards. meta.blockers is not touched here: whether
--   native_window_boundary_unverified is resolved is a separate decision.
--
-- Currency: USDT rests on one fact only, rankStat.exchangeVo.accountEnum =
--   BINGX_SWAP_FUTURES (the USDⓢ-M perpetual account). The row has no
--   explicit currency field.
--
-- What:
--   * expected_count 2511 -> 1012: the visible accounts of the last clean
--     probed pass (2026-12-03, pass 5: 93 pages read, total 1091, 1012
--     distinct uidAndApi). The count gate counts visible rows, never the
--     hidden-inclusive total. page_size stays 12 (the probed page size the
--     derived page count depends on; the adapter refuses any other).
--   * the metric, exhaustion and V3 capture rows above.
--
-- Identity: traders captured from now on are accounts
--   (exchange_trader_id "{uid}_{apiIdentity}"). The rows stored by bare uid
--   before 2026-08-16 are not migrated or merged; they stop being refreshed.
--
-- Serving: bingx_futures is serving_mode 'shadow' (meta.rank_visibility
--   shadow, bingx-ranking-quarantine@1). arena.freshness_expected_sources_internal
--   admits only status 'active' AND serving_mode 'serving', so registering a
--   capture contract does not put bingx_futures into any expected set and no
--   serving head can disagree with it. This file therefore has no
--   serving-continuity step; it refuses unless bingx_futures is shadow.
--   Restoring collection does not put the source on a public board.
--
-- POSTDEPLOY, after 20261130133327 (the reported_total_pages validator and
-- proof). The worker release that ships the bingx capture must be deployed
-- before or with this file: until both are in place every bingx_futures
-- Tier-A run fails as it does now.
--
-- A validator that does not admit the declaration, a missing, re-adaptered,
-- non-shadow or re-configured bingx_futures, or an existing bingx_futures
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
CREATE TEMPORARY TABLE bingx_capture_seed (
  source_slug text PRIMARY KEY,
  adapter_slug text NOT NULL,
  page_size integer NOT NULL,
  expected_count integer NOT NULL,
  declaration jsonb NOT NULL
);

INSERT INTO bingx_capture_seed VALUES
  ('bingx_futures', 'bingx', 12, 1012,
   '{"completeness_mode": "exhausted", "list_path": ["data", "result"], "row_key_path": ["traderAccountGradeVO", "uidAndApi"], "end_signal": {"kind": "reported_total_pages", "path": ["data", "total"]}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}');

CREATE TEMPORARY TABLE bingx_metric_seed (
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

INSERT INTO bingx_metric_seed VALUES
  ('bingx_futures', 'bingx', '1', 'roi', 'data.result[].rankStat.strRecent7DaysRate', 'source_normalized', 'bingx-board-roi@1', 'bingx-board-roi-pnl@1', ARRAY[7]::smallint[], 'percent', ARRAY['USDT']::text[]),
  ('bingx_futures', 'bingx', '1', 'pnl', 'data.result[].rankStat.cumulativeProfitLoss7d', 'source_reported', 'bingx-board-pnl@1', 'bingx-board-roi-pnl@1', ARRAY[7]::smallint[], 'currency', ARRAY['USDT']::text[]),
  ('bingx_futures', 'bingx', '1', 'roi', 'data.result[].rankStat.strRecent30DaysRate', 'source_normalized', 'bingx-board-roi@1', 'bingx-board-roi-pnl@1', ARRAY[30]::smallint[], 'percent', ARRAY['USDT']::text[]),
  ('bingx_futures', 'bingx', '1', 'pnl', 'data.result[].rankStat.cumulativeProfitLoss30d', 'source_reported', 'bingx-board-pnl@1', 'bingx-board-roi-pnl@1', ARRAY[30]::smallint[], 'currency', ARRAY['USDT']::text[]),
  ('bingx_futures', 'bingx', '1', 'roi', 'data.result[].rankStat.strRecent90DaysRate', 'source_normalized', 'bingx-board-roi@1', 'bingx-board-roi-pnl@1', ARRAY[90]::smallint[], 'percent', ARRAY['USDT']::text[]),
  ('bingx_futures', 'bingx', '1', 'pnl', 'data.result[].rankStat.cumulativeProfitLoss90d', 'source_reported', 'bingx-board-pnl@1', 'bingx-board-roi-pnl@1', ARRAY[90]::smallint[], 'currency', ARRAY['USDT']::text[]);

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
    RAISE EXCEPTION 'bingx capture registration requires the capture, metric-contract and exhaustion registries (20261115141050)';
  END IF;

  -- The declaration needs the reported_total_pages end signal (20261130133327).
  -- No function is replaced here, so the validator is asked, not pinned.
  IF EXISTS (
    SELECT 1
      FROM bingx_capture_seed AS seed
     WHERE arena.leaderboard_exhaustion_declaration_valid(seed.declaration) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'bingx capture registration requires the reported_total_pages validator (20261130133327)';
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

  -- bingx_futures as production holds it (read-only 2026-12-03 04:58Z, #711):
  -- adapter bingx, active, shadow, USDT, page_size 12, expected_count 2511,
  -- native {7,30,90}, derived {}.
  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bingx_capture_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = seed.adapter_slug
        AND source_row.status = 'active'
        AND source_row.serving_mode = 'shadow'
        AND source_row.currency = 'USDT'
        AND source_row.page_size = seed.page_size
        AND source_row.expected_count = 2511
        AND source_row.timeframes_native = ARRAY[7, 30, 90]::integer[]
        AND source_row.timeframes_derived = ARRAY[]::integer[]
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bingx capture registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM arena.sources AS source_row
   WHERE source_row.slug IN (SELECT seed.source_slug FROM bingx_capture_seed AS seed)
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
    RAISE EXCEPTION 'bingx capture registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

UPDATE arena.sources AS source_row
   SET expected_count = seed.expected_count
  FROM bingx_capture_seed AS seed
 WHERE source_row.slug = seed.source_slug
   AND source_row.adapter_slug = seed.adapter_slug
   AND source_row.expected_count = 2511;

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
FROM bingx_metric_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY seed.source_slug, seed.timeframes, seed.metric;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id,
  completeness_contract,
  declaration
)
SELECT
  source_row.id,
  'arena.ingest.leaderboard-exhaustion-completeness@1',
  seed.declaration
FROM bingx_capture_seed AS seed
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
FROM bingx_capture_seed AS seed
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
    FROM bingx_capture_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
   WHERE source_row.page_size IS DISTINCT FROM seed.page_size
      OR source_row.expected_count IS DISTINCT FROM seed.expected_count
      OR source_row.serving_mode IS DISTINCT FROM 'shadow'
      OR source_row.timeframes_native IS DISTINCT FROM ARRAY[7, 30, 90]::integer[]
      OR source_row.timeframes_derived IS DISTINCT FROM ARRAY[]::integer[]
      OR EXISTS (
        SELECT 1
          FROM pg_catalog.unnest(source_row.timeframes_native) AS window_days
         WHERE (
           SELECT pg_catalog.count(*)
             FROM arena.metric_source_contracts AS contract
            WHERE contract.source_id = source_row.id
              AND contract.active
              AND contract.source_payload_scope = 'population_snapshot'
              AND window_days::smallint = ANY (contract.timeframes)
              AND source_row.currency = ANY (contract.currencies)
         ) <> 2
      )
      OR (
        SELECT pg_catalog.count(*)
          FROM arena.metric_source_contracts AS contract
          JOIN bingx_metric_seed AS metric_seed
            ON metric_seed.source_slug = source_row.slug
           AND metric_seed.metric = contract.metric
           AND metric_seed.field_path = contract.field_path
           AND metric_seed.methodology_version = contract.methodology_version
           AND metric_seed.timeframes = contract.timeframes
         WHERE contract.source_id = source_row.id AND contract.active
      ) <> (SELECT pg_catalog.count(*) FROM bingx_metric_seed)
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
      OR EXISTS (
        SELECT 1
          FROM arena.leaderboard_exhaustion_contracts AS contract
         WHERE NOT arena.leaderboard_exhaustion_declaration_valid(contract.declaration)
      );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bingx capture registration postflight failed: %', v_bad;
  END IF;
END
$postflight$;

COMMIT;
