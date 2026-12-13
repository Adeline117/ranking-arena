-- Migration: 20261204194819_register_mexc_profile_capture_contract_v3.sql
-- Description: Register mexc_futures-profile-capture@3 (mdd, pnl, roi, sharpe,
--   total_positions, win_rate at 30D and 90D) in
--   arena.profile_capture_contracts, next to the @1 row of 20261201102006 and
--   the @2 row of 20261204140109 (#953).
--
-- DEPLOY ORDER (mandatory): apply this migration BEFORE the worker release
--   that carries mexc_futures-profile-capture@3.
--   - Applied first it is inert: the running @2 worker starts its attempts
--     with the @2 name and hash, which resolve to the untouched @2 row; no
--     reader looks at the @3 row until a worker cites it.
--   - A @3 worker released before this migration has every attempt start
--     refused ("is not registered for source"), writes its profiles
--     unattested, and derive-boards finds no registered window for the code
--     contract: the mexc_futures 30D and 90D boards that @2 serves would
--     leave the public leaderboard until this migration is applied. Never
--     release in that order.
--
-- Why: publication outputs a profile's Sharpe ratio, drawdown, trade count
--   and win rate only when the value has profile evidence, and a value has
--   profile evidence only when the registered contract lists the metric. @1
--   and @2 list roi and pnl, so those four columns are stored for
--   mexc_futures and never published (#953). They were left out because one
--   recorded window could not show that they move with the window. The two
--   production captures of one trader (uid 98113466) that #924 recorded
--   verbatim from arena.raw_objects 6964716 (THIRTY_DAYS) and 6964725
--   (NINETY_DAYS), 21 seconds apart
--   (lib/ingest/adapters/mexc/__tests__/fixtures/recorded-98113466-30d.json
--   and recorded-98113466-90d.json), show it:
--     sharpRatio   3.6403 / 4.0587
--     maxDrawdown  0.0867 / 0.2413
--     openTimes    879    / 2350
--     winRate      0.678  / 0.674 (= winTimes / openTimes of each window,
--                  596 / 879 and 1584 / 2350; lifetime totalWinRate is
--                  0.6765 in both)
--   while the fields that do not belong to the requested window are identical
--   in both. The parser read no Sharpe ratio before (it stored NULL); the
--   worker release that carries @3 reads trader.data.sharpRatio.
--
-- The row mirrors the code contract exactly
--   (lib/ingest/adapters/mexc/profile-capture-contract.ts): capture_contract
--   name, the strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Every metric is the exchange's own value for the requested
--   window (provenance native); nothing Arena computes is registered:
--     mexc_futures (lib/ingest/adapters/mexc)  30, 90
--       roi             = trader.data.roi x100
--       pnl             = trader.data.pnl
--       sharpe          = trader.data.sharpRatio
--       mdd             = trader.data.maxDrawdown x100
--       win_rate        = trader.data.winRate x100
--       total_positions = trader.data.openTimes
--       (GET copyFutures/api/v1/trader with intervalType=THIRTY_DAYS /
--        NINETY_DAYS)
--   The copier count stays unregistered (not a value of the window). 7D is
--   the native board and needs no profile evidence.
--
-- Coexistence, not replacement: the registry key is
--   (source_id, capture_contract) and its rows are append-only, so @3 is a
--   third row and @1 and @2 stay exactly as registered. They must stay:
--   production attempts cite them (foreign key, ON DELETE RESTRICT), the
--   completion RPC resolves an attempt's contract by
--   (source_id, capture_contract) of that attempt, and the stats attested
--   under them keep their evidence. Every reader of the registry is keyed by
--   the contract name: the start RPC by (source, name, sha256, timeframe),
--   the completion RPC by (source, name of the attempt), derive-boards by
--   (source, name and sha256 of the worker's code contract). Derived-board
--   proof is per attempt, not per contract version, so a row attested under
--   @2 and one attested under @3 are equally proven for roi and pnl. An
--   attempt opened under @2 before this migration can still be completed
--   after it.
--
-- Public serving: arena.profile_capture_contracts is not read by the expected
--   set (arena.freshness_expected_sources_internal /
--   public.arena_freshness_expected_sources(), 20261118113759, which read
--   arena.sources, arena.exchanges, arena.leaderboard_capture_contracts and
--   the isolation table) nor by the serving readers of 20261124114140, so
--   this insert cannot change which sources a sealed head expects (the #508
--   failure mode of a leaderboard capture registration). The PG17 proof
--   register-mexc-profile-capture-contract-v3.pg17.sh seals every season with
--   mexc_futures serving and shows the expected set and every season's public
--   rows unchanged by this migration, with a control case that does empty
--   serving.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, the source exists with its reviewed adapter and
--   product type, and the source holds exactly two registered contracts that
--   are exactly the reviewed @1 row (name, sha256, {30}, {pnl,roi}) and the
--   reviewed @2 row (name, sha256, {30,90}, {pnl,roi}). So a replay (three
--   rows already), a missing @1 or @2 (20261201102006 / 20261204140109 not
--   applied) and a drifted @1 or @2 are each refused. Then it inserts the row
--   and checks that exactly one row landed and the source holds exactly the
--   three reviewed rows. Inserts only; no table, column, index, trigger,
--   function or grant changes, and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not read
--   arena.profile_capture_contracts).
--
-- Rollback: scripts/maintenance/rollbacks/20261204194819_register_mexc_profile_capture_contract_v3.rollback.sql
--   (only while no attempt cites @3; the registry is append-only). It removes
--   the @3 row only and never touches @1 or @2.
--
-- POSTDEPLOY, directly after 20261204140109 (its preflight requires that
--   file's row) and before 20261111192134. It touches no table 192134 guards.
--   "Postdeploy" names the runner phase only; within the release this file is
--   applied before the @3 worker, as the DEPLOY ORDER paragraph above states.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('arena.profile_capture_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.profile_acquisition_attempts') IS NULL THEN
    RAISE EXCEPTION 'mexc profile capture contract @3 registration requires 20261116215328';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'arena.profile_capture_contracts'::regclass
      AND trigger_row.tgname = 'profile_capture_contracts_reject_row_mutation'
      AND trigger_row.tgenabled = 'O'
      AND NOT trigger_row.tgisinternal
  ) THEN
    RAISE EXCEPTION 'arena.profile_capture_contracts is not the append-only registry of 20261116215328';
  END IF;
END
$preflight$;

LOCK TABLE arena.sources IN SHARE MODE;
LOCK TABLE arena.profile_capture_contracts IN SHARE ROW EXCLUSIVE MODE;

DO $register$
DECLARE
  c_source_slug constant text := 'mexc_futures';
  c_adapter_slug constant text := 'mexc';
  c_product_type constant text := 'futures';
  -- The reviewed rows of 20261201102006 and 20261204140109; they must be the
  -- only ones, and they stay.
  c_v1_capture_contract constant text := 'mexc_futures-profile-capture@1';
  c_v1_contract_sha256 constant text :=
    'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7';
  c_v1_timeframes constant smallint[] := '{30}';
  c_v2_capture_contract constant text := 'mexc_futures-profile-capture@2';
  c_v2_contract_sha256 constant text :=
    '527b93274cc62f5e3cb547c81456bbdd9111ddd86cfe534d0b5d272584825c64';
  c_v2_timeframes constant smallint[] := '{30,90}';
  c_prior_attestable_metrics constant text[] := '{pnl,roi}';
  -- The row this migration adds.
  c_capture_contract constant text := 'mexc_futures-profile-capture@3';
  c_contract_sha256 constant text :=
    '95abd83e4da1a825493ce9f8e9dcbe636ffc3bb1c58689134f20627239706688';
  c_timeframes constant smallint[] := '{30,90}';
  c_attestable_metrics constant text[] :=
    '{mdd,pnl,roi,sharpe,total_positions,win_rate}';
  v_before bigint;
  v_after bigint;
  v_source arena.sources%ROWTYPE;
BEGIN
  SELECT pg_catalog.count(*) INTO v_before FROM arena.profile_capture_contracts;

  SELECT * INTO v_source FROM arena.sources WHERE slug = c_source_slug;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile capture contract source % does not exist', c_source_slug;
  END IF;
  IF v_source.adapter_slug IS DISTINCT FROM c_adapter_slug THEN
    RAISE EXCEPTION 'profile capture contract source % uses adapter %, reviewed %',
      c_source_slug, v_source.adapter_slug, c_adapter_slug;
  END IF;
  IF v_source.product_type IS DISTINCT FROM c_product_type THEN
    RAISE EXCEPTION 'profile capture contract source % is product type %, reviewed %',
      c_source_slug, v_source.product_type, c_product_type;
  END IF;

  -- Exact pre-state: the reviewed @1 and @2 rows and nothing else for the source.
  IF (
    SELECT pg_catalog.count(*)
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
  ) <> 2 OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_v1_capture_contract
      AND contract.contract_sha256 = c_v1_contract_sha256
      AND contract.timeframes = c_v1_timeframes
      AND contract.attestable_metrics = c_prior_attestable_metrics
  ) OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_v2_capture_contract
      AND contract.contract_sha256 = c_v2_contract_sha256
      AND contract.timeframes = c_v2_timeframes
      AND contract.attestable_metrics = c_prior_attestable_metrics
  ) THEN
    RAISE EXCEPTION
      'source % does not hold exactly the reviewed % and % registrations of 20261201102006 and 20261204140109; refusing',
      c_source_slug, c_v1_capture_contract, c_v2_capture_contract;
  END IF;

  INSERT INTO arena.profile_capture_contracts
    (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES
    (v_source.id, c_capture_contract, c_contract_sha256, c_timeframes, c_attestable_metrics);

  -- Postflight: exactly the one row landed, and the source holds exactly the
  -- three reviewed rows.
  SELECT pg_catalog.count(*) INTO v_after FROM arena.profile_capture_contracts;
  IF v_after <> v_before + 1 THEN
    RAISE EXCEPTION 'profile capture contract registration changed % rows, expected 1',
      v_after - v_before;
  END IF;
  IF (
    SELECT pg_catalog.count(*)
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
  ) <> 3 OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_v1_capture_contract
      AND contract.contract_sha256 = c_v1_contract_sha256
      AND contract.timeframes = c_v1_timeframes
      AND contract.attestable_metrics = c_prior_attestable_metrics
  ) OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_v2_capture_contract
      AND contract.contract_sha256 = c_v2_contract_sha256
      AND contract.timeframes = c_v2_timeframes
      AND contract.attestable_metrics = c_prior_attestable_metrics
  ) OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_capture_contract
      AND contract.contract_sha256 = c_contract_sha256
      AND contract.timeframes = c_timeframes
      AND contract.attestable_metrics = c_attestable_metrics
  ) THEN
    RAISE EXCEPTION 'profile capture contract registration did not land exactly: %',
      c_source_slug;
  END IF;
END
$register$;

COMMIT;
