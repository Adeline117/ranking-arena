-- Migration: 20261215125251_source_capabilities_public_source.sql
-- Description: public.arena_source_capabilities() adds publicSource to every
--   source: the name public ranking rows carry (#1291).
--
-- Why: the capabilities are keyed by registry slug (btcc_futures,
--   mexc_futures, ...) while a public ranking row only carries the public
--   name (btcc, mexc, ...), so the website cannot tell which rows belong to a
--   derived period (#1199, #1264). publicSource is
--   COALESCE(NULLIF(btrim(meta->>'legacy_platform'), ''), slug), the same
--   expression the publication uses; a source whose legacy_platform is the
--   historical sentinel string 'null' (excluded from publication) gets null.
--
-- What: one key appended to each source's object; every other key, the keys
--   of the outer object, the signature, owner, settings and grants are those
--   of 20260804051000. No table, view, index or trigger changes.
--
-- Guards: the current body must be the 20260804051000 one (prosrc sha256
--   8f2bff16...) or this one (replay); the postflight checks the installed body,
--   SECURITY DEFINER, STABLE, search_path, owner and the anon grant.
--
-- Rollback: scripts/maintenance/rollbacks/20261215125251_source_capabilities_public_source.rollback.sql
--
-- Generated only; not applied to any environment.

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
        'servingMode', source_row.serving_mode,
        -- source-capabilities-public-source@1 (#1291): the name public ranking
        -- rows carry, the same expression the publication uses.
        -- A legacy_platform of the string 'null' is the historical sentinel the
        -- publication excludes; such a source has no public name.
        'publicSource', CASE
          WHEN pg_catalog.btrim(COALESCE(source_row.meta->>'legacy_platform', '')) = 'null'
            THEN NULL
          ELSE COALESCE(
            NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
            source_row.slug
          )
        END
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
  'Returns materialized source capabilities only after a live active-serving lifecycle check; each source carries publicSource, the name public ranking rows use.';

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT function_row.* INTO STRICT v_row
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure('public.arena_source_capabilities()');
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex') <> '6186177769d19cc636971b5c9fd5efeff838503ae9d2b044404152deb225d694'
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
