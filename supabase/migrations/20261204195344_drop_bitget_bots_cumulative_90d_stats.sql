-- Migration: 20261204195344_drop_bitget_bots_cumulative_90d_stats.sql
-- Description: Delete the arena.trader_stats rows of bitget_bots_futures and
--   bitget_bots_spot at timeframe 90 (#972).
--
-- Why: Bitget's tradeStrategyInfo lists a bot's figures in performances[]
--   tagged performanceType 7 / 30 / 90. The entry tagged 90 is not a 90-day
--   window: it is the cumulative value since the bot was created. Production,
--   354 bots (2026-12-05, #719): for bots older than 100 days it equals the
--   top-level cumulative value within 1% in 115 of 153, no less often than
--   for bots younger than 85 days where the two must be equal (106 of 170);
--   the 30-day value does so in 1 of 179 and the 7-day value in 5 of 231.
--   The parser stored that entry as timeframe 90, so these rows present a
--   lifetime figure as a 90-day one (2026-12-05: 814 + 811 = 1,625 rows).
--   The cumulative value itself is stored as timeframe 0 from the top-level
--   fields and is not touched. Owner decision 2026-12-05 (#719): bots are
--   ranked on 7D and 30D only; no 90D value is registered or derived.
--
--   Nothing is exported first: every deleted row can be re-parsed from the
--   detail RAW it came from, and the figure it holds stays in the trader's
--   timeframe 0 row.
--
-- ORDER (mandatory): apply only AFTER the worker release whose parser no
--   longer writes timeframe 90 for these sources (#977). An older worker
--   writes the rows back on its next detail crawl. The migration proves the
--   order from the data: the detail crawl writes a bot's 7D and 90D rows in
--   one publication, so under the old parser the newest 90D row is as new as
--   the newest 7D row. It refuses unless the newest 7D row is at least ten
--   minutes newer than the newest 90D row.
--
-- Scope and guards: exactly the two sources (by slug and adapter), timeframe
--   90 only; refuses when either source is missing or re-adaptered, and when
--   more than 2,500 rows would go (1,625 on 2026-12-05). No row to delete is
--   a no-op, so a replay succeeds. arena.trader_stats has no DELETE trigger
--   and nothing references its rows.
--
-- POSTDEPLOY. Touches no table the worker startup gate or 192134 guards.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $migration$
DECLARE
  c_max_rows constant integer := 2500;
  v_source_ids smallint[];
  v_rows integer;
  v_newest_90d timestamptz;
  v_newest_7d timestamptz;
  v_deleted integer;
BEGIN
  SELECT pg_catalog.array_agg(source_row.id ORDER BY source_row.id)
    INTO v_source_ids
    FROM arena.sources AS source_row
   WHERE source_row.slug IN ('bitget_bots_futures', 'bitget_bots_spot')
     AND source_row.adapter_slug = 'bitget_bots';
  IF v_source_ids IS NULL OR pg_catalog.cardinality(v_source_ids) <> 2 THEN
    RAISE EXCEPTION 'bitget_bots 90D cleanup source drift: expected bitget_bots_futures and bitget_bots_spot on adapter bitget_bots';
  END IF;

  SELECT pg_catalog.count(*)::integer, pg_catalog.max(stats.as_of)
    INTO v_rows, v_newest_90d
    FROM arena.trader_stats AS stats
    JOIN arena.traders AS trader ON trader.id = stats.trader_id
   WHERE trader.source_id = ANY (v_source_ids)
     AND stats.timeframe = 90;

  IF v_rows = 0 THEN
    RAISE NOTICE 'bitget_bots 90D cleanup: nothing to delete';
    RETURN;
  END IF;
  IF v_rows > c_max_rows THEN
    RAISE EXCEPTION 'bitget_bots 90D cleanup would delete % rows, more than the reviewed bound %', v_rows, c_max_rows;
  END IF;

  SELECT pg_catalog.max(stats.as_of)
    INTO v_newest_7d
    FROM arena.trader_stats AS stats
    JOIN arena.traders AS trader ON trader.id = stats.trader_id
   WHERE trader.source_id = ANY (v_source_ids)
     AND stats.timeframe = 7;
  IF v_newest_7d IS NULL OR v_newest_7d < v_newest_90d + interval '10 minutes' THEN
    RAISE EXCEPTION 'bitget_bots 90D cleanup refused: the newest 90D row (%) is as new as the newest 7D row (%); deploy the worker that no longer writes 90D first (#977)', v_newest_90d, v_newest_7d;
  END IF;

  DELETE FROM arena.trader_stats AS stats
   USING arena.traders AS trader
   WHERE trader.id = stats.trader_id
     AND trader.source_id = ANY (v_source_ids)
     AND stats.timeframe = 90;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> v_rows THEN
    RAISE EXCEPTION 'bitget_bots 90D cleanup deleted % rows, expected %', v_deleted, v_rows;
  END IF;
  RAISE NOTICE 'bitget_bots 90D cleanup: deleted % rows', v_deleted;
END
$migration$;

COMMIT;
