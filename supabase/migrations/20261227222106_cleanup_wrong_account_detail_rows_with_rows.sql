-- Migration: 20261227222106_cleanup_wrong_account_detail_rows_with_rows.sql
-- Description: delete the stored detail rows of bitget_spot, bitget_cfd and
--   blofin_spot that belong to another account (#1676; found in #1637).
--   Replaces 20261219204830 and 20261227202100, which must not be applied
--   (#1691, #1704).
--
-- Why: until PR #1644 these three sources sent their positions, position
--   history and copier requests to the futures endpoints. For a trader who
--   also leads a futures account the exchange answered with that futures
--   account, so the rows stored under the spot / CFD trader describe a
--   different account (`_UMCBL` symbols, leverage, short positions). #1644
--   stopped the capture and the website no longer reads these rows; this
--   removes them.
--
-- Why a second replacement:
--   - 20261219204830 selected the traders with IN (subquery); production
--     planned the position_history delete as a sequential scan of all 13
--     partitions and the file hit its 60 s statement timeout (2026-12-28,
--     rolled back).
--   - 20261227202100 ran four statements for each of the 7,411 traders of
--     the three sources (about 30,000 executions, each probing 13
--     position_history and 47 copier_records partitions). The same loop
--     measured 19.5 s read-only; the apply was still running after 36 s when
--     the client connection dropped (2026-12-28, rolled back).
--   - Only about 185 of those traders have any row. This file finds them
--     with one correlated query per table (the subquery is evaluated once
--     per trader through the trader_id index; measured read-only on
--     production: 1.2 s for position_history, 1.1 s for copier_records) and
--     deletes for those traders only, one trader_id per statement.
--
-- What changes (data only, no catalog change), for traders of the three
--   sources, selected by source slug:
--   - arena.positions_current: all rows (measured 2026-12-28: 6).
--   - arena.position_history: all rows (measured: 9,579; none verified).
--   - arena.copier_records: all rows (measured: 9,484).
--   Refuses to run when a position-history row of these sources carries a
--   verified publication (the row guard forbids deleting those), or when the
--   total is far above what was measured (a wrong source selection).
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
  v_position_trader_ids bigint[];
  v_history_trader_ids bigint[];
  v_copier_trader_ids bigint[];
  v_trader_id bigint;
  v_verified bigint;
  v_expected_positions bigint;
  v_expected_history bigint;
  v_expected_copiers bigint;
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

  -- The traders that have rows, one correlated count per trader. The
  -- aggregate subquery cannot be flattened into a join, so it runs once per
  -- trader with a single trader_id.
  SELECT
    COALESCE(
      pg_catalog.array_agg(trader_row.id ORDER BY trader_row.id)
        FILTER (WHERE counted.row_count > 0),
      '{}'::bigint[]
    ),
    COALESCE(pg_catalog.sum(counted.row_count), 0),
    COALESCE(pg_catalog.sum(counted.verified_count), 0)
  INTO v_history_trader_ids, v_expected_history, v_verified
  FROM arena.traders AS trader_row
  CROSS JOIN LATERAL (
    SELECT
      pg_catalog.count(*) AS row_count,
      pg_catalog.count(history_row.verified_publication_id) AS verified_count
    FROM arena.position_history AS history_row
    WHERE history_row.trader_id = trader_row.id
  ) AS counted
  WHERE trader_row.source_id = ANY (v_source_ids);

  IF v_verified > 0 THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % verified position-history row(s) exist for these sources; refusing',
      v_verified
      USING ERRCODE = '55000';
  END IF;

  SELECT
    COALESCE(
      pg_catalog.array_agg(trader_row.id ORDER BY trader_row.id)
        FILTER (WHERE counted.row_count > 0),
      '{}'::bigint[]
    ),
    COALESCE(pg_catalog.sum(counted.row_count), 0)
  INTO v_copier_trader_ids, v_expected_copiers
  FROM arena.traders AS trader_row
  CROSS JOIN LATERAL (
    SELECT pg_catalog.count(*) AS row_count
    FROM arena.copier_records AS copier_row
    WHERE copier_row.trader_id = trader_row.id
  ) AS counted
  WHERE trader_row.source_id = ANY (v_source_ids);

  SELECT
    COALESCE(
      pg_catalog.array_agg(trader_row.id ORDER BY trader_row.id)
        FILTER (WHERE counted.row_count > 0),
      '{}'::bigint[]
    ),
    COALESCE(pg_catalog.sum(counted.row_count), 0)
  INTO v_position_trader_ids, v_expected_positions
  FROM arena.traders AS trader_row
  CROSS JOIN LATERAL (
    SELECT pg_catalog.count(*) AS row_count
    FROM arena.positions_current AS position_row
    WHERE position_row.trader_id = trader_row.id
  ) AS counted
  WHERE trader_row.source_id = ANY (v_source_ids);

  IF v_expected_positions + v_expected_history + v_expected_copiers > c_max_rows THEN
    RAISE EXCEPTION
      'wrong-account cleanup: % row(s) selected, more than the % expected; refusing',
      v_expected_positions + v_expected_history + v_expected_copiers, c_max_rows
      USING ERRCODE = '55000';
  END IF;

  FOREACH v_trader_id IN ARRAY v_position_trader_ids LOOP
    DELETE FROM arena.positions_current AS position_row
    WHERE position_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_positions := v_positions + v_step;
  END LOOP;

  FOREACH v_trader_id IN ARRAY v_history_trader_ids LOOP
    DELETE FROM arena.position_history AS history_row
    WHERE history_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_history := v_history + v_step;
  END LOOP;

  FOREACH v_trader_id IN ARRAY v_copier_trader_ids LOOP
    DELETE FROM arena.copier_records AS copier_row
    WHERE copier_row.trader_id = v_trader_id;
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_copiers := v_copiers + v_step;
  END LOOP;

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
