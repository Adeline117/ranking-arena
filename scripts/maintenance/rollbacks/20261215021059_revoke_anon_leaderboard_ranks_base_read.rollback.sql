-- Rollback of 20261215021059_revoke_anon_leaderboard_ranks_base_read.sql.
-- Gives anon and authenticated back SELECT on public.leaderboard_ranks and
-- EXECUTE on public.get_distinct_sources(text) and
-- public.get_leaderboard_latest_by_source() (each only if it exists), which
-- is the browser read access the migration removed (#1258). MAINTAIN and the
-- partition grants are not restored: no reader needs them and 20261111140053
-- already keeps the partitions owner-only. RLS and the
-- "Public read leaderboard_ranks" policy were never touched. GRANT is
-- idempotent, so a second run is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $guard$
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL THEN
    RAISE EXCEPTION '#1258 rollback: public.leaderboard_ranks does not exist';
  END IF;
END
$guard$;

GRANT SELECT ON TABLE public.leaderboard_ranks TO anon, authenticated;

DO $function_acl$
BEGIN
  IF pg_catalog.to_regprocedure('public.get_distinct_sources(text)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.get_distinct_sources(text) TO anon, authenticated;
  END IF;
  IF pg_catalog.to_regprocedure('public.get_leaderboard_latest_by_source()') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.get_leaderboard_latest_by_source() TO anon, authenticated;
  END IF;
END
$function_acl$;

DO $postcheck$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF NOT pg_catalog.has_table_privilege(v_role, 'public.leaderboard_ranks', 'SELECT') THEN
      RAISE EXCEPTION '#1258 rollback postcheck: % cannot SELECT public.leaderboard_ranks', v_role;
    END IF;
  END LOOP;
END
$postcheck$;

COMMIT;
