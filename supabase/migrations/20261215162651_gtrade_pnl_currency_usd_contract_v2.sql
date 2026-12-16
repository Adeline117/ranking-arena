-- Migration: 20261215162651_gtrade_pnl_currency_usd_contract_v2.sql
-- Created: 2026-12-15T16:26:51Z
-- Description: Register gtrade's board PnL in its real unit, USD (#1341):
--   arena.sources.currency USDC -> USD, and metric contract v2 (USD) replacing
--   v1 (USDC), in one reviewed step.
--
-- Why: the board PnL is total_pnl_usd, which the gTrade indexer converts from
--   each trade's collateral (DAI / USDC / ETH) at that trade's
--   collateralPriceUsd; total_pnl is the collateral-unit figure. The profile
--   replay reproduces total_pnl_usd exactly (lib/ingest/adapters/gtrade). v1
--   (20261130113155) declared USDC, so the source, the contract and the
--   settlement evidence never agreed and the public pnl_currency stayed NULL
--   (the website shows every gtrade PnL as unknown).
--
-- What:
--   * arena.sources gtrade currency USDC -> USD (guarded by the old value), as
--     20261115160917 did for binance_web3_bsc.
--   * arena.metric_source_contracts gtrade v2: the v1 row with currencies
--     {USD}; v1 is retired through arena.metric_source_contract_retirements
--     (20261116203816), as 20261116203817 did for binance_web3_bsc. v1 rows
--     and the observations citing them stay as they are.
--
-- Serving: gtrade is serving (20261214003134). The expected sets and the
--   publication score rows select sources by status and serving_mode only, so
--   gtrade stays in every set. Its latest board attempts were opened in USDC;
--   trust requires the attempt's source_currency to equal the source's, so the
--   boards captured before this file stop counting as bound evidence and
--   gtrade is published again from the next Tier-A capture. Until then the
--   publisher isolates gtrade alone (sources_isolated alert); every other
--   source publishes as before. Apply it right after the worker release and
--   BEFORE the next gtrade capture, outside the even-hour publication, so the
--   gap is one capture at most.
--
-- No rollback file: retirements are append-only, so v1 cannot be made current
-- again. A rollback is a forward migration (v3 = the v1 row in USDC, retiring
-- v2, currency back to USDC) together with the previous worker release.
--
-- POSTDEPLOY, after 20261214003134 (whose preflight requires USDC) and after
-- the worker release whose lib/metric-trust.ts registers gtrade v2 (USD).
-- Between that release and this file the worker's code/database contract
-- parity check fails for gtrade only.
--
-- A missing gtrade is skipped. An existing one must use the gtrade adapter in
-- USDC, and its only contract version must be v1 with exactly the reviewed
-- 20261130113155 row; otherwise, and on replay, the migration refuses.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('arena.metric_source_contract_retirements') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.assert_single_current_metric_source_contract_version()'
     ) IS NULL THEN
    RAISE EXCEPTION 'gtrade contract v2 requires the metric source contract retirement mechanism (20261116203816)';
  END IF;
END
$preflight$;

LOCK TABLE arena.sources IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.metric_source_contracts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.metric_source_contract_retirements IN SHARE ROW EXCLUSIVE MODE;

-- One reviewed row of a gtrade contract version, as comparable text.
CREATE TEMPORARY VIEW gtrade_contract_rows AS
SELECT
  contract.contract_version,
  pg_catalog.concat_ws('|',
    contract.metric, contract.field_path, contract.provenance,
    contract.methodology_version, contract.metric_set_id,
    contract.timeframes::text, contract.value_unit, contract.currencies::text,
    contract.required_raw_roles::text, contract.source_payload_scope,
    (EXTRACT(EPOCH FROM contract.max_freshness))::bigint::text,
    (EXTRACT(EPOCH FROM contract.max_window_end_lag))::bigint::text,
    contract.allow_derived_population::text, contract.active::text
  ) AS item
FROM arena.metric_source_contracts AS contract
JOIN arena.sources AS source_row
  ON source_row.id = contract.source_id
WHERE source_row.slug = 'gtrade';

CREATE TEMPORARY VIEW gtrade_contract_expected AS
SELECT
  version.contract_version,
  pg_catalog.concat_ws('|',
    'pnl', '[].total_pnl_usd', 'source_reported',
    'gtrade-board-pnl@1', 'gtrade-board-roi-pnl@1',
    '{7,30,90}', 'currency', version.currencies,
    '{source_payload,population_manifest}', 'population_snapshot',
    '21600', '300', 'false', 'true'
  ) AS item
FROM (VALUES ('1', '{USDC}'), ('2', '{USD}')) AS version(contract_version, currencies);

DO $source_state$
DECLARE
  v_source arena.sources%ROWTYPE;
  v_current text[];
BEGIN
  SELECT * INTO v_source FROM arena.sources WHERE slug = 'gtrade';
  IF NOT FOUND THEN
    RAISE NOTICE 'gtrade is absent; nothing to register';
    RETURN;
  END IF;

  IF v_source.adapter_slug IS DISTINCT FROM 'gtrade'
     OR v_source.currency IS DISTINCT FROM 'USDC' THEN
    RAISE EXCEPTION 'gtrade must use the gtrade adapter in USDC before this migration; found % in %',
      v_source.adapter_slug, v_source.currency;
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT contract.contract_version ORDER BY contract.contract_version)
    INTO v_current
    FROM arena.metric_source_contracts AS contract
   WHERE contract.source_id = v_source.id
     AND contract.active
     AND NOT EXISTS (
       SELECT 1
         FROM arena.metric_source_contract_retirements AS retirement
        WHERE retirement.source_id = contract.source_id
          AND retirement.contract_version = contract.contract_version
     );
  IF v_current IS DISTINCT FROM ARRAY['1']::text[] THEN
    RAISE EXCEPTION 'gtrade current metric contract versions are %, expected {1}', v_current;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM arena.metric_source_contracts AS contract
     WHERE contract.source_id = v_source.id
       AND contract.contract_version <> '1'
  ) THEN
    RAISE EXCEPTION 'gtrade already has a metric contract version other than 1';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gtrade_contract_rows WHERE contract_version = '1') <> 1
     OR EXISTS (
       SELECT item FROM gtrade_contract_rows WHERE contract_version = '1'
       EXCEPT
       SELECT item FROM gtrade_contract_expected WHERE contract_version = '1'
     ) THEN
    RAISE EXCEPTION 'gtrade metric contract v1 differs from the reviewed 20261130113155 row';
  END IF;
END
$source_state$;

UPDATE arena.sources
   SET currency = 'USD'
 WHERE slug = 'gtrade'
   AND adapter_slug = 'gtrade'
   AND currency = 'USDC';

INSERT INTO arena.metric_source_contracts (
  source_id,
  contract_version,
  metric,
  field_path,
  provenance,
  methodology_version,
  metric_set_id,
  timeframes,
  value_unit,
  currencies,
  required_raw_roles,
  source_payload_scope,
  max_freshness,
  max_window_end_lag
)
SELECT
  source_row.id,
  '2',
  'pnl',
  '[].total_pnl_usd',
  'source_reported',
  'gtrade-board-pnl@1',
  'gtrade-board-roi-pnl@1',
  ARRAY[7, 30, 90]::smallint[],
  'currency',
  ARRAY['USD']::text[],
  ARRAY['source_payload', 'population_manifest']::text[],
  'population_snapshot',
  interval '6 hours',
  interval '5 minutes'
FROM arena.sources AS source_row
WHERE source_row.slug = 'gtrade';

INSERT INTO arena.metric_source_contract_retirements (
  source_id,
  contract_version,
  superseded_by_version,
  reason
)
SELECT
  source_row.id,
  '1',
  '2',
  'board PnL total_pnl_usd is USD converted from mixed collateral, not USDC (#1341)'
FROM arena.sources AS source_row
WHERE source_row.slug = 'gtrade';

DO $postflight$
DECLARE
  v_source_id bigint;
BEGIN
  SELECT id INTO v_source_id FROM arena.sources WHERE slug = 'gtrade';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF (SELECT currency FROM arena.sources WHERE id = v_source_id) IS DISTINCT FROM 'USD' THEN
    RAISE EXCEPTION 'gtrade currency was not moved to USD';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gtrade_contract_rows WHERE contract_version = '2') <> 1
     OR EXISTS (
       SELECT item FROM gtrade_contract_rows WHERE contract_version = '2'
       EXCEPT
       SELECT item FROM gtrade_contract_expected WHERE contract_version = '2'
     ) THEN
    RAISE EXCEPTION 'gtrade metric contract v2 row differs from the reviewed seed';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gtrade_contract_rows WHERE contract_version = '1') <> 1 THEN
    RAISE EXCEPTION 'gtrade metric contract v1 row must remain in place';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM arena.metric_source_contract_retirements AS retirement
     WHERE retirement.source_id = v_source_id
       AND retirement.contract_version = '1'
       AND retirement.superseded_by_version = '2'
  ) THEN
    RAISE EXCEPTION 'gtrade metric contract v1 was not retired';
  END IF;

  -- Every native window has a current contract in the source's currency.
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(ARRAY[7, 30, 90]::smallint[]) AS tf(days)
     WHERE NOT EXISTS (
       SELECT 1
         FROM arena.metric_source_contracts AS contract
        WHERE contract.source_id = v_source_id
          AND contract.contract_version = '2'
          AND contract.active
          AND tf.days = ANY (contract.timeframes)
          AND 'USD' = ANY (contract.currencies)
     )
  ) THEN
    RAISE EXCEPTION 'gtrade has a native window without a current USD metric contract';
  END IF;
END
$postflight$;

COMMIT;
