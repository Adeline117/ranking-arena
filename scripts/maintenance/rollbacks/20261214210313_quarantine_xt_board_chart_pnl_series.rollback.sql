-- Rollback for 20261214210313_quarantine_xt_board_chart_pnl_series.sql (#1053).
--
-- Puts the archived XT `pnl` series rows back into arena.trader_series and
-- arena.trader_series_weekly and removes the batch from the quarantine. The
-- restored rows are the mislabelled ones (a cumulative return stored as pnl):
-- use this only to undo the migration, not to repair a chart. A row whose key
-- exists again (an old parser wrote it back) is left as it is.
-- Without an archived batch this file is a no-op.

BEGIN;

SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '5min';
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL TIME ZONE 'UTC';

LOCK TABLE arena.trader_series_weekly IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.trader_series IN SHARE ROW EXCLUSIVE MODE;

DO $restore$
DECLARE
  v_batch_id constant text := '20261214_xt_board_chart_pnl';
  v_archived bigint;
  v_removed bigint;
BEGIN
  IF pg_catalog.to_regclass('arena.trader_series_quarantine') IS NULL THEN
    RAISE NOTICE 'no series quarantine table: nothing to restore';
    RETURN;
  END IF;

  SELECT pg_catalog.count(*) INTO v_archived
  FROM arena.trader_series_quarantine
  WHERE batch_id = v_batch_id;

  IF v_archived = 0 THEN
    RAISE NOTICE 'xt pnl series batch is not archived: nothing to restore';
    RETURN;
  END IF;

  INSERT INTO arena.trader_series (trader_id, timeframe, metric, ts, value, currency)
  SELECT archived.trader_id, archived.timeframe, archived.metric, archived.point_at,
         archived.value, archived.currency
  FROM arena.trader_series_quarantine AS archived
  WHERE archived.batch_id = v_batch_id
    AND archived.original_table = 'trader_series'
  ON CONFLICT (trader_id, timeframe, metric, ts) DO NOTHING;

  INSERT INTO arena.trader_series_weekly (
    trader_id, timeframe, metric, week_start, value, currency
  )
  SELECT archived.trader_id, archived.timeframe, archived.metric,
         (archived.point_at AT TIME ZONE 'UTC')::pg_catalog.date,
         archived.value, archived.currency
  FROM arena.trader_series_quarantine AS archived
  WHERE archived.batch_id = v_batch_id
    AND archived.original_table = 'trader_series_weekly'
  ON CONFLICT (trader_id, timeframe, metric, week_start) DO NOTHING;

  DELETE FROM arena.trader_series_quarantine WHERE batch_id = v_batch_id;
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  IF v_removed <> v_archived THEN
    RAISE EXCEPTION 'xt pnl series restore removed % of % archived rows', v_removed, v_archived;
  END IF;

  RAISE NOTICE 'restored xt pnl series batch: % rows', v_archived;
END
$restore$;

COMMIT;
