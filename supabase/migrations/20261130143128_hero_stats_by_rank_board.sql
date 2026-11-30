-- Migration: hero_stats_by_rank_board
-- Description: new read-only function public.get_hero_stats_by_rank_board():
--   the get_hero_stats() counts, grouped by public_ranked_leaderboard.rank_board.
--
-- Why (#728, USDx rank board): the profile badge "beats X% of traders" divides
--   a trader's 90D rank by get_hero_stats().trader_count. Once a season is
--   published per rank board, rank is numbered within the board ('usd' or
--   'usdx'), while get_hero_stats() still counts both boards together, so the
--   badge would overstate every trader's placement. The website hides the
--   badge for a row that carries a rank board until it can read this function,
--   then divides by the trader's own board count.
--
-- What it adds, and nothing else:
--   public.get_hero_stats_by_rank_board()
--     RETURNS TABLE(rank_board text, exchange_count bigint, trader_count bigint)
--   One row per rank_board value among the served 90D rows that have
--   performance in the period (NOT idle_window), with the same predicates and
--   the same two counts as get_hero_stats() (20261124225312). While the split
--   is off every 90D row has rank_board NULL, so it returns one row
--   (NULL, get_hero_stats() exchange_count, get_hero_stats() trader_count).
--   With the split on it returns a 'usd' row and a 'usdx' row whose trader
--   counts add up to get_hero_stats().trader_count. An empty board returns no
--   row (the website then shows no percentile).
--   LANGUAGE sql, STABLE, SECURITY DEFINER, owner postgres, search_path
--   pg_catalog, pg_temp and statement_timeout 5s like get_hero_stats();
--   EXECUTE for anon, authenticated and service_role only.
--   get_hero_stats(), the view, every table and every other function are not
--   touched.
--
-- Safety: refuses unless public.public_ranked_leaderboard has a text
--   rank_board column (20261130114329) and a boolean idle_window column
--   (20261123021904), and unless the function is absent or is exactly this
--   migration's (body sha256, configuration, owner, security, result type and
--   ACL; replay). A replay changes nothing.
--
-- Order: after 20261130114329_usdx_rank_board_columns (it reads rank_board).
--   The website may serve before or after it: until it is applied the RPC is
--   missing (PGRST202) and the badge for a split row stays hidden, exactly as
--   before. It does not depend on 20261130114330 (the split switch).
-- Rollback: DROP FUNCTION public.get_hero_stats_by_rank_board(); the website
--   then hides the badge for split rows again.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $migration$
DECLARE
  v_existing record;
  v_after record;
  v_reviewed_body_sha256 constant text :=
    'f758b4b8a6f63506a121071bb5b22d88d097943d1207e723e3f432a5d03f8260';
  v_reviewed_config constant pg_catalog.text[] :=
    ARRAY['search_path=pg_catalog, pg_temp', 'statement_timeout=5s'];
  v_reviewed_acl constant text :=
    '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}';
  v_reviewed_result constant text :=
    'TABLE(rank_board text, exchange_count bigint, trader_count bigint)';
BEGIN
  -- 1. Preflight: the view columns the body reads.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = pg_catalog.to_regclass('public.public_ranked_leaderboard')
      AND attribute.attname = 'rank_board'
      AND attribute.atttypid = 'pg_catalog.text'::pg_catalog.regtype
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION
      'hero_stats_by_rank_board: public.public_ranked_leaderboard has no text rank_board column; apply 20261130114329 first';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = pg_catalog.to_regclass('public.public_ranked_leaderboard')
      AND attribute.attname = 'idle_window'
      AND attribute.atttypid = 'pg_catalog.bool'::pg_catalog.regtype
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION
      'hero_stats_by_rank_board: public.public_ranked_leaderboard has no boolean idle_window column; apply 20261123021904 first';
  END IF;

  -- 2. Absent: create it. Present: it must be exactly this migration's.
  SELECT
    procedure_row.oid,
    pg_catalog.pg_get_userbyid(procedure_row.proowner) AS owner_name,
    (SELECT language_row.lanname FROM pg_catalog.pg_language AS language_row
      WHERE language_row.oid = procedure_row.prolang) AS language_name,
    procedure_row.prokind,
    procedure_row.prosecdef,
    procedure_row.proretset,
    procedure_row.provolatile,
    pg_catalog.pg_get_function_result(procedure_row.oid) AS result_type,
    procedure_row.proconfig,
    procedure_row.proacl::pg_catalog.text AS proacl,
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(procedure_row.prosrc, 'UTF8')),
      'hex'
    ) AS body_sha256
  INTO v_existing
  FROM pg_catalog.pg_proc AS procedure_row
  WHERE procedure_row.oid = pg_catalog.to_regprocedure('public.get_hero_stats_by_rank_board()');

  IF NOT FOUND THEN
    EXECUTE $ddl$
CREATE FUNCTION public.get_hero_stats_by_rank_board()
RETURNS TABLE(rank_board text, exchange_count bigint, trader_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '5s'
AS $function$
  SELECT ranked.rank_board, pg_catalog.count(DISTINCT ranked.source), pg_catalog.count(*)
  FROM public.public_ranked_leaderboard AS ranked
  WHERE ranked.season_id = '90D'
    AND NOT ranked.idle_window
  GROUP BY ranked.rank_board
  ORDER BY ranked.rank_board NULLS FIRST;
$function$;
$ddl$;
    EXECUTE 'ALTER FUNCTION public.get_hero_stats_by_rank_board() OWNER TO postgres';
    EXECUTE 'REVOKE ALL ON FUNCTION public.get_hero_stats_by_rank_board() FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.get_hero_stats_by_rank_board() TO anon, authenticated, service_role';
    EXECUTE $comment$
COMMENT ON FUNCTION public.get_hero_stats_by_rank_board() IS
  'get_hero_stats() counts per public_ranked_leaderboard.rank_board (NULL while the split is off): denominator of the per-board "beats X%" badge (#728).'
$comment$;
  ELSIF v_existing.body_sha256 IS DISTINCT FROM v_reviewed_body_sha256
     OR v_existing.proconfig IS DISTINCT FROM v_reviewed_config
     OR v_existing.owner_name IS DISTINCT FROM 'postgres'
     OR v_existing.language_name IS DISTINCT FROM 'sql'
     OR v_existing.prokind <> 'f'
     OR NOT v_existing.prosecdef
     OR NOT v_existing.proretset
     OR v_existing.provolatile <> 's'
     OR v_existing.result_type IS DISTINCT FROM v_reviewed_result
     OR v_existing.proacl IS DISTINCT FROM v_reviewed_acl THEN
    RAISE EXCEPTION
      'hero_stats_by_rank_board: public.get_hero_stats_by_rank_board() exists but is not the reviewed definition (body sha256 %, owner %, config %, acl %); refusing',
      v_existing.body_sha256, v_existing.owner_name, v_existing.proconfig, v_existing.proacl;
  END IF;

  -- 3. Postflight: exactly the reviewed definition.
  SELECT
    pg_catalog.pg_get_userbyid(procedure_row.proowner) AS owner_name,
    procedure_row.prosecdef,
    procedure_row.provolatile,
    pg_catalog.pg_get_function_result(procedure_row.oid) AS result_type,
    procedure_row.proconfig,
    procedure_row.proacl::pg_catalog.text AS proacl,
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(procedure_row.prosrc, 'UTF8')),
      'hex'
    ) AS body_sha256
  INTO STRICT v_after
  FROM pg_catalog.pg_proc AS procedure_row
  WHERE procedure_row.oid = pg_catalog.to_regprocedure('public.get_hero_stats_by_rank_board()');

  IF v_after.body_sha256 IS DISTINCT FROM v_reviewed_body_sha256
     OR v_after.proconfig IS DISTINCT FROM v_reviewed_config
     OR v_after.owner_name IS DISTINCT FROM 'postgres'
     OR NOT v_after.prosecdef
     OR v_after.provolatile <> 's'
     OR v_after.result_type IS DISTINCT FROM v_reviewed_result
     OR v_after.proacl IS DISTINCT FROM v_reviewed_acl THEN
    RAISE EXCEPTION
      'hero_stats_by_rank_board: installed definition is not the reviewed one (body sha256 %, config %, acl %)',
      v_after.body_sha256, v_after.proconfig, v_after.proacl;
  END IF;
END
$migration$;

COMMIT;
