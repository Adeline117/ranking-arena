-- Migration: 20261130142226_rank_board_hero_counts.sql
-- Description: public.get_hero_stats_by_rank_board() — the per-rank-board
--   denominator of the profile badge "beats X% of traders" (#728).
--
-- Why: once a season is published per rank board (20261130114330), a rank is
--   numbered within its board. The badge divides the 90D rank by
--   get_hero_stats().trader_count, which counts both boards; for a board rank
--   that is the wrong population (a USDx rank 1 of ~1,000 would read as
--   "beats 99.99% of ~10,000"). The website therefore hides the badge for a
--   board rank until a same-population count exists; this is that count.
--
-- What: one new function, nothing else.
--   public.get_hero_stats_by_rank_board()
--     RETURNS TABLE(rank_board text, trader_count bigint)
--   counts the served 90D rows with performance (NOT idle_window), grouped by
--   the row's rank_board: exactly get_hero_stats()'s population and
--   predicate, split by board. rank_board NULL is one group (a season that is
--   not split), so the sum over groups equals get_hero_stats().trader_count.
--   LANGUAGE sql, STABLE, SECURITY DEFINER, search_path pinned,
--   statement_timeout 5s (the same budget as get_hero_stats: one pass of the
--   view's row policy). EXECUTE: anon, authenticated, service_role, like
--   get_hero_stats. get_hero_stats itself is not touched.
--
-- Serving continuity: no table, view, head, fence or expected set changes.
--
-- Safety: requires public.public_ranked_leaderboard.rank_board (text) from
--   20261130114329, and refuses to replace a function of the same name with
--   another body (replay of this body is a no-op).
--
-- Order: after 20261130114329. The website reads it only for a row whose
--   rank_board is set, so it may ship before or after this migration (before:
--   the badge stays hidden for board ranks, as it is today).
-- Rollback: scripts/maintenance/rollbacks/20261130142226_rank_board_hero_counts.rollback.sql
-- Proof: supabase/migrations/__tests__/rank-board-hero-counts.pg17.sh
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = pg_catalog.to_regclass('public.public_ranked_leaderboard')
      AND attribute.attname = 'rank_board'
      AND attribute.atttypid = 'pg_catalog.text'::pg_catalog.regtype
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = pg_catalog.to_regclass('public.public_ranked_leaderboard')
      AND attribute.attname = 'idle_window'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has no rank_board / idle_window column; apply 20261130114329 first';
  END IF;

  IF pg_catalog.to_regprocedure('public.get_hero_stats_by_rank_board()') IS NOT NULL
     AND (
       SELECT pg_catalog.btrim(procedure_row.prosrc, E' \n')
       FROM pg_catalog.pg_proc AS procedure_row
       WHERE procedure_row.oid = pg_catalog.to_regprocedure('public.get_hero_stats_by_rank_board()')
     ) IS DISTINCT FROM pg_catalog.btrim($body$
  SELECT ranked.rank_board, pg_catalog.count(*)
  FROM public.public_ranked_leaderboard AS ranked
  WHERE ranked.season_id = '90D'
    AND NOT ranked.idle_window
  GROUP BY ranked.rank_board;
$body$, E' \n') THEN
    RAISE EXCEPTION 'public.get_hero_stats_by_rank_board() exists with another body; refusing to replace it';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_hero_stats_by_rank_board()
RETURNS TABLE(rank_board text, trader_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '5s'
AS $function$
  SELECT ranked.rank_board, pg_catalog.count(*)
  FROM public.public_ranked_leaderboard AS ranked
  WHERE ranked.season_id = '90D'
    AND NOT ranked.idle_window
  GROUP BY ranked.rank_board;
$function$;

ALTER FUNCTION public.get_hero_stats_by_rank_board() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_hero_stats_by_rank_board() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hero_stats_by_rank_board() TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.get_hero_stats_by_rank_board() IS
  'Served 90D rows with performance per rank board (#728): the get_hero_stats() population grouped by rank_board (NULL = season not split). Denominator of the profile percentile badge for a board rank.';

NOTIFY pgrst, 'reload schema';

COMMIT;
