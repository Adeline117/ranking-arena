-- Migration: 20261204140109_register_mexc_profile_capture_contract_v2.sql
-- Description: Register mexc_futures-profile-capture@2 (pnl, roi at 30D and
--   90D) in arena.profile_capture_contracts, next to the @1 row of
--   20261201102006 (#924).
--
-- DEPLOY ORDER (mandatory): apply this migration BEFORE the worker release
--   that carries mexc_futures-profile-capture@2.
--   - Applied first it is inert: the running @1 worker starts its attempts
--     with the @1 name and hash, which resolve to the untouched @1 row; no
--     reader looks at the @2 row until a worker cites it.
--   - A @2 worker released before this migration has every attempt start
--     refused ("is not registered for source"), writes its profiles
--     unattested, and derive-boards finds no registered window for the code
--     contract: the mexc_futures 30D board that @1 serves today would leave
--     the public leaderboard until this migration is applied. Never release
--     in that order.
--
-- Why: mexc_futures has one native board window (7D); Arena derives 30D and
--   90D from Tier-B profile stats (spec docs/ARENA_REBUILD_SPEC.md §0 /
--   §1.1-C), and a derived board is served only with a verifiable evidence
--   chain (#616). @1 (20261201102006, #809) registered 30D only because no
--   NINETY_DAYS response was recorded. #924 recorded the evidence: two
--   production captures of one trader (uid 98113466) taken 21 seconds apart,
--   stored verbatim from arena.raw_objects 6964716 (THIRTY_DAYS) and 6964725
--   (NINETY_DAYS) as lib/ingest/adapters/mexc/__tests__/fixtures/
--   recorded-98113466-30d.json and recorded-98113466-90d.json. The fields that
--   do not belong to the requested window are identical in both; roi (0.1503 /
--   0.1346) and pnl (1144.147... / 2486.630...) differ, and the 30D pnl equals
--   thirtyDaysPnl while the 90D pnl does not: the endpoint honours
--   intervalType. Cohort evidence (production read-only, native 7D top 300 of
--   2026-12-04 16:00Z): 197 of 300 traders have a 90D roi / pnl that differs
--   from 30D. See the contract file header for the full argument.
--
-- The row mirrors the code contract exactly
--   (lib/ingest/adapters/mexc/profile-capture-contract.ts): capture_contract
--   name, the strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Both metrics are the exchange's own value for the requested
--   window (provenance native); nothing Arena computes is registered:
--     mexc_futures (lib/ingest/adapters/mexc)  pnl, roi  30, 90
--       roi = trader.data.roi x100, pnl = trader.data.pnl
--       (GET copyFutures/api/v1/trader with intervalType=THIRTY_DAYS /
--        NINETY_DAYS)
--   The metric set is the @1 set; win rate, drawdown, trade count, copier
--   count and sharpe stay unregistered (see the contract file). 7D is the
--   native board and needs no profile evidence.
--
-- Coexistence, not replacement: the registry key is
--   (source_id, capture_contract) and its rows are append-only, so @2 is a
--   second row and @1 stays exactly as registered. @1 must stay: production
--   attempts cite it (foreign key, ON DELETE RESTRICT), the completion RPC
--   resolves an attempt's contract by (source_id, capture_contract) of that
--   attempt, and the 30D stats attested under @1 keep their evidence. Every
--   reader of the registry is keyed by the contract name: the start RPC by
--   (source, name, sha256, timeframe), the completion RPC by (source, name of
--   the attempt), derive-boards by (source, name and sha256 of the worker's
--   code contract). Derived-board proof is per attempt, not per contract
--   version, so a 30D row attested under @1 and one attested under @2 are
--   equally proven. An attempt opened under @1 before this migration can still
--   be completed after it.
--
-- Public serving: arena.profile_capture_contracts is not read by the expected
--   set (arena.freshness_expected_sources_internal /
--   public.arena_freshness_expected_sources(), 20261118113759, which read
--   arena.sources, arena.exchanges, arena.leaderboard_capture_contracts and
--   the isolation table) nor by the serving readers of 20261124114140, so
--   this insert cannot change which sources a sealed head expects (the #508
--   failure mode of a leaderboard capture registration). The PG17 proof
--   register-mexc-profile-capture-contract-v2.pg17.sh seals every season with
--   mexc_futures serving and shows the expected set and every season's public
--   rows unchanged by this migration, with a control case that does empty
--   serving.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, the source exists with its reviewed adapter and
--   product type, and the source holds exactly one registered contract that is
--   exactly the reviewed @1 row (name, sha256, {30}, {pnl,roi}). So a replay
--   (two rows already), a missing @1 (20261201102006 not applied) and a
--   drifted @1 are each refused. Then it inserts the row and checks that
--   exactly one row landed and the source holds exactly the two reviewed rows.
--   Inserts only; no table, column, index, trigger, function or grant changes,
--   and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not read
--   arena.profile_capture_contracts).
--
-- Rollback: scripts/maintenance/rollbacks/20261204140109_register_mexc_profile_capture_contract_v2.rollback.sql
--   (only while no attempt cites @2; the registry is append-only). It removes
--   the @2 row only and never touches @1.
--
-- POSTDEPLOY, directly after 20261201102006 (its preflight requires that
--   file's row) and before 20261111192134. It touches no table 192134 guards.
--   "Postdeploy" names the runner phase only; within the release this file is
--   applied before the @2 worker, as the DEPLOY ORDER paragraph above states.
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
    RAISE EXCEPTION 'mexc profile capture contract @2 registration requires 20261116215328';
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
  -- The reviewed row of 20261201102006; it must be the only one, and it stays.
  c_v1_capture_contract constant text := 'mexc_futures-profile-capture@1';
  c_v1_contract_sha256 constant text :=
    'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7';
  c_v1_timeframes constant smallint[] := '{30}';
  -- The row this migration adds.
  c_capture_contract constant text := 'mexc_futures-profile-capture@2';
  c_contract_sha256 constant text :=
    '527b93274cc62f5e3cb547c81456bbdd9111ddd86cfe534d0b5d272584825c64';
  c_timeframes constant smallint[] := '{30,90}';
  c_attestable_metrics constant text[] := '{pnl,roi}';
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

  -- Exact pre-state: the one reviewed @1 row and nothing else for the source.
  IF (
    SELECT pg_catalog.count(*)
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
  ) <> 1 OR NOT EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = c_v1_capture_contract
      AND contract.contract_sha256 = c_v1_contract_sha256
      AND contract.timeframes = c_v1_timeframes
      AND contract.attestable_metrics = c_attestable_metrics
  ) THEN
    RAISE EXCEPTION
      'source % does not hold exactly the reviewed % registration of 20261201102006; refusing',
      c_source_slug, c_v1_capture_contract;
  END IF;

  INSERT INTO arena.profile_capture_contracts
    (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES
    (v_source.id, c_capture_contract, c_contract_sha256, c_timeframes, c_attestable_metrics);

  -- Postflight: exactly the one row landed, and the source holds exactly the
  -- two reviewed rows.
  SELECT pg_catalog.count(*) INTO v_after FROM arena.profile_capture_contracts;
  IF v_after <> v_before + 1 THEN
    RAISE EXCEPTION 'profile capture contract registration changed % rows, expected 1',
      v_after - v_before;
  END IF;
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
      AND contract.attestable_metrics = c_attestable_metrics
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
