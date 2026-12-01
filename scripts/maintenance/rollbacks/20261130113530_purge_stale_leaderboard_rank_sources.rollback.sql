-- Rollback of 20261130113530_purge_stale_leaderboard_rank_sources.sql.
-- Drops public.purge_stale_leaderboard_rank_sources(text, uuid). The
-- publisher checks to_regprocedure before calling it, so after the drop the
-- next publication simply skips the purge (the pre-20261130113530 behaviour).
-- Rows already purged are not restored: they were not served, and the next
-- publication of their source writes its current rows again.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP FUNCTION IF EXISTS public.purge_stale_leaderboard_rank_sources(text, uuid);

COMMIT;
