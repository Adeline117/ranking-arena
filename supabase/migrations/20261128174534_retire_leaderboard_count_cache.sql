-- Migration: 20261128174534_retire_leaderboard_count_cache.sql
-- Description: retire public.leaderboard_count_cache and the four functions
--   that exist only to fill or read it (issue #554).
--
-- Why: the cache held per-season / per-source row counts of
--   public.leaderboard_ranks. It was refreshed by the compute-leaderboard
--   route, which is a V1 tombstone; the sealed publication path that now
--   fills leaderboard_ranks never calls a refresh function, so the cache
--   stops moving and under-reports. Every reader has been moved off it:
--   get_hero_stats (20261114103025), arena_visible_sources (20261121201553)
--   and the three operator routes (PR #596, release 3abb3d06b). Nothing in
--   the application, the worker or any later migration body reads the table
--   or calls the functions.
--
-- Drops, and nothing else:
--   public.leaderboard_count_cache                               (table)
--   public.refresh_public_rank_count_cache_for_seasons(text[])   (writer)
--   public.refresh_leaderboard_count_cache_for_seasons(text[])   (wrapper)
--   public.refresh_leaderboard_count_cache()                     (wrapper)
--   public.get_expected_platform_counts(text)                    (reader)
--   The table's policies, its primary key and its
--   leaderboard_count_cache_block_unverified_bingx constraint go with it.
--
-- Not dropped: arena.leaderboard_count_cache_quarantine (the GMX cutover
--   archive, a different table), public.leaderboard_ranks and its indexes,
--   public.rerank_leaderboard(text) and
--   public.rerank_public_eligible_leaderboard(text).
--
-- No data is archived: every row is a count derivable from
--   public.leaderboard_ranks.
--
-- Safety: fails closed on the live catalog, not on what this repository
--   believes. Before dropping it refuses if any other function, view,
--   materialized view, row policy or pg_cron job still names the table or
--   one of the functions, if a same-named overload exists, or if a trigger
--   uses them. The drops are RESTRICT, so a dependency PostgreSQL tracks
--   (view, foreign key, default, trigger) also aborts the transaction. The
--   same scan runs again after the drops. A replay (everything already gone)
--   is a no-op.
--
-- Locking: ACCESS EXCLUSIVE on the cache table only, for a catalog change
--   that takes milliseconds. lock_timeout is 3 s; a timeout changes nothing
--   and the migration can be re-run.
--
-- Rollback: scripts/maintenance/rollbacks/20261128174534_retire_leaderboard_count_cache.rollback.sql
--
-- POSTDEPLOY. Apply only after the application release that no longer reads
--   the table (3abb3d06b or later) is serving all traffic: an older instance
--   reading leaderboard_count_cache would get 42P01.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  -- Matches the table and every retired function name, but not the
  -- arena.leaderboard_count_cache_quarantine archive.
  v_pattern constant text :=
    'leaderboard_count_cache(?!_quarantine)|refresh_public_rank_count_cache|get_expected_platform_counts';
  v_table regclass := pg_catalog.to_regclass('public.leaderboard_count_cache');
  v_retired oid[] := pg_catalog.array_remove(ARRAY[
    pg_catalog.to_regprocedure('public.refresh_public_rank_count_cache_for_seasons(text[])')::oid,
    pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache_for_seasons(text[])')::oid,
    pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache()')::oid,
    pg_catalog.to_regprocedure('public.get_expected_platform_counts(text)')::oid
  ], NULL);
  v_found text;
BEGIN
  IF v_table IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
     WHERE c.oid = v_table AND c.relkind = 'r'
  ) THEN
    RAISE EXCEPTION 'public.leaderboard_count_cache is not an ordinary table; refusing';
  END IF;

  SELECT pg_catalog.string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_found
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN (
       'refresh_public_rank_count_cache_for_seasons',
       'refresh_leaderboard_count_cache_for_seasons',
       'refresh_leaderboard_count_cache',
       'get_expected_platform_counts'
     )
     AND p.oid <> ALL (v_retired);
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected overload of a retired function: %; refusing', v_found;
  END IF;

  SELECT pg_catalog.string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_found
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname !~ '^pg_'
     AND p.oid <> ALL (v_retired)
     AND (
       p.prosrc ~* v_pattern
       OR COALESCE(pg_catalog.pg_get_function_sqlbody(p.oid), '') ~* v_pattern
     );
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'function still references the count cache: %; refusing', v_found;
  END IF;

  SELECT pg_catalog.string_agg(c.oid::regclass::text, ', ' ORDER BY c.oid::regclass::text)
    INTO v_found
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('v', 'm')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname !~ '^pg_'
     AND pg_catalog.pg_get_viewdef(c.oid) ~* v_pattern;
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'view still references the count cache: %; refusing', v_found;
  END IF;

  SELECT pg_catalog.string_agg(
           pol.polrelid::regclass::text || '.' || pol.polname, ', '
           ORDER BY pol.polrelid::regclass::text, pol.polname
         )
    INTO v_found
    FROM pg_catalog.pg_policy AS pol
   WHERE pol.polrelid IS DISTINCT FROM v_table
     AND (
       COALESCE(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), '') ~* v_pattern
       OR COALESCE(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), '') ~* v_pattern
     );
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'row policy still references the count cache: %; refusing', v_found;
  END IF;

  SELECT pg_catalog.string_agg(
           t.tgrelid::regclass::text || '.' || t.tgname, ', '
           ORDER BY t.tgrelid::regclass::text, t.tgname
         )
    INTO v_found
    FROM pg_catalog.pg_trigger AS t
   WHERE t.tgfoid = ANY (v_retired)
      OR (t.tgrelid = v_table AND NOT t.tgisinternal);
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'trigger uses the count cache or a retired function: %; refusing', v_found;
  END IF;

  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE
      'SELECT pg_catalog.string_agg(j.jobname, '', '' ORDER BY j.jobname)
         FROM cron.job AS j
        WHERE j.command ~* $1'
      INTO v_found
      USING v_pattern;
    IF v_found IS NOT NULL THEN
      RAISE EXCEPTION 'pg_cron job still references the count cache: %; refusing', v_found;
    END IF;
  END IF;
END
$preflight$;

DROP FUNCTION IF EXISTS public.get_expected_platform_counts(text) RESTRICT;
DROP FUNCTION IF EXISTS public.refresh_leaderboard_count_cache() RESTRICT;
DROP FUNCTION IF EXISTS public.refresh_leaderboard_count_cache_for_seasons(text[]) RESTRICT;
DROP FUNCTION IF EXISTS public.refresh_public_rank_count_cache_for_seasons(text[]) RESTRICT;
DROP TABLE IF EXISTS public.leaderboard_count_cache RESTRICT;

DO $postflight$
DECLARE
  v_pattern constant text :=
    'leaderboard_count_cache(?!_quarantine)|refresh_public_rank_count_cache|get_expected_platform_counts';
  v_found text;
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_count_cache') IS NOT NULL THEN
    RAISE EXCEPTION 'public.leaderboard_count_cache still exists';
  END IF;

  SELECT pg_catalog.string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_found
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname !~ '^pg_'
     AND (
       p.proname IN (
         'refresh_public_rank_count_cache_for_seasons',
         'refresh_leaderboard_count_cache_for_seasons',
         'refresh_leaderboard_count_cache',
         'get_expected_platform_counts'
       )
       OR p.prosrc ~* v_pattern
       OR COALESCE(pg_catalog.pg_get_function_sqlbody(p.oid), '') ~* v_pattern
     );
  IF v_found IS NOT NULL THEN
    RAISE EXCEPTION 'count-cache function survived or is still referenced: %', v_found;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
