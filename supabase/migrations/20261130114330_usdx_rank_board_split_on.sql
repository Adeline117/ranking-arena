-- Migration: 20261130114330_usdx_rank_board_split_on.sql
-- Description: USDx rank board, step 2 of 2 (#728): turn the split ON.
--   Replaces only arena.leaderboard_rank_board_split_enabled() with true.
--   From each season's next publication on, rerank stamps rank_board
--   ('usd' / 'usdx' from arena.sources.currency) and numbers rank within
--   (season, rank_board); seal checks it. The scoring worker that reads
--   public.arena_rank_board_state scores each board as its own cohort.
--
-- Serving continuity: no row, head, fence or expected set is touched. Every
--   current head (season-global ranks) keeps serving until that season's next
--   publication replaces it atomically, in the publication transaction.
--
-- Order (docs/USDX_RANK_BOARD_DESIGN_2026-11-30.md section 4): ONLY after
--   20261130114329_usdx_rank_board_columns is applied, the website that filters on rank_board is
--   served (otherwise the default list shows two "rank 1"), the scoring worker
--   that reads arena_rank_board_state is deployed, and the remaining readers
--   of rank (design section 2.5) are handled.
-- Rollback: scripts/maintenance/rollbacks/20261130114330_usdx_rank_board_split_on.rollback.sql (split off;
--   the next publication clears rank_board and restores season-global ranks).
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.rerank_leaderboard_publication(text,uuid)')
     ), 'absent') <> ALL (ARRAY['7101f51b0be8ada3347f0a456b90ca3efeed8187a6227ddb1eb461188c893d45']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.rerank_leaderboard_publication(text,uuid) is not the 20261130114329 body; apply that first';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.seal_leaderboard_rank_publication(text,uuid,jsonb)')
     ), 'absent') <> ALL (ARRAY['4b3831efff8ae6e6703dc09d17ce54bed329b60ad1973de8cffc630154e1260b']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.seal_leaderboard_rank_publication(text,uuid,jsonb) is not the 20261130114329 body; apply that first';
  END IF;
  IF pg_catalog.to_regprocedure('arena.leaderboard_rank_board_split_enabled()') IS NULL
     OR pg_catalog.to_regprocedure('arena.leaderboard_rank_board_for_source(text)') IS NULL THEN
    RAISE EXCEPTION '20261130114329_usdx_rank_board_columns is required';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION arena.leaderboard_rank_board_split_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  -- leaderboard-rank-board-split@1
  SELECT true
$function$;

ALTER FUNCTION arena.leaderboard_rank_board_split_enabled() OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.leaderboard_rank_board_split_enabled() FROM PUBLIC, anon, authenticated, service_role;

-- Every expected source of every season must map to exactly one board now;
-- otherwise the next publication would refuse. Fail here instead.
DO $postflight$
BEGIN
  IF NOT arena.leaderboard_rank_board_split_enabled() THEN
    RAISE EXCEPTION 'the rank board split did not turn on';
  END IF;
  PERFORM arena.leaderboard_rank_board_for_source(expected.filter_source)
    FROM (SELECT DISTINCT filter_source FROM public.arena_freshness_expected_sources()) AS expected;
END
$postflight$;

COMMIT;
