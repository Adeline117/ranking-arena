-- Migration: 20261212213409_bitget_bots_derived_7d_window.sql
-- Description: Let bitget_bots_futures and bitget_bots_spot declare a derived
--   7D window, accept its derived board entries, and set
--   timeframes_derived = {7} on both sources (#1067, #719 step 4a-2).
--
-- Why: owner decision 2026-12-05 (#719, plan A): Bitget bots are ranked on 7D
--   and 30D with the exchange's own window figures. 30D is the native
--   (TF-less) board: its rows carry no headline and the read side already
--   takes an attested profile value for such a row. 7D has no native board;
--   it is a derived board, ranked over the latest passed 30D members from
--   their attested 7D detail figures (the mechanism mexc_futures 30D uses).
--   The profile capture contracts for 7D / 30D are registered (20261204201842)
--   but the worker requests a profile window only when the source declares it
--   native or derived, and three guards pin "no derived window":
--     1. the worker startup gate and the adapter source contract (code; both
--        accept {} or {7} since #1068);
--     2. arena.sources CHECK sources_active_bitget_bots_canonical_board_contract
--        (timeframes_derived = {});
--     3. arena.guard_bitget_bot_leaderboard_entry (only 30D identity-only rows).
--   This file replaces 2 and 3 and sets the window.
--
-- ORDER (mandatory): apply only AFTER the worker release containing #1068
--   (9242e87ce) is the running release. An older worker's startup gate
--   requires timeframes_derived = [] for these sources and refuses to start
--   once this file is applied (as on 2026-11-26, #569). After this file the
--   worker must not be rolled back to a release before #1068.
--
-- What changes
--   - CHECK: timeframes_derived may be {} or {7}; every other pinned field is
--     unchanged (native {30}, page_size 20, boards, ...). 90 is never
--     derived: the exchange's "90" figure is cumulative since creation (#972).
--   - Entry guard: besides the native 30D identity-only row (unchanged), it
--     accepts a row of a derived 7D snapshot (is_derived, no RAW object) with
--     a roi or pnl headline, no win rate, and raw exactly
--     {derived: true, derived_sort, stats_as_of, profile_attempt_seq}. The
--     trader identity checks (bot kind, strategy, the exact meta.bot keys) are
--     the same for both. A derived 30D or 90D row, a native 7D row, or a
--     derived row without its attempt is refused.
--   - arena.sources: timeframes_derived = {7} on the two sources.
--
-- What does not change: the public ranking quarantine. No rank row, score
--   row, expected-source set or public reader includes these sources before
--   or after this file (their exclusions are keyed on the source, not on its
--   windows). The effect is on capture only: the worker starts requesting 7D
--   bot details with evidence and derive-boards starts building a 7D board.
--
-- POSTDEPLOY. Replay-safe: with the constraint, the function and the window
--   already in place it changes nothing. A missing or re-shaped source refuses
--   the whole migration.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.sources IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_sources integer;
BEGIN
  SELECT pg_catalog.count(*) INTO v_sources
    FROM arena.sources AS source_row
   WHERE source_row.slug IN ('bitget_bots_futures', 'bitget_bots_spot')
     AND source_row.adapter_slug = 'bitget_bots'
     AND source_row.status = 'active'
     AND source_row.timeframes_native IS NOT DISTINCT FROM ARRAY[30]::integer[]
     AND (
       source_row.timeframes_derived IS NOT DISTINCT FROM ARRAY[]::integer[]
       OR source_row.timeframes_derived IS NOT DISTINCT FROM ARRAY[7]::integer[]
     );
  IF v_sources <> 2 THEN
    RAISE EXCEPTION 'bitget_bots derived 7D window: expected the two canonical active bots sources, found %', v_sources;
  END IF;
  IF pg_catalog.to_regprocedure('arena.guard_bitget_bot_leaderboard_entry()') IS NULL THEN
    RAISE EXCEPTION 'bitget_bots derived 7D window requires the entry guard of 20261115013558';
  END IF;
END
$preflight$;

ALTER TABLE arena.sources
  DROP CONSTRAINT IF EXISTS sources_active_bitget_bots_canonical_board_contract;

ALTER TABLE arena.sources
  ADD CONSTRAINT sources_active_bitget_bots_canonical_board_contract
  CHECK (
    status <> 'active'
    OR (
      (
        slug <> ALL (
          ARRAY['bitget_bots_futures', 'bitget_bots_spot']::text[]
        )
        AND adapter_slug IS DISTINCT FROM 'bitget_bots'
      )
      OR (
        adapter_slug = 'bitget_bots'
        AND trader_kind_scope = 'bot'
        AND serving_mode = 'serving'
        AND currency = 'USDT'
        AND timeframes_native IS NOT DISTINCT FROM ARRAY[30]::integer[]
        AND (
          timeframes_derived IS NOT DISTINCT FROM ARRAY[]::integer[]
          OR timeframes_derived IS NOT DISTINCT FROM ARRAY[7]::integer[]
        )
        AND page_size IS NOT DISTINCT FROM 20
        AND pagination_kind IS NOT DISTINCT FROM 'numeric'
        AND (
          (
            slug = 'bitget_bots_futures'
            AND product_type = 'futures'
            AND meta->'boards' IS NOT DISTINCT FROM
              '["futures_grid", "futures_martingale"]'::jsonb
          )
          OR (
            slug = 'bitget_bots_spot'
            AND product_type = 'spot'
            AND meta->'boards' IS NOT DISTINCT FROM
              '["spot_grid", "spot_martingale"]'::jsonb
          )
        )
      )
    )
  ) NOT VALID;

ALTER TABLE arena.sources
  VALIDATE CONSTRAINT sources_active_bitget_bots_canonical_board_contract;

CREATE OR REPLACE FUNCTION arena.guard_bitget_bot_leaderboard_entry()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_source_id smallint;
  v_source_slug text;
  v_adapter_slug text;
  v_product_type text;
  v_snapshot_timeframe smallint;
  v_snapshot_scraped_at timestamptz;
  v_snapshot_is_derived boolean;
  v_snapshot_raw_object_id bigint;
  v_exchange_trader_id text;
  v_trader_kind text;
  v_bot_strategy text;
  v_bot_meta jsonb;
  v_expected_strategy_type integer;
BEGIN
  SELECT
    source_row.id,
    source_row.slug,
    source_row.adapter_slug,
    source_row.product_type,
    snapshot.timeframe,
    snapshot.scraped_at,
    snapshot.is_derived,
    snapshot.raw_object_id
  INTO
    v_source_id,
    v_source_slug,
    v_adapter_slug,
    v_product_type,
    v_snapshot_timeframe,
    v_snapshot_scraped_at,
    v_snapshot_is_derived,
    v_snapshot_raw_object_id
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.sources AS source_row
    ON source_row.id = snapshot.source_id
  WHERE snapshot.id = NEW.snapshot_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entry snapshot identity is missing';
  END IF;

  IF NOT (
    v_source_slug = ANY (
      ARRAY[
        'bitget_bots_futures',
        'bitget_bots_spot'
      ]::pg_catalog.text[]
    )
    OR v_adapter_slug = 'bitget_bots'
  ) THEN
    RETURN NEW;
  END IF;

  IF v_snapshot_timeframe <> NEW.timeframe
     OR v_snapshot_scraped_at IS DISTINCT FROM NEW.scraped_at THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entries require one exact 30D identity-only publication';
  END IF;

  -- Two publications exist (#1067, owner decision 2026-12-05, #719):
  --   native 30D  the TF-less board: membership only, no headline value (the
  --               card's figures are cumulative since creation);
  --   derived 7D  ranked from the bot's attested detail figures: no RAW
  --               object, a roi or pnl headline, never a win rate (the detail
  --               response has none per window).
  -- Nothing else: no 90D (the exchange's "90" figure is cumulative), no
  -- derived 30D, no native 7D.
  IF v_snapshot_is_derived THEN
    IF NEW.timeframe <> 7
       OR v_snapshot_raw_object_id IS NOT NULL
       OR (NEW.headline_roi IS NULL AND NEW.headline_pnl IS NULL)
       OR NEW.headline_win_rate IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'Bitget bot derived board entries require one exact 7D detail-ranked publication';
    END IF;
  ELSIF NEW.timeframe <> 30
     OR NEW.headline_roi IS NOT NULL
     OR NEW.headline_pnl IS NOT NULL
     OR NEW.headline_win_rate IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entries require one exact 30D identity-only publication';
  END IF;

  SELECT
    trader.exchange_trader_id,
    trader.trader_kind,
    trader.bot_strategy,
    trader.meta -> 'bot'
  INTO
    v_exchange_trader_id,
    v_trader_kind,
    v_bot_strategy,
    v_bot_meta
  FROM arena.traders AS trader
  WHERE trader.id = NEW.trader_id
    AND trader.source_id = v_source_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entry trader/source identity does not match';
  END IF;

  IF v_trader_kind <> 'bot'
     OR v_bot_strategy NOT IN ('grid', 'martingale')
     OR pg_catalog.jsonb_typeof(v_bot_meta) IS DISTINCT FROM 'object'
     OR NOT v_bot_meta ?& ARRAY[
       'exchange_bot_id',
       'product_id',
       'owner_account_id',
       'owner_name',
       'pair',
       'product_type',
       'strategy',
       'direction',
       'created_at_origin',
       'runtime_days',
       'profit_share_rate',
       'status'
     ]::pg_catalog.text[]
     OR v_bot_meta - ARRAY[
       'exchange_bot_id',
       'product_id',
       'owner_account_id',
       'owner_name',
       'pair',
       'product_type',
       'strategy',
       'direction',
       'created_at_origin',
       'runtime_days',
       'profit_share_rate',
       'status'
     ]::pg_catalog.text[] <> '{}'::pg_catalog.jsonb
     OR v_bot_meta ->> 'exchange_bot_id' IS DISTINCT FROM v_exchange_trader_id
     OR v_bot_meta ->> 'product_type' IS DISTINCT FROM v_product_type
     OR v_bot_meta ->> 'strategy' IS DISTINCT FROM v_bot_strategy THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entry trader identity is outside the canonical contract';
  END IF;

  v_expected_strategy_type := CASE
    WHEN v_product_type = 'spot' AND v_bot_strategy = 'grid' THEN 1
    WHEN v_product_type = 'futures' AND v_bot_strategy = 'grid' THEN 2
    WHEN v_product_type = 'spot' AND v_bot_strategy = 'martingale' THEN 3
    WHEN v_product_type = 'futures' AND v_bot_strategy = 'martingale' THEN 4
    ELSE NULL
  END;

  IF v_snapshot_is_derived THEN
    -- The derived row names where its figures came from, as derive-boards
    -- writes it: the sort metric, the stats timestamp and the profile
    -- attempt that attested them (arena.record_derived_leaderboard_evidence
    -- proves the attempt in the same transaction).
    IF pg_catalog.jsonb_typeof(NEW.raw) IS DISTINCT FROM 'object'
       OR NOT NEW.raw ?& ARRAY[
         'derived',
         'derived_sort',
         'stats_as_of',
         'profile_attempt_seq'
       ]::pg_catalog.text[]
       OR NEW.raw - ARRAY[
         'derived',
         'derived_sort',
         'stats_as_of',
         'profile_attempt_seq'
       ]::pg_catalog.text[] <> '{}'::pg_catalog.jsonb
       OR NEW.raw -> 'derived' IS DISTINCT FROM 'true'::pg_catalog.jsonb
       OR NEW.raw ->> 'derived_sort' NOT IN ('roi', 'pnl')
       OR pg_catalog.jsonb_typeof(NEW.raw -> 'stats_as_of') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(NEW.raw -> 'profile_attempt_seq') IS DISTINCT FROM 'number'
       OR NEW.raw ->> 'profile_attempt_seq' !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION USING
        ERRCODE = '23514',
        MESSAGE = 'Bitget bot derived board entry raw data must name its attested profile attempt';
    END IF;
    RETURN NEW;
  END IF;

  IF pg_catalog.jsonb_typeof(NEW.raw) IS DISTINCT FROM 'object'
     OR NOT NEW.raw ?& ARRAY[
       'strategyId',
       'strategyType',
       'productId',
       'strAccountId',
       'status'
     ]::pg_catalog.text[]
     OR NEW.raw - ARRAY[
       'strategyId',
       'strategyType',
       'productId',
       'strAccountId',
       'status'
     ]::pg_catalog.text[] <> '{}'::pg_catalog.jsonb
     OR pg_catalog.jsonb_typeof(NEW.raw -> 'strategyId') IS DISTINCT FROM 'string'
     OR NEW.raw ->> 'strategyId' IS DISTINCT FROM v_exchange_trader_id
     OR NEW.raw ->> 'strategyId' !~ '^[0-9]+$'
     OR pg_catalog.jsonb_typeof(NEW.raw -> 'strategyType') IS DISTINCT FROM 'number'
     OR NEW.raw -> 'strategyType' IS DISTINCT FROM
          pg_catalog.to_jsonb(v_expected_strategy_type)
     OR pg_catalog.jsonb_typeof(NEW.raw -> 'productId') NOT IN ('string', 'null')
     OR pg_catalog.jsonb_typeof(NEW.raw -> 'strAccountId') NOT IN ('string', 'null')
     OR pg_catalog.jsonb_typeof(NEW.raw -> 'status') NOT IN ('string', 'null')
     OR NEW.raw ->> 'productId' IS DISTINCT FROM v_bot_meta ->> 'product_id'
     OR NEW.raw ->> 'strAccountId' IS DISTINCT FROM v_bot_meta ->> 'owner_account_id'
     OR NEW.raw ->> 'status' IS DISTINCT FROM v_bot_meta ->> 'status' THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'Bitget bot board entry raw data must be the exact identity-only projection';
  END IF;

  RETURN NEW;
END
$function$;

ALTER FUNCTION arena.guard_bitget_bot_leaderboard_entry() OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.guard_bitget_bot_leaderboard_entry()
  FROM PUBLIC, anon, authenticated, service_role;

UPDATE arena.sources
   SET timeframes_derived = ARRAY[7]::integer[]
 WHERE slug IN ('bitget_bots_futures', 'bitget_bots_spot')
   AND adapter_slug = 'bitget_bots'
   AND timeframes_derived IS DISTINCT FROM ARRAY[7]::integer[];

DO $postflight$
BEGIN
  IF (
    SELECT pg_catalog.count(*)
      FROM arena.sources AS source_row
     WHERE source_row.slug IN ('bitget_bots_futures', 'bitget_bots_spot')
       AND source_row.adapter_slug = 'bitget_bots'
       AND source_row.timeframes_native IS NOT DISTINCT FROM ARRAY[30]::integer[]
       AND source_row.timeframes_derived IS NOT DISTINCT FROM ARRAY[7]::integer[]
  ) <> 2 THEN
    RAISE EXCEPTION 'bitget_bots derived 7D window postflight failed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid = 'arena.sources'::pg_catalog.regclass
       AND constraint_row.conname = 'sources_active_bitget_bots_canonical_board_contract'
       AND constraint_row.convalidated
  ) THEN
    RAISE EXCEPTION 'bitget_bots derived 7D window: the source contract is not validated';
  END IF;
END
$postflight$;

COMMIT;
