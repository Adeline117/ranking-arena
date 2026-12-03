-- Migration: 20261201005542_register_bitget_futures_signed_boundary_v4_capture_contract.sql
-- Description: Register bitget_futures for attempt-bound V4 capture with its
--   signed_boundary exhaustion contract (#715, #805), keep every season
--   serving while it waits for its first capture, and acknowledge its new
--   count level.
--
-- Every row mirrors the code registry exactly:
--   * arena.leaderboard_exhaustion_contracts <- BITGET_FUTURES_LEADERBOARD_EXHAUSTION
--     (lib/ingest/adapters/bitget/index.ts): list data.rows, row key
--     portfolioId (traderUid when absent), signed_boundary on the profit_rate
--     column of itemVoList, segment_reread, no duplicate row, one row per
--     traderUid (best rank)
--   * arena.leaderboard_capture_contracts (manifest@4): the bitget adapter's
--     leaderboardAcquisitionContractFor(bitget_futures), two partitions
--     roi_desc / roi_asc
--
-- Why: the worker release with #764 reads bitget_futures in two ROI-signed
--   segments and asks for its exact V4 registration before any session; with
--   none, every Tier-A run fails with "v4 capture contract is not exactly
--   registered" and the source stays unsupported (out of the expected set).
--   The proof (20261130132622) and the V4 outcome check (20261130140429) are
--   in place; this registers the source with them.
--
-- Serving continuity (2026-11-29 P0, #508): bitget_futures is active and
--   serving, so registering its capture contract puts it into
--   arena.freshness_expected_sources_internal at once, while every sealed
--   serving head still carries the expected set of its own publication. In
--   the same transaction, every season whose serving head does not list a
--   newly expected bitget_futures board gets a publication isolation row with
--   reason awaiting_first_capture and the head's cohort, plus its 'isolated'
--   event (as 20261130133327). The next publication clears and rewrites the
--   season's isolation rows as usual: bitget_futures stays isolated until a
--   capture of it is fresh. bitget_futures is a core source
--   (arena.rank_publication_core_sources()); while it was unsupported it
--   already counted as declared and never current, so the every-core-source
--   rule reads the same.
--
-- Count baseline: Tier-A V4 publication passes no count baseline generation
--   and no population proof (lib/ingest/serving/publish.ts:513,
--   countPopulationProof needs metric-trust preparation, which V4 never has),
--   so the first captures are judged against the median of the source's last
--   seven passing legacy snapshots (lib/ingest/staging/count-check.ts, no age
--   limit on the passing read). Those (last 2026-08) counted the whole board
--   to its served end, zero-activity tail included; the new scope is the
--   traders whose ROI is not zero. A sustained level well below that median is
--   a downward shift, which only an operator acknowledgement can adopt for an
--   unproven count. meta.count_shift_ack is set to the accepted rows of the
--   2026-11-30 probe (in scope minus traders merged to one row): 7D 491 + 459
--   - 5 = 945, 30D 405 + 701 - 7 = 1,099, 90D 588 + 1,044 - 6 = 1,626. The
--   ack adopts a level only after three consistent recent crawls within 10%
--   of it (count-check.ts SHIFT_CONFIRM_CRAWLS / SHIFT_MAX_SPREAD_PCT), and
--   only crawls whose signed_boundary proof holds are published at all, so it
--   cannot admit a truncated read. If the board moved more than 10% by then,
--   the snapshot records count_shift_pending.proposed_baseline and the ack is
--   re-set to it as before.
--
-- Worker start gate: worker/src/ingest/attempt-bound-capture-readiness.ts
--   reads every manifest@4 registration. Before #805 it required exactly the
--   two Bitget bot sources; the worker release that accepts an exact
--   bitget_futures third row (#805) must serve on every node before this file,
--   or a worker restart fails closed. The source shape checked below is the
--   one that gate requires. No table, column, constraint, trigger or function
--   changes: only rows are inserted and one meta key of arena.sources is set.
--
-- POSTDEPLOY, after 20261130132622 (the proof), 20261130133327 (the current
-- validator) and 20261130140429 (V4 outcomes), and after the worker release
-- that captures bitget_futures in V4 and accepts it at the start gate.
--
-- A missing or re-configured bitget_futures, an existing registration
-- (including a replay), an existing count acknowledgement, or a database
-- without the proof or the V4 outcome check refuses the whole migration.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.sources IN SHARE ROW EXCLUSIVE MODE;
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

-- Session-local seed (pg_temp); it disappears with the applying session.
CREATE TEMPORARY TABLE bitget_futures_capture_seed (
  source_slug text PRIMARY KEY,
  adapter_slug text NOT NULL,
  page_size integer NOT NULL,
  declaration jsonb NOT NULL,
  count_shift_ack jsonb NOT NULL
);

INSERT INTO bitget_futures_capture_seed VALUES
  ('bitget_futures', 'bitget', 30,
   '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["portfolioId"], "row_key_fallback_path": ["traderUid"], "end_signal": {"kind": "signed_boundary", "value_column": {"list_path": ["itemVoList"], "match_path": ["showColumnCode"], "match_value": "profit_rate", "value_path": ["comparedValue"]}}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0, "identity_merge": {"kind": "best_rank", "identity_path": ["traderUid"]}}',
   '{"7": 945, "30": 1099, "90": 1626}');

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF pg_catalog.to_regclass('arena.leaderboard_capture_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_exhaustion_contracts') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_declaration_valid(jsonb)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_signed_boundary_holds(jsonb,integer,jsonb,text,integer,text,integer,integer,integer,integer)'
     ) IS NULL THEN
    RAISE EXCEPTION 'bitget_futures registration requires the signed_boundary proof (20261130132622)';
  END IF;

  IF pg_catalog.to_regclass('arena.public_ranked_leaderboard_serving_heads') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_publication_source_isolations') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_publication_source_isolation_events') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.freshness_expected_sources_internal(boolean)'
     ) IS NULL THEN
    RAISE EXCEPTION 'bitget_futures registration requires the serving heads, publication isolation (20261113011058) and the capture-gated expected set (20261118113759)';
  END IF;

  -- The exhausted-outcome check must be the 20261130140429 body (a V4
  -- attempt holds only with a signed_boundary declaration); with an earlier
  -- body a V4 capture is never bound to a publication.
  IF pg_catalog.to_regprocedure('arena.leaderboard_outcome_exhaustion_holds(bigint)') IS NULL
     OR (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_outcome_exhaustion_holds(bigint)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM '018672fda8635a2564b74f857075aa4538d6909597afd6ebc0305fd2926f6d70' THEN
    RAISE EXCEPTION 'bitget_futures registration requires the V4 exhausted-outcome check (20261130140429)';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid = 'arena.leaderboard_capture_contracts'::pg_catalog.regclass
       AND constraint_row.conname = 'leaderboard_capture_contracts_capture_contract_check'
       AND pg_catalog.strpos(
             pg_catalog.pg_get_constraintdef(constraint_row.oid),
             'arena.ingest.leaderboard-acquisition-manifest@4'
           ) > 0
  ) THEN
    RAISE EXCEPTION 'capture registry does not admit manifest V4 (20260729012000)';
  END IF;

  IF EXISTS (
    SELECT 1 FROM bitget_futures_capture_seed AS seed
     WHERE NOT arena.leaderboard_exhaustion_declaration_valid(seed.declaration)
  ) THEN
    RAISE EXCEPTION 'bitget_futures registration requires a validator that accepts signed_boundary (20261130132622)';
  END IF;

  -- bitget_futures as the worker start gate requires it (#805) and the
  -- 20260610223356 seed made it: the bitget UTA futures board, human
  -- traders, USDT, native {7,30,90}, 30-row numeric pages, no bot boards;
  -- active and serving (Tier-A fails it today only for want of this
  -- registration).
  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bitget_futures_capture_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
       JOIN arena.exchanges AS exchange_row ON exchange_row.id = source_row.exchange_id
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = seed.adapter_slug
        AND exchange_row.slug = 'bitget'
        AND source_row.product_type = 'futures'
        AND source_row.trader_kind_scope = 'human'
        AND source_row.status = 'active'
        AND source_row.serving_mode = 'serving'
        AND source_row.currency = 'USDT'
        AND source_row.page_size = seed.page_size
        AND source_row.pagination_kind = 'numeric'
        AND source_row.timeframes_native = ARRAY[7, 30, 90]
        AND source_row.timeframes_derived = ARRAY[]::integer[]
        AND source_row.meta->'boards' IS NULL
        AND source_row.cadence_tier_a > interval '0 seconds'
        AND source_row.cadence_tier_a <= interval '7 days'
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget_futures registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(DISTINCT source_row.slug, ', ' ORDER BY source_row.slug)
    INTO v_bad
    FROM arena.sources AS source_row
   WHERE source_row.slug IN (SELECT seed.source_slug FROM bitget_futures_capture_seed AS seed)
     AND (
       EXISTS (
         SELECT 1 FROM arena.leaderboard_capture_contracts AS capture
          WHERE capture.source_id = source_row.id
       )
       OR EXISTS (
         SELECT 1 FROM arena.leaderboard_exhaustion_contracts AS contract
          WHERE contract.source_id = source_row.id
       )
     );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget_futures registration already exists for: %', v_bad;
  END IF;

  -- An acknowledgement the owner already set for any of these windows is
  -- theirs; this file never overwrites one.
  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bitget_futures_capture_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
   WHERE source_row.meta ? 'count_shift_ack'
     AND (
       pg_catalog.jsonb_typeof(source_row.meta->'count_shift_ack') <> 'object'
       OR (source_row.meta->'count_shift_ack') ?| ARRAY['7', '30', '90']
     );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget_futures registration found an existing count acknowledgement: %', v_bad;
  END IF;
END
$preflight$;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id,
  completeness_contract,
  declaration
)
SELECT
  source_row.id,
  'arena.ingest.leaderboard-exhaustion-completeness@1',
  seed.declaration
FROM bitget_futures_capture_seed AS seed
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
  'arena.ingest.leaderboard-acquisition-manifest@4',
  source_row.adapter_slug,
  'arena.ingest.leaderboard-acquisition-attempt-binding@1',
  true
FROM bitget_futures_capture_seed AS seed
JOIN arena.sources AS source_row
  ON source_row.slug = seed.source_slug
 AND source_row.adapter_slug = seed.adapter_slug
ORDER BY source_row.slug;

-- The count level of the new scope (see the header). Other meta keys and any
-- acknowledgement of another window are kept.
UPDATE arena.sources AS source_row
   SET meta = pg_catalog.jsonb_set(
         source_row.meta,
         '{count_shift_ack}',
         COALESCE(source_row.meta->'count_shift_ack', '{}'::jsonb) || seed.count_shift_ack,
         true
       )
  FROM bitget_futures_capture_seed AS seed
 WHERE source_row.slug = seed.source_slug
   AND source_row.adapter_slug = seed.adapter_slug;

-- BEGIN serving continuity
-- Serving continuity: isolate every newly expected bitget_futures board from
-- each season whose sealed serving head does not list it (see the header).
WITH newly_expected AS (
  SELECT DISTINCT
    head.season_id,
    expected.filter_source,
    head.score_cohort_id
  FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
  JOIN arena.freshness_expected_sources_internal(false) AS expected
    ON expected.season_id = head.season_id
  JOIN bitget_futures_capture_seed AS seed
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
    FROM bitget_futures_capture_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
   WHERE NOT EXISTS (
        SELECT 1
          FROM arena.leaderboard_exhaustion_contracts AS contract
         WHERE contract.source_id = source_row.id
           AND contract.completeness_contract =
               'arena.ingest.leaderboard-exhaustion-completeness@1'
           AND contract.declaration = seed.declaration
      )
      -- Exactly one capture registration: the V4 one the worker asks for.
      OR (
        SELECT pg_catalog.count(*)
          FROM arena.leaderboard_capture_contracts AS capture
         WHERE capture.source_id = source_row.id
      ) <> 1
      OR NOT EXISTS (
        SELECT 1
          FROM arena.leaderboard_capture_contracts AS capture
         WHERE capture.source_id = source_row.id
           AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@4'
           AND capture.adapter_slug = seed.adapter_slug
           AND capture.attempt_binding_contract =
               'arena.ingest.leaderboard-acquisition-attempt-binding@1'
           AND capture.requires_runner_git_sha
      )
      OR NOT arena.leaderboard_capture_contract_registered(
        source_row.id::integer, source_row.adapter_slug
      )
      OR ((source_row.meta->'count_shift_ack') @> seed.count_shift_ack) IS NOT TRUE
      -- Every contract registered before stays valid.
      OR EXISTS (
        SELECT 1
          FROM arena.leaderboard_exhaustion_contracts AS contract
         WHERE NOT arena.leaderboard_exhaustion_declaration_valid(contract.declaration)
      );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget_futures registration postflight failed: %', v_bad;
  END IF;

  -- The only manifest@4 registrations are the two Bitget bot sources and
  -- bitget_futures (the set the worker start gate accepts).
  IF EXISTS (
    SELECT 1
      FROM arena.leaderboard_capture_contracts AS capture
      JOIN arena.sources AS source_row ON source_row.id = capture.source_id
     WHERE capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@4'
       AND source_row.slug <> ALL (
         ARRAY['bitget_bots_futures', 'bitget_bots_spot', 'bitget_futures']::text[]
       )
  ) THEN
    RAISE EXCEPTION 'bitget_futures registration postflight found another V4 registration';
  END IF;

  -- BEGIN serving continuity postflight
  -- No serving head may now disagree with the expected set about bitget_futures.
  IF EXISTS (
    SELECT 1
      FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
      JOIN arena.freshness_expected_sources_internal(false) AS expected
        ON expected.season_id = head.season_id
      JOIN bitget_futures_capture_seed AS seed
        ON seed.source_slug = expected.registry_slug
     WHERE NOT (expected.filter_source = ANY (head.expected_sources))
  ) THEN
    RAISE EXCEPTION 'bitget_futures registration would leave a serving head without its expected set';
  END IF;
  -- END serving continuity postflight
END
$postflight$;

COMMIT;
