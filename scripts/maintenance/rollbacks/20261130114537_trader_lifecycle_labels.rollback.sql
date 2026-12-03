-- Rollback of 20261130114537_trader_lifecycle_labels.sql.
-- Drops the lookup and refresh functions and the two label tables. Nothing
-- else references them: the worker maintenance step and the website filters
-- check to_regprocedure first and skip when the functions are gone, and the
-- filters are off by default. Labels are derived data; a later re-apply
-- rebuilds them with one refresh pass.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP FUNCTION IF EXISTS public.arena_trader_lifecycle_lookup(jsonb);
DROP FUNCTION IF EXISTS arena.refresh_trader_lifecycle_batch(integer, integer);
DROP TABLE IF EXISTS arena.trader_lifecycle_refresh_state;
DROP TABLE IF EXISTS arena.trader_lifecycle;

COMMIT;
