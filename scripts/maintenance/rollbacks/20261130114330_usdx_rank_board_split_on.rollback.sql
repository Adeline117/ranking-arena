-- Rollback of 20261130114330_usdx_rank_board_split_on.sql: turn the USDx rank board split OFF.
-- Only arena.leaderboard_rank_board_split_enabled() changes (back to false).
-- The current heads (per-board ranks) keep serving; each season's next
-- publication clears rank_board and restores the season-global order in its
-- own transaction. Roll the website back only AFTER that (design section 5).
-- A second run is a no-op. Not a migration: applied by hand only inside an
-- owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE OR REPLACE FUNCTION arena.leaderboard_rank_board_split_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  -- leaderboard-rank-board-split@1
  SELECT false
$function$;

ALTER FUNCTION arena.leaderboard_rank_board_split_enabled() OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.leaderboard_rank_board_split_enabled() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
