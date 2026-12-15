-- #1258: the browser roles read the leaderboard only through the published
-- view public.public_ranked_leaderboard, never through its base table.
--
-- Production (read-only check, 2026-12-15): anon and authenticated hold SELECT
-- on public.leaderboard_ranks and its RLS policy "Public read leaderboard_ranks"
-- is USING (true), so a browser caller could bypass the view and read the same
-- row set plus score_factors (data-quality flags) and rank_publication_id.
--
-- This migration:
--   * revokes SELECT and MAINTAIN on public.leaderboard_ranks (and SELECT on
--     each partition, which 20261111140053 already keeps owner-only) from
--     PUBLIC, anon and authenticated;
--   * revokes EXECUTE on the two SECURITY INVOKER readers that relied on that
--     grant, public.get_distinct_sources(text) and
--     public.get_leaderboard_latest_by_source(), from PUBLIC, anon and
--     authenticated (no caller in the repository, zero calls in production;
--     service_role keeps whatever it holds). A function that does not exist
--     is skipped, so the file replays on a database that never had it.
--
-- It deliberately leaves RLS and the "Public read leaderboard_ranks" policy as
-- they are: without the table grant the policy admits no browser role, while
-- any non-bypass reader that still holds SELECT (for example a read-only admin
-- role) would lose every row if the policy went away.
--
-- The view keeps working for anon: it is security_invoker = false and owned by
-- postgres, so it reads the base table with its owner's rights. The preflight
-- refuses unless that is still true and unless no other security_invoker view
-- on the base table is readable by a browser role.
--
-- Idempotent: a second run revokes nothing new and passes the same checks.
-- Rollback: scripts/maintenance/rollbacks/20261215021059_revoke_anon_leaderboard_ranks_base_read.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';

DO $preflight$
DECLARE
  v_view_options text[];
  v_view_owner name;
  v_invoker_view text;
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL THEN
    RAISE EXCEPTION '#1258 preflight: public.leaderboard_ranks does not exist';
  END IF;
  IF pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL THEN
    RAISE EXCEPTION '#1258 preflight: public.public_ranked_leaderboard does not exist';
  END IF;

  SELECT relation.reloptions, owner_role.rolname
  INTO v_view_options, v_view_owner
  FROM pg_catalog.pg_class AS relation
  JOIN pg_catalog.pg_roles AS owner_role ON owner_role.oid = relation.relowner
  WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.unnest(COALESCE(v_view_options, ARRAY[]::text[])) AS option_row(option_text)
    WHERE pg_catalog.lower(option_row.option_text) LIKE 'security_invoker=%'
      AND pg_catalog.lower(option_row.option_text) NOT IN (
        'security_invoker=false', 'security_invoker=off',
        'security_invoker=0', 'security_invoker=no'
      )
  ) THEN
    RAISE EXCEPTION '#1258 preflight: public.public_ranked_leaderboard is security_invoker (options %); revoking the base-table grant would empty it',
      v_view_options;
  END IF;

  IF NOT pg_catalog.has_table_privilege(v_view_owner, 'public.leaderboard_ranks', 'SELECT') THEN
    RAISE EXCEPTION '#1258 preflight: view owner % cannot read public.leaderboard_ranks', v_view_owner;
  END IF;

  -- Any other view over the base table that reads with the caller's rights
  -- and is open to a browser role would break; refuse instead.
  SELECT pg_catalog.string_agg(DISTINCT dependent_view.oid::pg_catalog.regclass::text, ', ')
  INTO v_invoker_view
  FROM pg_catalog.pg_depend AS dependency
  JOIN pg_catalog.pg_rewrite AS rewrite_rule ON rewrite_rule.oid = dependency.objid
  JOIN pg_catalog.pg_class AS dependent_view ON dependent_view.oid = rewrite_rule.ev_class
  WHERE dependency.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
    AND dependency.refobjid = 'public.leaderboard_ranks'::pg_catalog.regclass
    AND dependent_view.oid <> 'public.leaderboard_ranks'::pg_catalog.regclass
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(COALESCE(dependent_view.reloptions, ARRAY[]::text[])) AS option_row(option_text)
      WHERE pg_catalog.lower(option_row.option_text) IN (
        'security_invoker=true', 'security_invoker=on',
        'security_invoker=1', 'security_invoker=yes'
      )
    )
    AND (
      pg_catalog.has_table_privilege('anon', dependent_view.oid, 'SELECT')
      OR pg_catalog.has_table_privilege('authenticated', dependent_view.oid, 'SELECT')
    );
  IF v_invoker_view IS NOT NULL THEN
    RAISE EXCEPTION '#1258 preflight: security_invoker view(s) % read public.leaderboard_ranks for browser roles',
      v_invoker_view;
  END IF;
END
$preflight$;

REVOKE SELECT, MAINTAIN ON TABLE public.leaderboard_ranks FROM PUBLIC, anon, authenticated;

DO $partition_acl$
DECLARE
  v_partition regclass;
BEGIN
  FOR v_partition IN
    SELECT inheritance.inhrelid::pg_catalog.regclass
    FROM pg_catalog.pg_inherits AS inheritance
    WHERE inheritance.inhparent = 'public.leaderboard_ranks'::pg_catalog.regclass
    ORDER BY inheritance.inhrelid
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE SELECT, MAINTAIN ON TABLE %s FROM PUBLIC, anon, authenticated',
      v_partition
    );
  END LOOP;
END
$partition_acl$;

DO $function_acl$
BEGIN
  IF pg_catalog.to_regprocedure('public.get_distinct_sources(text)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.get_distinct_sources(text) FROM PUBLIC, anon, authenticated;
  ELSE
    RAISE NOTICE '#1258: public.get_distinct_sources(text) does not exist; skipped';
  END IF;
  IF pg_catalog.to_regprocedure('public.get_leaderboard_latest_by_source()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.get_leaderboard_latest_by_source() FROM PUBLIC, anon, authenticated;
  ELSE
    RAISE NOTICE '#1258: public.get_leaderboard_latest_by_source() does not exist; skipped';
  END IF;
END
$function_acl$;

DO $postcheck$
DECLARE
  v_role text;
  v_relation regclass;
  v_function text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF pg_catalog.has_table_privilege(v_role, 'public.leaderboard_ranks', 'SELECT') THEN
      RAISE EXCEPTION '#1258 postcheck: % can still SELECT public.leaderboard_ranks', v_role;
    END IF;
    IF pg_catalog.has_table_privilege(v_role, 'public.leaderboard_ranks', 'MAINTAIN') THEN
      RAISE EXCEPTION '#1258 postcheck: % still holds MAINTAIN on public.leaderboard_ranks', v_role;
    END IF;
    FOR v_relation IN
      SELECT inheritance.inhrelid::pg_catalog.regclass
      FROM pg_catalog.pg_inherits AS inheritance
      WHERE inheritance.inhparent = 'public.leaderboard_ranks'::pg_catalog.regclass
    LOOP
      IF pg_catalog.has_table_privilege(v_role, v_relation, 'SELECT') THEN
        RAISE EXCEPTION '#1258 postcheck: % can still SELECT partition %', v_role, v_relation;
      END IF;
    END LOOP;
    IF NOT pg_catalog.has_table_privilege(v_role, 'public.public_ranked_leaderboard', 'SELECT') THEN
      RAISE EXCEPTION '#1258 postcheck: % lost SELECT on public.public_ranked_leaderboard', v_role;
    END IF;
    FOREACH v_function IN ARRAY ARRAY[
      'public.get_distinct_sources(text)',
      'public.get_leaderboard_latest_by_source()'
    ] LOOP
      IF pg_catalog.to_regprocedure(v_function) IS NOT NULL THEN
        IF pg_catalog.has_function_privilege(v_role, v_function, 'EXECUTE') THEN
          RAISE EXCEPTION '#1258 postcheck: % can still EXECUTE %', v_role, v_function;
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  -- PUBLIC holds no table privilege on the base table.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation,
      pg_catalog.aclexplode(relation.relacl) AS acl_entry
    WHERE relation.oid = 'public.leaderboard_ranks'::pg_catalog.regclass
      AND acl_entry.grantee = 0
      AND acl_entry.privilege_type IN ('SELECT', 'MAINTAIN')
  ) THEN
    RAISE EXCEPTION '#1258 postcheck: PUBLIC still reads public.leaderboard_ranks';
  END IF;
END
$postcheck$;

COMMIT;
