-- Rollback for 20261215125251_source_capabilities_public_source.sql (#1291).
-- Restores the 20260804051000 body (no publicSource). Accepts either body;
-- a second run is a no-op.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure('public.arena_source_capabilities()');
  IF v_sha256 IS NULL OR v_sha256 NOT IN (
    '8f2bff169655da533a5ee94135617bcfcaff2432c66c15b6647a1ff1274b786e', -- 20260804051000
    '6186177769d19cc636971b5c9fd5efeff838503ae9d2b044404152deb225d694'  -- 20261215125251 (replay)
  ) THEN
    RAISE EXCEPTION 'public.arena_source_capabilities() is not a reviewed body: %', v_sha256;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_source_capabilities()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT COALESCE(
    pg_catalog.jsonb_object_agg(
      capability.slug,
      capability.cap || pg_catalog.jsonb_build_object(
        'servingMode', source_row.serving_mode
      )
    ),
    '{}'::pg_catalog.jsonb
  )
  FROM arena.mv_source_capabilities AS capability
  JOIN arena.sources AS source_row
    ON source_row.slug = capability.slug
  WHERE source_row.status = 'active'
    AND source_row.serving_mode = 'serving';
$function$;

ALTER FUNCTION public.arena_source_capabilities()
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.arena_source_capabilities()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_source_capabilities()
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.arena_source_capabilities() IS
  'Returns materialized source capabilities only after a live active-serving lifecycle check.';

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT function_row.* INTO STRICT v_row
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure('public.arena_source_capabilities()');
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex') <> '8f2bff169655da533a5ee94135617bcfcaff2432c66c15b6647a1ff1274b786e'
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR NOT pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE')
     OR EXISTS (
          SELECT 1 FROM pg_catalog.aclexplode(v_row.proacl) AS grant_row
          WHERE grant_row.grantee = 0 AND grant_row.privilege_type = 'EXECUTE'
        ) THEN
    RAISE EXCEPTION 'public.arena_source_capabilities() was not installed as reviewed';
  END IF;
END
$postflight$;

COMMIT;
