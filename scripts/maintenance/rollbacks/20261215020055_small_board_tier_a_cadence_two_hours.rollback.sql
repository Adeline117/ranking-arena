-- Rollback for 20261215020055_small_board_tier_a_cadence_two_hours.sql (#1230).
--
-- Puts the ten small sources back on the 5 hour board cadence. Only a source
-- still at '2 hours' is changed: a cadence set to something else afterwards is
-- left alone and reported. A second run is a no-op. The worker's hourly
-- scheduler reconcile picks the interval up.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $cadence$
DECLARE
  v_slugs constant text[] := ARRAY[
    'kucoin_futures', 'okx_futures', 'okx_spot', 'lbank_futures', 'phemex_futures',
    'bitget_cfd', 'blofin_futures', 'blofin_spot', 'htx_futures', 'gate_cfd'
  ];
  v_updated bigint;
  v_other text;
BEGIN
  UPDATE arena.sources AS source
     SET cadence_tier_a = interval '5 hours'
   WHERE source.slug = ANY (v_slugs)
     AND source.cadence_tier_a = interval '2 hours';
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  SELECT pg_catalog.string_agg(
           source.slug || '=' || source.cadence_tier_a::text, ', ' ORDER BY source.slug)
  INTO v_other
  FROM arena.sources AS source
  WHERE source.slug = ANY (v_slugs)
    AND source.cadence_tier_a <> interval '5 hours';

  RAISE NOTICE 'small-board tier-a cadence rollback: % sources back to 5 hours; left as they are: %',
    v_updated, COALESCE(v_other, 'none');
END
$cadence$;

COMMIT;
