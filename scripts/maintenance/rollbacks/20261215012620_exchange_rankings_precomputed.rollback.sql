-- Rollback for 20261215012620_exchange_rankings_precomputed.sql
-- Restores public.arena_exchange_rankings(integer) as the live computation
-- (the unchanged body, renamed back) and removes the precomputed view, its
-- refresh function and cron job. A no-op when already rolled back.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';

DO $rollback$
DECLARE
  v_old constant text := '90888d37fe02ce7a2d579dc30d53834d47d9ea7dc7f069641094caf93eb83ea5';
  v_compute text;
  v_live text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
  INTO v_compute
  FROM pg_catalog.pg_proc
  WHERE oid = pg_catalog.to_regprocedure('public.arena_exchange_rankings_compute(integer)');

  IF v_compute IS NULL THEN
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
    INTO v_live
    FROM pg_catalog.pg_proc
    WHERE oid = pg_catalog.to_regprocedure('public.arena_exchange_rankings(integer)');
    IF v_live = v_old AND pg_catalog.to_regclass('public.exchange_rankings_precomputed') IS NULL THEN
      RAISE NOTICE 'exchange-rankings-precomputed rollback: already rolled back';
      RETURN;
    END IF;
    RAISE EXCEPTION 'exchange-rankings-precomputed rollback: unexpected state (live body %)', v_live;
  END IF;
  IF v_compute IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed rollback: unexpected arena_exchange_rankings_compute body %', v_compute;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-exchange-rankings-precomputed') THEN
    PERFORM cron.unschedule('refresh-exchange-rankings-precomputed');
  END IF;
  DROP FUNCTION IF EXISTS public.refresh_exchange_rankings_precomputed();
  DROP FUNCTION IF EXISTS public.arena_exchange_rankings(integer);
  DROP MATERIALIZED VIEW IF EXISTS public.exchange_rankings_precomputed;

  ALTER FUNCTION public.arena_exchange_rankings_compute(integer)
    RENAME TO arena_exchange_rankings;
  REVOKE ALL ON FUNCTION public.arena_exchange_rankings(integer) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.arena_exchange_rankings(integer)
    TO anon, authenticated, service_role;

  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
  INTO v_live
  FROM pg_catalog.pg_proc
  WHERE oid = 'public.arena_exchange_rankings(integer)'::pg_catalog.regprocedure;
  IF v_live IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed rollback: body not restored';
  END IF;
END
$rollback$;

COMMIT;
