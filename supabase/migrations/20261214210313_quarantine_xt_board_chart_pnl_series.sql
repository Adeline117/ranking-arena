-- Migration: 20261214210313_quarantine_xt_board_chart_pnl_series.sql
-- Description: Move the stored XT `pnl` chart series into the private series
--   quarantine and delete them from the serving series tables (#1053).
--
-- Why: until #1126 the XT adapter published the board row's embedded chart as
--   a `pnl` series with the values verbatim. That chart is the cumulative
--   return as a decimal (it ends on the row's incomeRate and its trough is the
--   row's maxRetraction), not a USDT amount. XT has no profile series, so
--   every stored XT `pnl` series row came from that chart: there is no
--   legitimate one to keep. #1126 writes the chart as `roi` in percent; a
--   board replacement only owns its own metric, so the old rows stay until
--   they are removed here.
--
-- Production evidence (read-only, 2026-12-15 05:01-05:02Z):
--   arena.trader_series: xt_futures only (xt_spot 0), metric pnl, all USDT,
--     251,584 rows (tf7 13,874 / tf30 59,460 / tf90 178,250), ~1,982 traders,
--     values between -1 and 21.4147, none with |value| > 100.
--   arena.trader_series_weekly: 1,531 rows (xt_futures 402, xt_spot 1,129),
--     all USDT, values between -0.9999 and 2.0065.
--   A minimum of exactly -1 is a -100% return: these are ratios.
--
-- Order: apply only after the ingest release that contains #1126 is running
--   on every node. The old parser re-inserts `pnl` rows on its next board
--   capture. The preflight requires stored XT `roi` series rows, which only
--   the new parser writes; it cannot see a second, older worker.
--
-- Guards: row and trader counts inside the reviewed ranges; every target row
--   USDT, timeframe 7/30/90 and |value| <= 100 (a real USDT amount would not
--   pass); the batch not archived before; archived = counted = deleted, and
--   every deleted row checked to be a pnl row of an XT trader; the other
--   series of those traders unchanged. Any failed guard aborts the whole
--   transaction. With no target row left the file is a no-op (replay).
--
-- Cost: the daily table is 17 partitions, about 13.5M rows and 4.2 GB, on a
--   2 GB instance. Every statement reaches it through the XT trader ids (the
--   primary key prefix); none scans it whole. Dry-run in a rolled-back
--   transaction and time it before applying; keep clear of the scoring rounds.
--
-- Reversible: the rows are copied to arena.trader_series_quarantine first.
-- Rollback: scripts/maintenance/rollbacks/20261214210313_quarantine_xt_board_chart_pnl_series.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '5min';
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL TIME ZONE 'UTC';

-- Same definition as 20260715222304 / 20261111194845: present wherever one of
-- them was applied, created here otherwise.
CREATE TABLE IF NOT EXISTS arena.trader_series_quarantine (
  batch_id text NOT NULL,
  source_slug text NOT NULL,
  original_table text NOT NULL CHECK (
    original_table IN ('trader_series', 'trader_series_weekly')
  ),
  trader_id bigint NOT NULL,
  timeframe smallint NOT NULL,
  metric text NOT NULL,
  point_at timestamptz NOT NULL,
  value numeric NOT NULL,
  currency text NOT NULL,
  reason text NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (
    batch_id,
    original_table,
    trader_id,
    timeframe,
    metric,
    point_at
  )
);

ALTER TABLE arena.trader_series_quarantine ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE arena.trader_series_quarantine FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE arena.trader_series_quarantine TO service_role;

-- The maintenance worker locks/upserts weekly before deleting old daily rows.
-- Match its lock order (as 20260715222304 does).
LOCK TABLE arena.trader_series_weekly IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.trader_series IN SHARE ROW EXCLUSIVE MODE;

-- The XT trader ids, once. Every statement below reaches the series tables
-- through trader_id, the leading column of both primary keys: the daily table
-- is 17 partitions and about 4 GB, and nothing here may scan it whole while
-- the locks above hold ingest writes back.
CREATE TEMP TABLE xt_series_quarantine_traders ON COMMIT DROP AS
SELECT trader.id AS trader_id, source.slug AS source_slug
FROM arena.traders AS trader
JOIN arena.sources AS source ON source.id = trader.source_id
WHERE source.slug = ANY (ARRAY['xt_futures', 'xt_spot']);

ALTER TABLE xt_series_quarantine_traders ADD PRIMARY KEY (trader_id);
ANALYZE xt_series_quarantine_traders;

DO $quarantine$
DECLARE
  v_batch_id constant text := '20261214_xt_board_chart_pnl';
  v_reason constant text := 'xt_board_chart_is_cumulative_roi_not_pnl';
  v_daily_count bigint;
  v_weekly_count bigint;
  v_target_traders bigint;
  v_existing_archive bigint;
  v_archived_daily bigint;
  v_archived_weekly bigint;
  v_deleted_daily bigint;
  v_deleted_weekly bigint;
  v_deleted_daily_foreign bigint;
  v_deleted_weekly_foreign bigint;
  v_kept_daily_before bigint;
  v_kept_weekly_before bigint;
  v_kept_daily_after bigint;
  v_kept_weekly_after bigint;
BEGIN
  SELECT pg_catalog.count(*)
  INTO v_daily_count
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id
  WHERE series.metric = 'pnl';

  SELECT pg_catalog.count(*)
  INTO v_weekly_count
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series_weekly AS series ON series.trader_id = xt.trader_id
  WHERE series.metric = 'pnl';

  IF v_daily_count = 0 AND v_weekly_count = 0 THEN
    RAISE NOTICE 'no xt pnl series rows to quarantine';
    RETURN;
  END IF;

  SELECT pg_catalog.count(*)
  INTO v_existing_archive
  FROM arena.trader_series_quarantine
  WHERE batch_id = v_batch_id;

  IF v_existing_archive <> 0 THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: batch already archived (% rows) while % daily and % weekly target rows exist; an old parser is still writing',
      v_existing_archive, v_daily_count, v_weekly_count;
  END IF;

  -- #1126 must be live: only the new parser writes an XT roi series.
  IF NOT EXISTS (
    SELECT 1
    FROM xt_series_quarantine_traders AS xt
    JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id
    WHERE series.metric = 'roi'
  ) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: no stored xt roi series, the #1126 parser is not live yet';
  END IF;

  -- 251,584 daily rows on 2026-12-15, growing by a few thousand a day until
  -- the parser changes, shrinking as rows age out of the 90 day window.
  IF NOT (v_daily_count BETWEEN 200000 AND 350000) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: unexpected daily row count %', v_daily_count;
  END IF;

  -- 1,531 weekly rows on 2026-12-15; the downsampler may add some.
  IF v_weekly_count <> 0 AND NOT (v_weekly_count BETWEEN 1000 AND 4000) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: unexpected weekly row count %', v_weekly_count;
  END IF;

  SELECT pg_catalog.count(*)
  INTO v_target_traders
  FROM xt_series_quarantine_traders AS xt
  WHERE EXISTS (
          SELECT 1 FROM arena.trader_series AS series
          WHERE series.trader_id = xt.trader_id AND series.metric = 'pnl'
        )
     OR EXISTS (
          SELECT 1 FROM arena.trader_series_weekly AS series
          WHERE series.trader_id = xt.trader_id AND series.metric = 'pnl'
        );

  IF NOT (v_target_traders BETWEEN 1500 AND 3500) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: unexpected trader count %', v_target_traders;
  END IF;

  -- Every target row must look like what was reviewed: a decimal return in
  -- USDT-labelled rows. A real amount (thousands) refuses the whole batch.
  IF EXISTS (
    SELECT 1
    FROM xt_series_quarantine_traders AS xt
    JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id
    WHERE series.metric = 'pnl'
      AND (
        series.currency <> 'USDT'
        OR series.timeframe NOT IN (7, 30, 90)
        OR pg_catalog.abs(series.value) > 100
      )
  ) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: a daily row is not a USDT-labelled decimal return';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM xt_series_quarantine_traders AS xt
    JOIN arena.trader_series_weekly AS series ON series.trader_id = xt.trader_id
    WHERE series.metric = 'pnl'
      AND (
        series.currency <> 'USDT'
        OR series.timeframe NOT IN (7, 30, 90)
        OR pg_catalog.abs(series.value) > 100
      )
  ) THEN
    RAISE EXCEPTION
      'refusing xt pnl series quarantine: a weekly row is not a USDT-labelled decimal return';
  END IF;

  -- The other series of the same traders must come through untouched. Rows
  -- of other traders cannot be reached: every DELETE below joins this set.
  SELECT pg_catalog.count(*) INTO v_kept_daily_before
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id
  WHERE series.metric <> 'pnl';

  SELECT pg_catalog.count(*) INTO v_kept_weekly_before
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series_weekly AS series ON series.trader_id = xt.trader_id
  WHERE series.metric <> 'pnl';

  INSERT INTO arena.trader_series_quarantine (
    batch_id, source_slug, original_table, trader_id, timeframe, metric,
    point_at, value, currency, reason
  )
  SELECT
    v_batch_id, xt.source_slug, 'trader_series', series.trader_id, series.timeframe,
    series.metric, series.ts, series.value, series.currency, v_reason
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id
  WHERE series.metric = 'pnl';
  GET DIAGNOSTICS v_archived_daily = ROW_COUNT;

  INSERT INTO arena.trader_series_quarantine (
    batch_id, source_slug, original_table, trader_id, timeframe, metric,
    point_at, value, currency, reason
  )
  SELECT
    v_batch_id, xt.source_slug, 'trader_series_weekly', series.trader_id, series.timeframe,
    series.metric, series.week_start::pg_catalog.timestamp AT TIME ZONE 'UTC',
    series.value, series.currency, v_reason
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series_weekly AS series ON series.trader_id = xt.trader_id
  WHERE series.metric = 'pnl';
  GET DIAGNOSTICS v_archived_weekly = ROW_COUNT;

  IF v_archived_daily <> v_daily_count OR v_archived_weekly <> v_weekly_count THEN
    RAISE EXCEPTION
      'xt pnl series quarantine copy mismatch: daily %/%, weekly %/%',
      v_archived_daily, v_daily_count, v_archived_weekly, v_weekly_count;
  END IF;

  -- Delete and check what was deleted, row by row: each must be a pnl row of
  -- an XT trader, and as many as were archived.
  WITH deleted AS (
    DELETE FROM arena.trader_series AS series
    USING xt_series_quarantine_traders AS xt
    WHERE series.trader_id = xt.trader_id
      AND series.metric = 'pnl'
    RETURNING series.trader_id, series.metric
  )
  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (
           WHERE deleted.metric <> 'pnl'
              OR NOT EXISTS (
                   SELECT 1 FROM xt_series_quarantine_traders AS xt
                   WHERE xt.trader_id = deleted.trader_id
                 )
         )
  INTO v_deleted_daily, v_deleted_daily_foreign
  FROM deleted;

  WITH deleted AS (
    DELETE FROM arena.trader_series_weekly AS series
    USING xt_series_quarantine_traders AS xt
    WHERE series.trader_id = xt.trader_id
      AND series.metric = 'pnl'
    RETURNING series.trader_id, series.metric
  )
  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (
           WHERE deleted.metric <> 'pnl'
              OR NOT EXISTS (
                   SELECT 1 FROM xt_series_quarantine_traders AS xt
                   WHERE xt.trader_id = deleted.trader_id
                 )
         )
  INTO v_deleted_weekly, v_deleted_weekly_foreign
  FROM deleted;

  IF v_deleted_daily <> v_archived_daily OR v_deleted_weekly <> v_archived_weekly
     OR v_deleted_daily_foreign <> 0 OR v_deleted_weekly_foreign <> 0 THEN
    RAISE EXCEPTION
      'xt pnl series quarantine delete mismatch: daily %/% (% foreign), weekly %/% (% foreign)',
      v_deleted_daily, v_archived_daily, v_deleted_daily_foreign,
      v_deleted_weekly, v_archived_weekly, v_deleted_weekly_foreign;
  END IF;

  SELECT pg_catalog.count(*) INTO v_kept_daily_after
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series AS series ON series.trader_id = xt.trader_id;

  SELECT pg_catalog.count(*) INTO v_kept_weekly_after
  FROM xt_series_quarantine_traders AS xt
  JOIN arena.trader_series_weekly AS series ON series.trader_id = xt.trader_id;

  IF v_kept_daily_after <> v_kept_daily_before
     OR v_kept_weekly_after <> v_kept_weekly_before THEN
    RAISE EXCEPTION
      'xt pnl series quarantine changed other series of the xt traders: daily %/%, weekly %/%',
      v_kept_daily_before, v_kept_daily_after,
      v_kept_weekly_before, v_kept_weekly_after;
  END IF;

  RAISE NOTICE
    'quarantined xt pnl series rows: daily=%, weekly=%, traders=%',
    v_deleted_daily, v_deleted_weekly, v_target_traders;
END
$quarantine$;

COMMIT;
