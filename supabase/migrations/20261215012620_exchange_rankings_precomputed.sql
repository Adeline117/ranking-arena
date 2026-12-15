-- Migration: 20261215012620_exchange_rankings_precomputed.sql
--
-- WHY (#955 R-04 follow-up): public.arena_exchange_rankings(30) takes about
-- 34 s in production (20 s under EXPLAIN ANALYZE). 18 s of it is the per-entry
-- copier_pnl scalar subquery: 85,164 primary-key lookups into
-- arena.trader_stats (516 MB, 0.21 ms each, 340k buffers). /rankings/exchanges
-- caches the result for 30 minutes, so every cache miss makes a visitor wait
-- for it and puts the same random-read load on the 2 GB instance.
--
-- FIX: compute the three timeframes ahead of time.
--   * The current function is renamed, unchanged, to
--     public.arena_exchange_rankings_compute(integer); EXECUTE is revoked from
--     the API roles (only the owner and the refresh path call it).
--   * public.exchange_rankings_precomputed: one row per timeframe (7, 30, 90)
--     holding the computed jsonb and when it was computed.
--   * public.arena_exchange_rankings(integer) keeps its signature, result
--     shape, SECURITY DEFINER and grants. It returns the precomputed row, and
--     falls back to computing live when no row exists (any other timeframe
--     returns the same empty rows as before).
--   * public.refresh_exchange_rankings_precomputed(): CONCURRENTLY, 5s lock
--     wait; pg_cron at :45 of odd hours (01:45, 03:45, … 23:45 UTC), after
--     each even-hour publication (:00–:12) and clear of the :15–:18 refresh;
--     the job command sets a 5 min statement timeout.
-- The per-source statistics are unchanged; they can be up to two hours older
-- than before (the page already shows each row's asOf).
-- Preflight pins the current production body (after 20261214205040).
-- Rollback: scripts/maintenance/rollbacks/20261215012620_exchange_rankings_precomputed.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';

DO $preflight$
DECLARE
  v_body text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
  INTO v_body
  FROM pg_catalog.pg_proc
  WHERE oid = 'public.arena_exchange_rankings(integer)'::pg_catalog.regprocedure;

  IF v_body IS DISTINCT FROM '90888d37fe02ce7a2d579dc30d53834d47d9ea7dc7f069641094caf93eb83ea5' THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed preflight: unexpected arena_exchange_rankings body %', v_body;
  END IF;
  IF pg_catalog.to_regprocedure('public.arena_exchange_rankings_compute(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed preflight: arena_exchange_rankings_compute already exists';
  END IF;
  IF pg_catalog.to_regclass('public.exchange_rankings_precomputed') IS NOT NULL THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed preflight: public.exchange_rankings_precomputed already exists';
  END IF;
END
$preflight$;

ALTER FUNCTION public.arena_exchange_rankings(integer)
  RENAME TO arena_exchange_rankings_compute;
REVOKE ALL ON FUNCTION public.arena_exchange_rankings_compute(integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE MATERIALIZED VIEW public.exchange_rankings_precomputed AS
SELECT
  timeframe_row.timeframe,
  public.arena_exchange_rankings_compute(timeframe_row.timeframe) AS payload,
  pg_catalog.statement_timestamp() AS computed_at
FROM pg_catalog.unnest(ARRAY[7, 30, 90]::integer[]) AS timeframe_row(timeframe)
WITH DATA;

ALTER MATERIALIZED VIEW public.exchange_rankings_precomputed OWNER TO postgres;
CREATE UNIQUE INDEX exchange_rankings_precomputed_timeframe_key
  ON public.exchange_rankings_precomputed (timeframe);
REVOKE ALL ON TABLE public.exchange_rankings_precomputed
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON MATERIALIZED VIEW public.exchange_rankings_precomputed IS
  'arena_exchange_rankings_compute() for 7/30/90 (#955 R-04). Refreshed by refresh_exchange_rankings_precomputed() at :45 of odd hours.';

CREATE FUNCTION public.arena_exchange_rankings(p_timeframe integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- exchange-rankings-precomputed@1
  SELECT COALESCE(
    (
      SELECT precomputed.payload
      FROM public.exchange_rankings_precomputed AS precomputed
      WHERE precomputed.timeframe = p_timeframe
    ),
    public.arena_exchange_rankings_compute(p_timeframe)
  );
$function$;

ALTER FUNCTION public.arena_exchange_rankings(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_exchange_rankings(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.arena_exchange_rankings(integer)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.refresh_exchange_rankings_precomputed()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY public.exchange_rankings_precomputed;
END;
$function$;

ALTER FUNCTION public.refresh_exchange_rankings_precomputed() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refresh_exchange_rankings_precomputed()
  FROM PUBLIC, anon, authenticated, service_role;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-exchange-rankings-precomputed') THEN
    RAISE EXCEPTION 'exchange-rankings-precomputed: cron job already exists';
  END IF;
END
$cron$;

-- statement_timeout is taken when the top-level statement starts, so it is
-- set in the job command (as refresh-mv-popular-tokens does), not on the
-- function. One refresh computes all three timeframes (~50 s in production).
SELECT cron.schedule(
  'refresh-exchange-rankings-precomputed',
  '45 1-23/2 * * *',
  $$SET statement_timeout = '5min'; SELECT public.refresh_exchange_rankings_precomputed();$$
);

COMMIT;
