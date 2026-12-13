-- Migration: 20261204215228_register_gtrade_profile_capture_contract.sql
-- Description: Register gtrade-profile-capture@1 (roi at 7D, 30D and 90D) in
--   arena.profile_capture_contracts (#1000, #958, owner decision #708).
--
-- DEPLOY ORDER: apply this migration BEFORE the worker release that carries
--   the code contract (lib/ingest/adapters/gtrade/profile-capture-contract.ts).
--   - Applied first it is inert: the running worker has no gtrade contract, so
--     it starts no profile attempt for the source and no reader looks at the
--     row.
--   - A worker carrying the contract before this migration has every gtrade
--     profile attempt start refused ("is not registered for source") and
--     publishes those profiles unattested, exactly as today.
--
-- Why: the gains.trade boards publish USD PnL only. Owner decision 2026-12-05
--   (#708): gTrade is a pure DEX, so Arena computes the capital basis itself
--   and ranks on the resulting ROI. A value can rank only with a verifiable
--   evidence chain; this contract provides it for the profile ROI.
--
-- The value is DERIVED BY ARENA, never exchange-provided:
--   roi = window realized net PnL (USD) / peak open collateral (USD) in the
--         window x 100, computed from the verbatim trades pages inside the
--         captured profile bundle by the registered, versioned function
--         `gtrade-peak-open-collateral-roi@1`.
--   The contract declares the metric as a derivation (#1002): the capture
--   re-runs that function over the bundle whose hash the manifest records and
--   attests the metric only when the parser's value equals the result. The
--   function name and version are part of the contract document, so its
--   sha256 below pins the algorithm; a different algorithm is a new contract
--   version and a new registration.
--   Research evidence (public API, read-only, 2026-12-05, #958): 58 board
--   wallets, 35,933 trade rows; collateral size and USD price present on
--   every row; window PnL equal to the official board on 75 of 75 rows; a
--   positive capital basis on 75 of 75 rows.
--
-- The row mirrors the code contract exactly: capture_contract name, the
--   strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Not registered: pnl (the ranking uses the board's own
--   total_pnl_usd), win rate, trade count, drawdown, sharpe.
--
-- Serving: gtrade is serving_mode 'shadow' with rank_visibility_blocker
--   'missing_real_roi_basis' (20260718123000). This migration changes no
--   source row and no serving row; it only lets the source's profile captures
--   be recorded with evidence. arena.profile_capture_contracts is not read by
--   the expected set (arena.freshness_expected_sources_internal, 20261118113759)
--   nor by the serving readers, so the insert cannot change which sources a
--   sealed head expects. Lifting the shadow is a separate, later migration.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, the source exists with its reviewed adapter, and
--   the source holds no registered contract yet (so a replay or a drifted
--   earlier registration is refused); then inserts the row and checks that
--   exactly it landed. Inserts only; no table, column, index, trigger,
--   function or grant changes, and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not read
--   arena.profile_capture_contracts).
--
-- Rollback: none shipped. The registry is append-only and an unused row is
--   inert (no reader, no worker behaviour without the matching code
--   contract). Removing it would need a reviewed rollback script like
--   scripts/maintenance/rollbacks/20261201102006_register_mexc_profile_capture_contract.rollback.sql,
--   and only while no attempt cites the contract.
--
-- POSTDEPLOY, after 20261204201842 (the other profile capture registrations).
--   It touches no table 20261111192134 guards.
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
    RAISE EXCEPTION 'gtrade profile capture contract registration requires 20261116215328';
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
  c_source_slug CONSTANT text := 'gtrade';
  c_adapter_slug CONSTANT text := 'gtrade';
  c_capture_contract CONSTANT text := 'gtrade-profile-capture@1';
  c_contract_sha256 CONSTANT text :=
    '4e3f0c3c5c5fc142ee923fc7ecbf3dcf04c204f5d9ba164fe9c477de3adfbe83';
  c_timeframes CONSTANT smallint[] := '{7,30,90}';
  c_attestable_metrics CONSTANT text[] := '{roi}';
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
