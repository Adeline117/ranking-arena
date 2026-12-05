-- Migration: 20261204201842_register_bitget_bots_profile_capture_contracts.sql
-- Description: Register bitget_bots_futures-profile-capture@1 and
--   bitget_bots_spot-profile-capture@1 (roi, pnl at 7D and 30D) in
--   arena.profile_capture_contracts (#1001, #719).
--
-- DEPLOY ORDER (mandatory): apply this migration BEFORE the worker release
--   that carries the two code contracts
--   (lib/ingest/adapters/bitget/bots-profile-capture-contract.ts).
--   - Applied first it is inert: the running worker has no bots contract, so
--     it starts no profile attempt for these sources and no reader looks at
--     the rows.
--   - A worker carrying the contracts before this migration has every bots
--     profile attempt start refused ("is not registered for source") and
--     publishes those profiles unattested, exactly as today.
--
-- Why: owner decision 2026-12-05 (#719, plan A): Bitget bots are ranked on
--   7D and 30D with the exchange's own window figures from the bot's detail
--   response; the board card only decides membership (its profitRate /
--   profitAmount are cumulative since creation). A value can rank only with a
--   verifiable evidence chain, which these contracts provide for the detail
--   figures. Evidence (production read-only, 2026-12-05):
--   - POST /v1/strategyPlatform/public/tradeStrategyInfo {strategyId} returns
--     data.performances[] tagged performanceType 7 / 30 / 90 (190 of the last
--     200 detail RAW objects; the other 10 carry an empty array).
--   - 7 and 30 are real windows (354 bots: the 30-day value is within 1% of
--     the cumulative value for 1 of 179 bots older than 40 days, the 7-day
--     value for 5 of 231 older than 10 days).
--   - 90 is the cumulative value since creation, not a 90-day window (115 of
--     153 bots older than 100 days within 1%, against 106 of 170 younger than
--     85 days where the two must be equal). It is NOT registered: nothing is
--     attested or derived for 90D.
--   See the contract file header for the full argument.
--
-- The rows mirror the code contracts exactly: capture_contract name, the
--   strict-canonical sha256 of the contract document
--   (profileCaptureContractSha256), its timeframes and the sorted keys of its
--   metrics map. Both metrics are the exchange's own value for the requested
--   window (roi = performances[performanceType = window].profitRate, already
--   percent; pnl = .profitAmount, USDT).
--
-- Serving: both sources are under the public ranking quarantine
--   (bitget-bot-cumulative-rank-quarantine, in code). This migration changes
--   no source row, no quarantine and no serving row; it only lets the
--   sources' profile captures be recorded with evidence.
--
-- POSTDEPLOY, after 20261116215328 (the registry). A missing or re-adaptered
--   source, or a source that already has a registered contract (including a
--   replay), refuses the whole migration: nothing lands.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('arena.profile_capture_contracts') IS NULL THEN
    RAISE EXCEPTION 'bitget_bots profile capture contract registration requires 20261116215328';
  END IF;
END
$preflight$;

LOCK TABLE arena.sources IN SHARE MODE;
LOCK TABLE arena.profile_capture_contracts IN SHARE ROW EXCLUSIVE MODE;

DO $register$
DECLARE
  c_adapter_slug CONSTANT text := 'bitget_bots';
  c_timeframes CONSTANT smallint[] := '{7,30}';
  c_attestable_metrics CONSTANT text[] := '{pnl,roi}';
  v_seed record;
  v_source arena.sources%ROWTYPE;
  v_registered integer;
BEGIN
  FOR v_seed IN
    SELECT * FROM (VALUES
      ('bitget_bots_futures', 'bitget_bots_futures-profile-capture@1',
       '4883834bda03e33fb8992514ef1075d263ae4d1699b6b14409345e4b69bc9365'),
      ('bitget_bots_spot', 'bitget_bots_spot-profile-capture@1',
       'f9fd52a0ca32f86c7fcaf80fe2d450278ab3de9647049892a64e2c456b97552c')
    ) AS seed(source_slug, capture_contract, contract_sha256)
    ORDER BY seed.source_slug
  LOOP
    SELECT * INTO v_source FROM arena.sources WHERE slug = v_seed.source_slug;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'profile capture contract source % does not exist', v_seed.source_slug;
    END IF;
    IF v_source.adapter_slug IS DISTINCT FROM c_adapter_slug THEN
      RAISE EXCEPTION 'profile capture contract source % uses adapter %, reviewed %',
        v_seed.source_slug, v_source.adapter_slug, c_adapter_slug;
    END IF;
    IF EXISTS (
      SELECT 1 FROM arena.profile_capture_contracts AS contract
      WHERE contract.source_id = v_source.id
    ) THEN
      RAISE EXCEPTION 'source % already has a registered profile capture contract',
        v_seed.source_slug;
    END IF;

    INSERT INTO arena.profile_capture_contracts
      (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
    VALUES
      (v_source.id, v_seed.capture_contract, v_seed.contract_sha256,
       c_timeframes, c_attestable_metrics);

    SELECT pg_catalog.count(*) INTO v_registered
    FROM arena.profile_capture_contracts AS contract
    WHERE contract.source_id = v_source.id
      AND contract.capture_contract = v_seed.capture_contract
      AND contract.contract_sha256 = v_seed.contract_sha256
      AND contract.timeframes = c_timeframes
      AND contract.attestable_metrics = c_attestable_metrics;
    IF v_registered <> 1 OR (
      SELECT pg_catalog.count(*) FROM arena.profile_capture_contracts AS contract
      WHERE contract.source_id = v_source.id
    ) <> 1 THEN
      RAISE EXCEPTION 'profile capture contract registration did not land exactly: %',
        v_seed.source_slug;
    END IF;
  END LOOP;
END
$register$;

COMMIT;
