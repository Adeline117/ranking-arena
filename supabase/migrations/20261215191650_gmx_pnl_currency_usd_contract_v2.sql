-- Migration: 20261215191650_gmx_pnl_currency_usd_contract_v2.sql
-- Created: 2026-12-15T19:16:50Z
-- Description: Register gmx's board PnL in its real unit, USD (#1369):
--   arena.sources.currency USDC -> USD, and metric contract v2 (USD) replacing
--   v1 (USDC), in one reviewed step.
--
-- Why: the board values are GMX v2 USD amounts. realizedPnl and its
--   fee / impact components, and maxCapital, are 30-decimal fixed-point USD
--   (docs.gmx.io contracts architecture: FLOAT_PRECISION = 10^30) whatever the
--   position's collateral token; the adapter divides them by 1e30. v1
--   (20261118114212) declared USDC, so the source, the contract and the
--   settlement evidence never agreed and the public pnl_currency stayed NULL.
--
-- What (as 20261215162651 did for gtrade):
--   * arena.sources gmx currency USDC -> USD (guarded by the old value).
--   * arena.metric_source_contracts gmx v2: the two v1 rows (roi, pnl) with
--     currencies {USD}; v1 is retired through
--     arena.metric_source_contract_retirements (20261116203816). v1 rows and
--     the observations citing them stay as they are.
--
-- Serving: publication trust (rank_publication_native_trust_evidence) does
--   not compare currencies; an attempt's source_currency is checked against
--   the source only when a capture writes its observations. Boards already
--   PASSED in USDC therefore stay trust-bound, and pnl_currency reads the
--   source's live currency, so the next publication writes USD. Only a gmx
--   capture in flight at apply time is refused (measured with gtrade: applied
--   2026-12-16 01:37Z, the 02:00Z publication kept gtrade in every window).
--   Apply it outside a gmx capture and outside the even-hour publication.
--
-- No rollback file: retirements are append-only, so v1 cannot be made current
-- again. A rollback is a forward migration (v3 = the v1 rows in USDC, retiring
-- v2, currency back to USDC) together with the previous worker release.
--
-- POSTDEPLOY, after 20261118114212 and after the worker release whose
-- lib/metric-trust.ts registers gmx v2 (USD). Between that release and this
-- file the worker's code/database contract parity check fails for gmx only.
--
-- A missing gmx is skipped. An existing one must use the gmx adapter in USDC,
-- and its only contract version must be v1 with exactly the reviewed
-- 20261118114212 rows; otherwise, and on replay, the migration refuses.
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
    RAISE EXCEPTION 'gmx contract v2 requires the metric source contract retirement mechanism (20261116203816)';
  END IF;
END
$preflight$;

LOCK TABLE arena.sources IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.metric_source_contracts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.metric_source_contract_retirements IN SHARE ROW EXCLUSIVE MODE;

-- One reviewed row of a gmx contract version, as comparable text.
CREATE TEMPORARY VIEW gmx_contract_rows AS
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
WHERE source_row.slug = 'gmx';

CREATE TEMPORARY VIEW gmx_contract_expected AS
SELECT
  version.contract_version,
  pg_catalog.concat_ws('|',
    field.metric, field.field_path, 'source_normalized',
    field.methodology_version, 'gmx-board-roi-pnl@1',
    '{7,30,90}', field.value_unit, version.currencies,
    '{source_payload,population_manifest}', 'population_snapshot',
    '21600', '300', 'false', 'true'
  ) AS item
FROM (VALUES ('1', '{USDC}'), ('2', '{USD}')) AS version(contract_version, currencies)
CROSS JOIN (VALUES
  ('roi', 'data.periodAccountStats[].realizedPnl/maxCapital', 'gmx-board-roi@1', 'percent'),
  ('pnl', 'data.periodAccountStats[].realizedPnl', 'gmx-board-pnl@1', 'currency')
) AS field(metric, field_path, methodology_version, value_unit);

DO $source_state$
DECLARE
  v_source arena.sources%ROWTYPE;
  v_current text[];
BEGIN
  SELECT * INTO v_source FROM arena.sources WHERE slug = 'gmx';
  IF NOT FOUND THEN
    RAISE NOTICE 'gmx is absent; nothing to register';
    RETURN;
  END IF;

  IF v_source.adapter_slug IS DISTINCT FROM 'gmx'
     OR v_source.currency IS DISTINCT FROM 'USDC' THEN
    RAISE EXCEPTION 'gmx must use the gmx adapter in USDC before this migration; found % in %',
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
    RAISE EXCEPTION 'gmx current metric contract versions are %, expected {1}', v_current;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM arena.metric_source_contracts AS contract
     WHERE contract.source_id = v_source.id
       AND contract.contract_version <> '1'
  ) THEN
    RAISE EXCEPTION 'gmx already has a metric contract version other than 1';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gmx_contract_rows WHERE contract_version = '1') <> 2
     OR EXISTS (
       SELECT item FROM gmx_contract_rows WHERE contract_version = '1'
       EXCEPT
       SELECT item FROM gmx_contract_expected WHERE contract_version = '1'
     ) THEN
    RAISE EXCEPTION 'gmx metric contract v1 differs from the reviewed 20261118114212 rows';
  END IF;
END
$source_state$;

UPDATE arena.sources
   SET currency = 'USD'
 WHERE slug = 'gmx'
   AND adapter_slug = 'gmx'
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
  field.metric,
  field.field_path,
  'source_normalized',
  field.methodology_version,
  'gmx-board-roi-pnl@1',
  ARRAY[7, 30, 90]::smallint[],
  field.value_unit,
  ARRAY['USD']::text[],
  ARRAY['source_payload', 'population_manifest']::text[],
  'population_snapshot',
  interval '6 hours',
  interval '5 minutes'
FROM arena.sources AS source_row
CROSS JOIN (VALUES
  ('roi', 'data.periodAccountStats[].realizedPnl/maxCapital', 'gmx-board-roi@1', 'percent'),
  ('pnl', 'data.periodAccountStats[].realizedPnl', 'gmx-board-pnl@1', 'currency')
) AS field(metric, field_path, methodology_version, value_unit)
WHERE source_row.slug = 'gmx'
ORDER BY field.metric;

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
  'board values are GMX v2 1e30 fixed-point USD, not USDC (#1369)'
FROM arena.sources AS source_row
WHERE source_row.slug = 'gmx';

DO $postflight$
DECLARE
  v_source_id bigint;
BEGIN
  SELECT id INTO v_source_id FROM arena.sources WHERE slug = 'gmx';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF (SELECT currency FROM arena.sources WHERE id = v_source_id) IS DISTINCT FROM 'USD' THEN
    RAISE EXCEPTION 'gmx currency was not moved to USD';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gmx_contract_rows WHERE contract_version = '2') <> 2
     OR EXISTS (
       SELECT item FROM gmx_contract_rows WHERE contract_version = '2'
       EXCEPT
       SELECT item FROM gmx_contract_expected WHERE contract_version = '2'
     ) THEN
    RAISE EXCEPTION 'gmx metric contract v2 rows differ from the reviewed seed';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM gmx_contract_rows WHERE contract_version = '1') <> 2 THEN
    RAISE EXCEPTION 'gmx metric contract v1 rows must remain in place';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM arena.metric_source_contract_retirements AS retirement
     WHERE retirement.source_id = v_source_id
       AND retirement.contract_version = '1'
       AND retirement.superseded_by_version = '2'
  ) THEN
    RAISE EXCEPTION 'gmx metric contract v1 was not retired';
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
    RAISE EXCEPTION 'gmx has a native window without a current USD metric contract';
  END IF;
END
$postflight$;

COMMIT;
