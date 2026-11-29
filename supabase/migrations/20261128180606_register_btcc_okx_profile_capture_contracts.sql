-- Migration: 20261128180606_register_btcc_okx_profile_capture_contracts.sql
-- Description: Register the btcc_futures, okx_futures and okx_spot Tier-B
--   profile capture contracts of the worker's code registry
--   (PROFILE_CAPTURE_CONTRACTS, lib/ingest/profile-capture/contract.ts) in
--   arena.profile_capture_contracts.
--
-- Why: these three sources have one native board window (btcc 30D; okx 90D)
--   and Arena derives the others from Tier-B profile stats (btcc 7D/90D,
--   okx 7D/30D; spec docs/ARENA_REBUILD_SPEC.md §0). Owner decision (#616):
--   a derived board is served only with a verifiable evidence chain. Without a
--   registered contract every profile write of these sources leaves
--   arena.trader_stats.profile_evidence_attempt_seq / _metrics NULL, so the
--   derived windows have no evidence at all. This migration is the
--   prerequisite only: it lets the worker open attempts and stamp the values
--   its capture proves; it changes no reader and publishes nothing.
--
-- Each row mirrors the code contract exactly: capture_contract name, the
--   strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Both metrics are the exchange's own value for the requested
--   window (provenance native); nothing Arena computes is registered:
--     btcc_futures (lib/ingest/adapters/btcc)  pnl, roi  7/30/90
--       roi = profit.data[last].dayTotalProfitRate, pnl = gain.data.totalNetProfit
--       (POST traderHomePage/* with reportType 7|30|90)
--     okx_futures, okx_spot (lib/ingest/adapters/okx)  pnl, roi  7/30/90
--       roi = pnl.data[0].pnlRatio x100, pnl = pnl.data[0].pnl
--       (GET public-pnl with lastDays 1|2|3, instType SWAP | SPOT)
--   Not registered: btcc's lifetime win rate, btcc drawdown / trade count and
--   okx winRatio (a win-day ratio); see the contract files.
--
-- Safety: refuses unless the ledger of 20261116215328 exists with its
--   append-only row trigger, each source exists with its reviewed adapter and
--   product type, and none of the three already holds a registered contract
--   (so a replay or a drifted earlier registration is refused); then inserts
--   the three rows and checks that exactly they landed and nothing else
--   changed. Inserts only; no table, column, index, trigger, function or grant
--   changes, and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not read
--   arena.profile_capture_contracts).
--
-- Rollback: scripts/maintenance/rollbacks/20261128180606_register_btcc_okx_profile_capture_contracts.rollback.sql
--   (only while no attempt cites these contracts; the registry is append-only).
--
-- POSTDEPLOY, after 20261117015119 / 20261120235710 and before
--   20261111192134: a registered contract is only meaningful to the worker
--   release that carries the same contract documents. Either order is safe.
--   Applied before that worker release it is inert: the running worker has no
--   contract for these sources and opens no attempt (unchanged behaviour). A
--   worker carrying the contracts before this is applied gets every start
--   refused (logged) and publishes the profile unattested, exactly as today.
--   A worker whose contract hash differs from these rows is refused the same
--   way. It touches no table 192134 guards.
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
    RAISE EXCEPTION 'btcc/okx profile capture contract registration requires 20261116215328';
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
  -- source slug, adapter slug, product type, contract, sha256, metrics
  c_contracts constant text[][] := ARRAY[
    ARRAY['btcc_futures', 'btcc', 'futures', 'btcc_futures-profile-capture@1',
          '150fa07a05902a962be1de28085405d0f1f8e21a07586001db29ff4eb32eca19'],
    ARRAY['okx_futures', 'okx', 'futures', 'okx_futures-profile-capture@1',
          '5ec0a24250d1831670fb21b667ed6f55edb067fa60e5e4dfe94cb837cee6cde9'],
    ARRAY['okx_spot', 'okx', 'spot', 'okx_spot-profile-capture@1',
          'd91877f0834bc803e128b34f475018a90dc2c0b570d2989347c0ef1040e4a99b']
  ];
  c_timeframes constant smallint[] := '{7,30,90}';
  c_attestable_metrics constant text[] := '{pnl,roi}';
  v_before bigint;
  v_after bigint;
  v_item integer;
  v_source arena.sources%ROWTYPE;
BEGIN
  SELECT pg_catalog.count(*) INTO v_before FROM arena.profile_capture_contracts;

  FOR v_item IN 1 .. pg_catalog.array_length(c_contracts, 1) LOOP
    SELECT * INTO v_source FROM arena.sources WHERE slug = c_contracts[v_item][1];
    IF NOT FOUND THEN
      RAISE EXCEPTION 'profile capture contract source % does not exist', c_contracts[v_item][1];
    END IF;
    IF v_source.adapter_slug IS DISTINCT FROM c_contracts[v_item][2] THEN
      RAISE EXCEPTION 'profile capture contract source % uses adapter %, reviewed %',
        c_contracts[v_item][1], v_source.adapter_slug, c_contracts[v_item][2];
    END IF;
    IF v_source.product_type IS DISTINCT FROM c_contracts[v_item][3] THEN
      RAISE EXCEPTION 'profile capture contract source % is product type %, reviewed %',
        c_contracts[v_item][1], v_source.product_type, c_contracts[v_item][3];
    END IF;
    IF EXISTS (
      SELECT 1 FROM arena.profile_capture_contracts AS contract
      WHERE contract.source_id = v_source.id
    ) THEN
      RAISE EXCEPTION 'source % already has a registered profile capture contract',
        c_contracts[v_item][1];
    END IF;

    INSERT INTO arena.profile_capture_contracts
      (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
    VALUES
      (v_source.id, c_contracts[v_item][4], c_contracts[v_item][5], c_timeframes,
       c_attestable_metrics);
  END LOOP;

  -- Postflight: exactly the three rows landed, each exactly as reviewed.
  SELECT pg_catalog.count(*) INTO v_after FROM arena.profile_capture_contracts;
  IF v_after <> v_before + 3 THEN
    RAISE EXCEPTION 'profile capture contract registration changed % rows, expected 3',
      v_after - v_before;
  END IF;
  FOR v_item IN 1 .. pg_catalog.array_length(c_contracts, 1) LOOP
    IF (
      SELECT pg_catalog.count(*)
      FROM arena.profile_capture_contracts AS contract
      JOIN arena.sources AS source ON source.id = contract.source_id
      WHERE source.slug = c_contracts[v_item][1]
    ) <> 1 OR NOT EXISTS (
      SELECT 1
      FROM arena.profile_capture_contracts AS contract
      JOIN arena.sources AS source ON source.id = contract.source_id
      WHERE source.slug = c_contracts[v_item][1]
        AND contract.capture_contract = c_contracts[v_item][4]
        AND contract.contract_sha256 = c_contracts[v_item][5]
        AND contract.timeframes = c_timeframes
        AND contract.attestable_metrics = c_attestable_metrics
    ) THEN
      RAISE EXCEPTION 'profile capture contract registration did not land exactly: %',
        c_contracts[v_item][1];
    END IF;
  END LOOP;
END
$register$;

COMMIT;
