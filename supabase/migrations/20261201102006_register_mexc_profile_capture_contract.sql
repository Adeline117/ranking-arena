-- Migration: 20261201102006_register_mexc_profile_capture_contract.sql
-- Description: Register the mexc_futures Tier-B profile capture contract of
--   the worker's code registry (PROFILE_CAPTURE_CONTRACTS,
--   lib/ingest/profile-capture/contract.ts) in arena.profile_capture_contracts
--   (#809).
--
-- Why: mexc_futures has one native board window (7D); Arena derives 30D and
--   90D from Tier-B profile stats (spec docs/ARENA_REBUILD_SPEC.md §0 /
--   §1.1-C). Owner decision (#616): a derived board is served only with a
--   verifiable evidence chain. Without a registered contract derive-boards
--   keeps mexc_futures 30D / 90D on the unproven legacy board
--   ("unproven-legacy (no profile capture contract for roi)"), which rank
--   publication grades untrusted, so those two windows are never served. This
--   migration is the prerequisite only: it lets the worker open attempts and
--   stamp the values its capture proves; it changes no reader and publishes
--   nothing.
--
-- Window scope: 30D only. The one recorded THIRTY_DAYS response proves the
--   30D values (its pnl equals its own thirtyDaysPnl, its roi differs from
--   sevenDaysRoi), whether or not the endpoint honours intervalType. 90D is
--   not registered: no NINETY_DAYS response is recorded, and production
--   read-only evidence (2026-12-01 18:55Z, one trader) showed identical
--   roi / pnl for the 7D, 30D and 90D requests, so an endpoint that ignores
--   intervalType cannot be ruled out. 90D stays on the unproven legacy board
--   (not served) until a recorded NINETY_DAYS response shows the values move
--   with the window. 7D is the native board and needs no profile evidence.
--
-- The row mirrors the code contract exactly: capture_contract name, the
--   strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Both metrics are the exchange's own 30D value (provenance
--   native); nothing Arena computes is registered:
--     mexc_futures (lib/ingest/adapters/mexc)  pnl, roi  30
--       roi = trader.data.roi x100, pnl = trader.data.pnl
--       (GET copyFutures/api/v1/trader with intervalType=THIRTY_DAYS)
--   Not registered: win rate, drawdown and trade count (one recorded window
--   cannot prove they move with the window), copier count, sharpe; see the
--   contract file.
--
-- Public serving: arena.profile_capture_contracts is not read by the expected
--   set (arena.freshness_expected_sources_internal /
--   public.arena_freshness_expected_sources(), 20261118113759, which read
--   arena.sources, arena.exchanges, arena.leaderboard_capture_contracts and
--   the isolation table) nor by the serving readers of 20261124114140, so
--   this insert cannot change which sources a sealed head expects (the #508
--   failure mode of a leaderboard capture registration). The PG17 proof
--   register-mexc-profile-capture-contract.pg17.sh seals every season with
--   mexc_futures serving and shows the expected set and every season's public
--   rows unchanged by this migration.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, the source exists with its reviewed adapter and
--   product type, and it does not already hold a registered contract (so a
--   replay or a drifted earlier registration is refused); then inserts the
--   row and checks that exactly it landed and nothing else changed. Inserts
--   only; no table, column, index, trigger, function or grant changes, and
--   nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not read
--   arena.profile_capture_contracts).
--
-- Rollback: scripts/maintenance/rollbacks/20261201102006_register_mexc_profile_capture_contract.rollback.sql
--   (only while no attempt cites this contract; the registry is append-only).
--
-- POSTDEPLOY, after 20261128180606 and before 20261111192134: a registered
--   contract is only meaningful to the worker release that carries the same
--   contract document. Either order is safe. Applied before that worker
--   release it is inert: the running worker has no contract for mexc_futures
--   and opens no attempt (unchanged behaviour). A worker carrying the contract
--   before this is applied gets every start refused (logged) and publishes
--   the profile unattested, exactly as today. A worker whose contract hash
--   differs from this row is refused the same way. It touches no table
--   192134 guards.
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
    RAISE EXCEPTION 'mexc profile capture contract registration requires 20261116215328';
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
  c_capture_contract constant text := 'mexc_futures-profile-capture@1';
  c_contract_sha256 constant text :=
    'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7';
  c_timeframes constant smallint[] := '{30}';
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
  IF EXISTS (
    SELECT 1 FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
  ) THEN
    RAISE EXCEPTION 'source % already has a registered profile capture contract',
      c_source_slug;
  END IF;

  INSERT INTO arena.profile_capture_contracts
    (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES
    (v_source.id, c_capture_contract, c_contract_sha256, c_timeframes, c_attestable_metrics);

  -- Postflight: exactly the one row landed, exactly as reviewed.
  SELECT pg_catalog.count(*) INTO v_after FROM arena.profile_capture_contracts;
  IF v_after <> v_before + 1 THEN
    RAISE EXCEPTION 'profile capture contract registration changed % rows, expected 1',
      v_after - v_before;
  END IF;
  IF (
    SELECT pg_catalog.count(*)
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
  ) <> 1 OR NOT EXISTS (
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
