-- Migration: 20261217162346_register_bitget_futures_uta_profile_capture_contract.sql
-- Description: Register bitget_futures_uta-profile-capture@1, the Tier-B
--   profile capture contract of bitget_futures type 2 (UTA portfolio)
--   accounts, in arena.profile_capture_contracts next to the type 1 row
--   bitget_futures-profile-capture@1 of 20261216123944 (#1584, #953).
--
-- Why: a bitget_futures board row is one of two account kinds, each read
--   through its own profile endpoints. 20261216123944 registered the type 1
--   (trace cycleData) contract; type 2 accounts were left without one
--   (#1408), and they are most of the board (441 of the 90D top 500 on
--   2026-12-17), so the public bitget_futures trade count stays near empty.
--   The worker now declares a second contract for the source and picks the
--   contract per trader from the window's board row
--   (SourceAdapter.profileCaptureContractFor). This migration is the
--   prerequisite only: it lets the worker open type 2 attempts and stamp the
--   value its capture proves; it changes no reader and publishes nothing by
--   itself.
--
-- Window scope: 7D, 30D and 90D. A type 2 account's window block is
--   POST /v1/trigger/public/uta/performance {portfolioId, cycleTime}, one
--   request per window. Recorded in-page responses of 2026-12-17 (the first
--   12 type 2 rows of the 30D board; lib/ingest/adapters/bitget/__tests__/
--   fixtures/uta-performance-windows-20261217.json and
--   uta-profile-capture-{7,30,90}.json) show data.totalTrades is the
--   window's own count: it never decreases from 7 to 30 to 90 days (9 / 56 /
--   67, 0 / 2 / 30, 6 / 61 / 98), equals profitTrades + lossTrades in all 36
--   responses, and 30D equals 90D exactly for every portfolio at most 30
--   days old. The response does not echo the window; its 30D roi equals the
--   30D board row's profit_rate in 12 of 12.
--
-- The row mirrors the code contract exactly
--   (lib/ingest/adapters/bitget/futures-uta-profile-capture-contract.ts):
--   capture_contract name, the strict-canonical sha256 of the contract
--   document (profileCaptureContractSha256), its timeframes and the sorted
--   keys of its metrics map. The one metric is the exchange's own value for
--   the window (provenance native); nothing Arena computes is registered:
--     bitget_futures (lib/ingest/adapters/bitget)  total_positions  7, 30, 90
--       total_positions = utaPerformance.data.totalTrades
--       (the page url is the performance request with portfolioId and
--        cycleTime as its query, which binds the portfolio and the window;
--        getProfile refuses a uta/details response whose traderAccountId is
--        not the attempt's trader)
--   Not registered, as for type 1: roi, pnl, win rate, drawdown (the board
--   already supplies them with board evidence), copier count (the current
--   count, not a window value).
--
-- Two contracts for one source: arena.profile_capture_contracts is keyed by
--   (source_id, capture_contract) and mexc_futures already holds three rows.
--   Every reader of the table looks a contract up by its exact name (the
--   start / finish RPCs of 20261116215328 by the attempt's contract, the
--   derived-board readiness query of derive-boards by the code contract's name
--   and sha256, the promotion preflights of 20261214003134 / 20261214205040
--   by name) or counts distinct sources (20261128211446 preflight); none
--   assumes one row per source. The worker startup gate
--   (worker/src/ingest/attempt-bound-capture-readiness.ts) and the Tier-B
--   writer (lib/ingest/serving/profile-stats-sql.ts) do not read the table,
--   and the publication readers reach profile evidence only through
--   arena.trader_stats.profile_evidence_* and the attempt / outcome rows,
--   never through the contract name.
--
-- Derived boards: bitget_futures has three native windows and no derived
--   one, and derive-boards reads only the source's primary contract (type 1,
--   by name) for a window's sort metric, which neither contract lists.
--   Nothing about board derivation or the trust grade of a board changes.
--
-- Public serving: arena.profile_capture_contracts is not read by the expected
--   set (arena.freshness_expected_sources_internal /
--   public.arena_freshness_expected_sources(), 20261118113759) nor by the
--   serving readers of 20261124114140, so this insert cannot change which
--   sources a sealed head expects (the #508 failure mode of a leaderboard
--   capture registration). The PG17 proof
--   register-bitget-futures-uta-profile-capture-contract.pg17.sh seals every
--   season with bitget_futures serving and shows the expected set and every
--   season's public rows unchanged by this migration, with a control case
--   that does empty serving, and runs one type 2 and one type 1 attempt
--   through the start / finish RPCs with both rows registered.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, the source exists with its reviewed adapter and
--   product type, and it holds exactly the reviewed type 1 row of
--   20261216123944 and nothing else (so a replay, a missing @1 or a drifted
--   registration is refused); then inserts the row and checks that exactly it
--   landed, next to the untouched type 1 row. Inserts only; no table, column,
--   index, trigger, function or grant changes, and nothing the worker startup
--   gate pins.
--
-- Rollback: scripts/maintenance/rollbacks/20261217162346_register_bitget_futures_uta_profile_capture_contract.rollback.sql
--   (only while no attempt cites this contract; the registry is append-only).
--   Roll this back before 20261216123944: that rollback requires the type 1
--   row to be the source's only row and refuses otherwise.
--
-- POSTDEPLOY, after 20261216123944 (whose row it requires) and before
--   20261111192134. A registered contract is only meaningful to the worker
--   release that carries the same contract document. Either order is safe.
--   Applied before that worker release it is inert: the running worker opens
--   no attempt for a type 2 account (unchanged behaviour). A worker carrying
--   the contract before this is applied gets every type 2 start refused
--   (logged) and publishes the profile unattested, exactly as today; its
--   type 1 attempts are unaffected. A worker whose contract hash differs from
--   this row is refused the same way. It touches no table 192134 guards.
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
    RAISE EXCEPTION 'bitget_futures UTA profile capture contract registration requires 20261116215328';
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
  c_source_slug constant text := 'bitget_futures';
  c_adapter_slug constant text := 'bitget';
  c_product_type constant text := 'futures';
  -- The reviewed type 1 row of 20261216123944; it must be the only one, and it stays.
  c_v1_capture_contract constant text := 'bitget_futures-profile-capture@1';
  c_v1_contract_sha256 constant text :=
    '2f3be0a49c345bd56f6848745cad60fec17eb25f5594876ded9671b65fd41d76';
  -- The row this migration adds.
  c_capture_contract constant text := 'bitget_futures_uta-profile-capture@1';
  c_contract_sha256 constant text :=
    '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b';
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

  -- Exact pre-state: the one reviewed type 1 row and nothing else for the source.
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
      AND contract.timeframes = c_timeframes
      AND contract.attestable_metrics = c_attestable_metrics
  ) THEN
    RAISE EXCEPTION
      'source % does not hold exactly the reviewed % registration of 20261216123944; refusing',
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
      AND contract.timeframes = c_timeframes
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
