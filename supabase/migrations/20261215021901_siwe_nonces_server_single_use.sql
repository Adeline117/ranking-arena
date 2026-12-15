-- Migration: 20261215021901_siwe_nonces_server_single_use.sql
-- Created: 2026-12-15T10:19:01Z
-- Description: server-side single-use SIWE nonces (#1255 High 2)
--
-- The SIWE nonce used to live only in the browser's siwe-nonce cookie; the
-- server kept no record. Anyone holding an old signed message could send it
-- again with a cookie set to that message's nonce and obtain a fresh session
-- token, as often as they liked. Nonces are now issued into
-- public.siwe_nonces (five-minute lifetime) and consumed exactly once by
-- DELETE ... RETURNING before any account action; the cookie only binds the
-- nonce to the browser.
--
-- Access: RLS on with no policies and no table or function privilege for
-- anon/authenticated/PUBLIC; only service_role (the API routes' admin client)
-- may call the two functions. Expired rows are swept, bounded, by both
-- functions, so the table never grows past a few minutes of traffic.
--
-- Idempotent: re-running keeps the table and its rows and re-creates the
-- same functions and grants.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION 'roles anon, authenticated and service_role are required';
  END IF;
  IF pg_catalog.to_regclass('public.siwe_nonces') IS NOT NULL AND (
    SELECT pg_catalog.string_agg(attribute.attname || ':' || pg_catalog.format_type(attribute.atttypid, attribute.atttypmod), ',' ORDER BY attribute.attnum)
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = pg_catalog.to_regclass('public.siwe_nonces')
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) IS DISTINCT FROM 'nonce:text,created_at:timestamp with time zone,expires_at:timestamp with time zone' THEN
    RAISE EXCEPTION 'public.siwe_nonces exists with an unexpected shape';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS public.siwe_nonces (
  nonce text PRIMARY KEY CHECK (nonce ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '5 minutes'),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')
);

COMMENT ON TABLE public.siwe_nonces IS
  'Single-use SIWE nonces (#1255). Issued by issue_siwe_nonce, consumed once by consume_siwe_nonce; service_role only.';

CREATE INDEX IF NOT EXISTS siwe_nonces_expires_at_idx ON public.siwe_nonces (expires_at);

ALTER TABLE public.siwe_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.siwe_nonces FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.siwe_nonces TO service_role;

-- Issue: record a freshly generated nonce and sweep a bounded batch of
-- expired ones.
CREATE OR REPLACE FUNCTION public.issue_siwe_nonce(p_nonce text)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH swept AS (
    DELETE FROM public.siwe_nonces
    WHERE ctid IN (
      SELECT expired.ctid
      FROM public.siwe_nonces AS expired
      WHERE expired.expires_at <= pg_catalog.now()
      LIMIT 500
    )
  )
  INSERT INTO public.siwe_nonces (nonce) VALUES (p_nonce);
$$;

-- Consume: delete the nonce and report whether it existed and was still
-- unexpired. Concurrent consumers of the same nonce serialize on the row;
-- only one sees it in RETURNING. An expired row is deleted too, but refused.
CREATE OR REPLACE FUNCTION public.consume_siwe_nonce(p_nonce text)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH consumed AS (
    DELETE FROM public.siwe_nonces
    WHERE nonce = p_nonce
    RETURNING expires_at
  ),
  swept AS (
    DELETE FROM public.siwe_nonces
    WHERE ctid IN (
      SELECT expired.ctid
      FROM public.siwe_nonces AS expired
      WHERE expired.expires_at <= pg_catalog.now()
        AND expired.nonce IS DISTINCT FROM p_nonce
      LIMIT 500
    )
  )
  SELECT COALESCE((SELECT consumed.expires_at > pg_catalog.now() FROM consumed), false);
$$;

REVOKE ALL ON FUNCTION public.issue_siwe_nonce(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_siwe_nonce(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_siwe_nonce(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_siwe_nonce(text) TO service_role;

DO $postcheck$
DECLARE
  api_role text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.siwe_nonces'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'postcheck: RLS is not enabled on public.siwe_nonces';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'siwe_nonces') THEN
    RAISE EXCEPTION 'postcheck: public.siwe_nonces must have no policies';
  END IF;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF pg_catalog.has_table_privilege(api_role, 'public.siwe_nonces', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR pg_catalog.has_function_privilege(api_role, 'public.issue_siwe_nonce(text)', 'EXECUTE')
      OR pg_catalog.has_function_privilege(api_role, 'public.consume_siwe_nonce(text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'postcheck: % has access to SIWE nonces', api_role;
    END IF;
  END LOOP;
  IF NOT pg_catalog.has_function_privilege('service_role', 'public.consume_siwe_nonce(text)', 'EXECUTE')
    OR NOT pg_catalog.has_function_privilege('service_role', 'public.issue_siwe_nonce(text)', 'EXECUTE')
    OR NOT pg_catalog.has_table_privilege('service_role', 'public.siwe_nonces', 'INSERT,DELETE') THEN
    RAISE EXCEPTION 'postcheck: service_role cannot issue and consume SIWE nonces';
  END IF;
END
$postcheck$;

COMMIT;
