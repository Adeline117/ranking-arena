-- Rollback of 20261130142226_rank_board_hero_counts.sql: drops
-- public.get_hero_stats_by_rank_board(). Nothing else depends on it in the
-- database; the website hides the board-rank percentile badge when the RPC is
-- missing. A second run is a no-op. Not a migration: applied by hand only
-- inside an owner-approved window. Must run BEFORE the rollback of
-- 20261130114329 (it reads the column that migration adds).

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP FUNCTION IF EXISTS public.get_hero_stats_by_rank_board();

NOTIFY pgrst, 'reload schema';

COMMIT;
