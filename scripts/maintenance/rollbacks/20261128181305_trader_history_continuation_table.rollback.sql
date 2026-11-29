-- Rollback of 20261128181305_trader_history_continuation_table.sql.
-- Not a migration: applied by hand only inside an owner-approved window.
--
-- The migration copied the markers and left traders.meta.history_truncated
-- in place, so dropping the table returns to the previous state as long as
-- only the previous worker (which reads traders.meta) is running.
--
-- Do NOT run it after the worker release that reads
-- arena.trader_history_continuation has run: from then on markers are
-- written only to the table, and dropping it would lose every truncation and
-- continuation pointer recorded since (the older meta copies would come back
-- stale). Roll the worker back first, or copy the table back into
-- traders.meta in a reviewed statement.
--
-- DROP TABLE takes ACCESS EXCLUSIVE on the table and, for its foreign key,
-- SHARE ROW EXCLUSIVE on arena.traders: lock_timeout 3 s, so during a
-- publication it fails without waiting longer; re-run it between windows.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP TABLE IF EXISTS arena.trader_history_continuation;

DO $postflight$
BEGIN
  IF pg_catalog.to_regclass('arena.trader_history_continuation') IS NOT NULL THEN
    RAISE EXCEPTION 'arena.trader_history_continuation still exists';
  END IF;
END
$postflight$;

COMMIT;
