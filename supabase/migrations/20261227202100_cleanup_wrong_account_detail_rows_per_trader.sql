-- Migration: 20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql
-- Description: delete the stored detail rows of bitget_spot, bitget_cfd and
--   blofin_spot that belong to another account (#1676; found in #1637).
--   Replaces 20261219204830, which must not be applied (#1691).
--
-- Why: until PR #1644 these three sources sent their positions, position
--   history and copier requests to the futures endpoints. For a trader who
--   also leads a futures account the exchange answered with that futures
--   account, so the rows stored under the spot / CFD trader describe a
--   different account (`_UMCBL` symbols, leverage, short positions). #1644
--   stopped the capture and the website no longer reads these rows; this
--   removes them.
--
-- Why a replacement: 20261219204830 selected the traders with IN (subquery).
--   Production planned that as a sequential scan of all 13 position_history
--   partitions (about 2.5 GB) and the file hit its own 60 s statement timeout
--   on 2026-12-28 (rolled back, nothing deleted, never recorded). This file
--   handles one trader at a time, every statement filtered by a single
--   trader_id, so each uses the (trader_id, ...) index of its table. Measured
--   read-only on production: about one second per table for the 7,406
--   traders of the three sources.
--
-- What changes (data only, no catalog change), for traders of the three
--   sources, selected by source slug:
--   - arena.positions_current: all rows (measured 2026-12-28: 6).
--   - arena.position_history: all rows (measured: 9,579; none verified).
--   - arena.copier_records: all rows (measured: 9,484).
--   Refuses to run when a position-history row of these sources carries a
--   verified publication (the row guard forbids deleting those), or when the
--   deleted total goes far above what was measured (a wrong source selection).
--
-- Not touched: arena.copier_snapshot_publications / copier_snapshot_rows
--   (immutable by design), arena.trader_stats and arena.ingest_cursors
--   (#1686), every other source.
--
-- Rollout: any order relative to worker and website releases; needs the
--   ingest worker at or after PR #1644 (otherwise the rows are written again).
-- Rollback: none in SQL. Export the rows first
--   (scripts/maintenance/export-wrong-account-detail-rows.mjs); the export is
--   the only copy. A second run deletes nothing.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
-- One budget for the whole DO block (it is a single statement).
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $cleanup$
DECLARE
  v_source_ids integer[];
  v_trader_ids bigint[];
  v_trader_id bigint;
  v_verified bigint := 0;
  v_step bigint;
  v_positions bigint := 0;
  v_history bigint := 0;
  v_copiers bigint := 0;
  -- Measured 19,117 rows on 2026-12-20 and 19,069 on 2026-12-28; the capture
  -- has been off since 2026-12-18, so the total cannot grow.
  c_max_rows CONSTANT bigint := 25000;
BEGIN
  SELECT pg_catalog.array_agg(source_row.id ORDER BY source_row.id)
  INTO v_source_ids
  FROM arena.sources AS source_row
  WHERE source_row.slug IN ('bitget_spot', 'bitget_cfd', 'blofin_spot');

  IF v_source_ids IS NULL THEN
    RAISE NOTICE 'wrong-account cleanup: none of the three sources exists; nothing to do';
    RETURN;
  END IF;

  SELECT pg_catalog.array_agg(trader_row.id ORDER BY trader_row.id)
  INTO v_trader_ids
  FROM arena.traders AS trader_row
  WHERE trader_row.source_id = ANY (v_source_ids);

  IF v_trader_ids IS NULL THEN
    RAISE NOTICE
      'wrong-account cleanup: deleted positions_current=%, position_history=%, copier_records=%',
      v_positions, v_history, v_copiers;
    RETURN;
  END IF;

  -- Refuse before deleting anything when a verified row exists.
  FOREACH v_trader_id IN ARRAY v_trader_ids LOOP
    SELECT pg_catalog.count(*)
    INTO v_step
    FROM arena.position_history AS history_row
    WHERE history_row.trader_id = v_trader_id
      AND history_row.verified_publication_id IS NOT NULL;
    v_verified := v_verified + v_step;
  END LOOP;

  IF v_verified > 0 THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % verified position-history row(s) exist for these sources; refusing',
      v_verified
      USING ERRCODE = '55000';
  END IF;

  FOREACH v_trader_id IN ARRAY v_trader_ids LOOP
    DELETE FROM arena.positions_current AS position_row
    WHERE position_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_positions := v_positions + v_step;

    DELETE FROM arena.position_history AS history_row
    WHERE history_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_history := v_history + v_step;

    DELETE FROM arena.copier_records AS copier_row
    WHERE copier_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_copiers := v_copiers + v_step;

    -- The bound is on what was actually deleted, checked after every trader
    -- so a wrong selection stops early. Raising undoes every delete.
    IF v_positions + v_history + v_copiers > c_max_rows THEN
      RAISE EXCEPTION
        'wrong-account cleanup: % row(s) deleted so far, more than the % expected; refusing',
        v_positions + v_history + v_copiers, c_max_rows
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  RAISE NOTICE
    'wrong-account cleanup: deleted positions_current=%, position_history=%, copier_records=%',
    v_positions, v_history, v_copiers;
END
$cleanup$;

COMMIT;
