-- Migration: 20261216131438_register_xt_futures_profile_capture_contract.sql
-- Description: Register the xt_futures Tier-B profile capture contract of the
--   worker's code registry (PROFILE_CAPTURE_CONTRACTS,
--   lib/ingest/profile-capture/contract.ts) in arena.profile_capture_contracts
--   (#1421, #953).
--
-- Why: publication outputs a profile value (trade count, Sharpe ratio,
--   drawdown, copier count) only when the value has evidence, and a profile
--   value has evidence only when a registered profile capture contract lists
--   the metric. The xt_futures board (leader-list-v3) has no trade-count
--   column and the source has no profile contract, so the per-window trade
--   count its profile supplies is stored for every profiled trader and never
--   published (the public 90D trade count of xt_futures is empty for every row
--   of the top 500). This migration is the prerequisite only: it lets the
--   worker open attempts and stamp the value its capture proves; it changes no
--   reader and publishes nothing by itself.
--
-- Window scope: 7D, 30D and 90D. The window block is
--   GET https://www.xt.com/fapi/user/v1/public/copy-trade/leader-stats
--   ?accountId={id}&recentDays={7|30|90}, one public (no login) request per
--   window. The recorded live responses of two traders, all three windows each
--   (lib/ingest/adapters/xt/__tests__/fixtures/profile-stats-{trader}-{7,30,90}.json,
--   captured 2026-12-16T21:09:37Z within seconds), show result.totalTransactions
--   is the window's own count: 4 / 81 / 344 and 2 / 8 / 37, each equal to the
--   block's profitCount + lossCount (90D of the first trader 206 + 138), with
--   winRate = profitCount / totalTransactions (0.5988 = 206 / 344) and
--   tradeFrequency = totalTransactions / cycleTradeDays (26.46 = 344 / 13;
--   cycleTradeDays is the days with a trade in the window).
--
-- The row mirrors the code contract exactly
--   (lib/ingest/adapters/xt/profile-capture-contract.ts): capture_contract
--   name, the strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. The one metric is the exchange's own value for the window
--   (provenance native); nothing Arena computes is registered:
--     xt_futures (lib/ingest/adapters/xt)  total_positions  7, 30, 90
--       total_positions = stats.result.totalTransactions
--       (the page url is the leader-stats request with accountId and
--        recentDays as its query, which binds the trader and the window; the
--        response echoes neither)
--   Not registered: roi, pnl, win rate, drawdown (the board already supplies
--   them with board evidence), copier count (leader-detail-v2 is not per
--   window), Sharpe (XT sends none). xt_spot shares the adapter and is not
--   registered. XT profile endpoints do not differ by account kind, so every
--   xt_futures profile attempt is covered.
--
-- Derived boards: xt_futures has three native windows and no derived one,
--   and derive-boards consults a profile contract only for a window's sort
--   metric (roi or pnl), which this contract does not list. Nothing about
--   board derivation or the trust grade of a board changes.
--
-- Public serving: arena.profile_capture_contracts is not read by the expected
--   set (arena.freshness_expected_sources_internal /
--   public.arena_freshness_expected_sources(), 20261118113759, which read
--   arena.sources, arena.exchanges, arena.leaderboard_capture_contracts and
--   the isolation table) nor by the serving readers of 20261124114140, so
--   this insert cannot change which sources a sealed head expects (the #508
--   failure mode of a leaderboard capture registration). The PG17 proof
--   register-xt-futures-profile-capture-contract.pg17.sh seals every season
--   with xt_futures serving and shows the expected set and every season's
--   public rows unchanged by this migration, with a control case that does
--   empty serving.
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
-- Rollback: scripts/maintenance/rollbacks/20261216131438_register_xt_futures_profile_capture_contract.rollback.sql
--   (only while no attempt cites this contract; the registry is append-only).
--
-- POSTDEPLOY, after 20261204215228 and before 20261111192134: a registered
--   contract is only meaningful to the worker release that carries the same
--   contract document. Either order is safe. Applied before that worker
--   release it is inert: the running worker has no contract for xt_futures
--   and opens no attempt (unchanged behaviour). A worker carrying the
--   contract before this is applied gets every start refused (logged) and
--   publishes the profile unattested, exactly as today. A worker whose
--   contract hash differs from this row is refused the same way. It touches
--   no table 192134 guards.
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
    RAISE EXCEPTION 'xt_futures profile capture contract registration requires 20261116215328';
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
  c_source_slug constant text := 'xt_futures';
  c_adapter_slug constant text := 'xt';
  c_product_type constant text := 'futures';
  c_capture_contract constant text := 'xt_futures-profile-capture@1';
  c_contract_sha256 constant text :=
    'ce66e2e5d89ecc2ed990ff55d428dd39e13ae7401a3ca878e8b4acb57a887d9a';
  c_timeframes constant smallint[] := '{7,30,90}';
  c_attestable_metrics constant text[] := '{total_positions}';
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
