-- Migration: 20261219204830_cleanup_wrong_account_detail_rows.sql
-- Description: delete the stored detail rows of bitget_spot, bitget_cfd and
--   blofin_spot that belong to another account (#1676; found in #1637).
--
-- Why: until PR #1644 these three sources sent their positions, position
--   history and copier requests to the futures endpoints. For a trader who
--   also leads a futures account the exchange answered with that futures
--   account, so the rows stored under the spot / CFD trader describe a
--   different account (`_UMCBL` symbols, leverage, short positions). #1644
--   stopped the capture and the website no longer reads these rows; this
--   removes them.
--
-- What changes (data only, no catalog change), for traders of the three
--   sources, selected by source slug:
--   - arena.positions_current: all rows (measured 2026-12-20: 6).
--   - arena.position_history: all rows (measured: 9,579; none verified).
--   - arena.copier_records: all rows (measured: 9,532).
--   Refuses to run when a position-history row of these sources carries a
--   verified publication (the row guard forbids deleting those), or when the
--   total is far above what was measured (a wrong source selection).
--
-- Not touched: arena.copier_snapshot_publications / copier_snapshot_rows
--   (immutable by design), arena.trader_stats (separate issue), every other
--   source.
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
  v_verified bigint;
  v_positions bigint;
  v_history bigint;
  v_copiers bigint;
  -- Measured 19,117 rows on 2026-12-20; the capture has been off since
  -- 2026-12-18, so the total cannot grow.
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

  SELECT pg_catalog.count(*)
  INTO v_verified
  FROM arena.position_history AS history_row
  WHERE history_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  )
    AND history_row.verified_publication_id IS NOT NULL;

  IF v_verified > 0 THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % verified position-history row(s) exist for these sources; refusing',
      v_verified
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*) INTO v_positions
  FROM arena.positions_current AS position_row
  WHERE position_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );

  SELECT pg_catalog.count(*) INTO v_history
  FROM arena.position_history AS history_row
  WHERE history_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );

  SELECT pg_catalog.count(*) INTO v_copiers
  FROM arena.copier_records AS copier_row
  WHERE copier_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );

  IF v_positions + v_history + v_copiers > c_max_rows THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % row(s) selected, more than the % expected; refusing',
      v_positions + v_history + v_copiers, c_max_rows
      USING ERRCODE = '55000';
  END IF;

  DELETE FROM arena.positions_current AS position_row
  WHERE position_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );
  GET DIAGNOSTICS v_positions = ROW_COUNT;

  DELETE FROM arena.position_history AS history_row
  WHERE history_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );
  GET DIAGNOSTICS v_history = ROW_COUNT;

  DELETE FROM arena.copier_records AS copier_row
  WHERE copier_row.trader_id IN (
    SELECT trader_row.id
    FROM arena.traders AS trader_row
    WHERE trader_row.source_id = ANY (v_source_ids)
  );
  GET DIAGNOSTICS v_copiers = ROW_COUNT;

  -- The bound again, on what was actually deleted: a row written between the
  -- count above and the delete is covered too. Raising here undoes the deletes.
  IF v_positions + v_history + v_copiers > c_max_rows THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % row(s) deleted, more than the % expected; refusing',
      v_positions + v_history + v_copiers, c_max_rows
      USING ERRCODE = '55000';
  END IF;

  RAISE NOTICE
    'wrong-account cleanup: deleted positions_current=%, position_history=%, copier_records=%',
    v_positions, v_history, v_copiers;
END
$cleanup$;

COMMIT;
