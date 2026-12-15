-- Rollback of 20261214214314_search_reads_published_identities.sql.
-- Restores, verbatim, the two search RPC bodies it replaced (they read
-- public.trader_sources and call similarity() unqualified, which fails in
-- production: #1160), unschedules refresh-search-published-identities and
-- removes the refresh function and public.search_published_identities.
-- Refuses when either RPC body is neither this migration's nor the restored
-- one; a second run, after the rollback, is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';

DO $guard$
DECLARE
  v_fuzzy text;
  v_dym text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
  INTO v_fuzzy
  FROM pg_catalog.pg_proc
  WHERE oid = 'public.search_traders_fuzzy(text, integer, text)'::pg_catalog.regprocedure;

  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
  INTO v_dym
  FROM pg_catalog.pg_proc
  WHERE oid = 'public.search_did_you_mean(text, integer)'::pg_catalog.regprocedure;

  IF v_fuzzy NOT IN (
    'fd90c1d326c81a2adee432920dd5a8ca319b645935a4aff321bc2e99793d7d11',
    '9c898d7eb9d2c039f98ff00e08256577bb58cdb35c8d2c2ec0eb3bedd3d63a5c'
  ) THEN
    RAISE EXCEPTION 'search rollback: unexpected search_traders_fuzzy body %', v_fuzzy;
  END IF;
  IF v_dym NOT IN (
    '52793ebfd1dbe18088011a491de2c17160d2de831bf342f11a49b201e2d3a89c',
    'b863e7c0cd79a422a493dcec0e97fed12175cb6dfe0c2257e04361feb6c00f13'
  ) THEN
    RAISE EXCEPTION 'search rollback: unexpected search_did_you_mean body %', v_dym;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-search-published-identities') THEN
    PERFORM cron.unschedule('refresh-search-published-identities');
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.search_traders_fuzzy(search_query text, result_limit integer DEFAULT 20, platform_filter text DEFAULT NULL::text)
 RETURNS TABLE(source_trader_id text, handle text, source text, avatar_url text, relevance_score double precision, arena_score numeric, roi numeric, pnl numeric, rank integer, trader_type text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  q text := lower(trim(search_query));
BEGIN
  RETURN QUERY
  SELECT
    ts.source_trader_id,
    ts.handle,
    ts.source,
    ts.avatar_url,
    (
      CASE WHEN lower(ts.handle) = q THEN 10000.0
           WHEN lower(ts.source_trader_id) = q THEN 9000.0
           ELSE 0.0
      END
      +
      CASE WHEN lower(ts.handle) LIKE q || '%' THEN 1000.0
           WHEN lower(ts.source_trader_id) LIKE q || '%' THEN 800.0
           ELSE 0.0
      END
      +
      CASE WHEN lower(ts.handle) LIKE '%' || q || '%' THEN 100.0
           WHEN lower(ts.source_trader_id) LIKE '%' || q || '%' THEN 80.0
           ELSE 0.0
      END
      +
      GREATEST(
        similarity(COALESCE(ts.handle, ''), search_query),
        similarity(ts.source_trader_id, search_query)
      ) * 50.0
      + COALESCE(lr.arena_score, 0)::float8 * 2.0
      + LEAST(COALESCE(lr.followers, 0), 500)::float8 * 0.1
    ) AS relevance_score,
    lr.arena_score,
    lr.roi,
    lr.pnl,
    lr.rank::int,
    lr.trader_type
  FROM trader_sources ts
  LEFT JOIN leaderboard_ranks lr
    ON lr.source = ts.source
    AND lr.source_trader_id = ts.source_trader_id
    AND lr.season_id = '90D'
  WHERE
    (platform_filter IS NULL OR ts.source = platform_filter)
    AND (
      ts.handle ILIKE '%' || q || '%'
      OR ts.source_trader_id ILIKE '%' || q || '%'
      OR similarity(COALESCE(ts.handle, ''), search_query) > 0.15
      OR similarity(ts.source_trader_id, search_query) > 0.15
    )
  ORDER BY relevance_score DESC
  LIMIT result_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_did_you_mean(search_query text, suggestion_limit integer DEFAULT 5)
 RETURNS TABLE(suggested_query text, similarity_score double precision)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    sub.handle AS suggested_query,
    sub.combined_score::float AS similarity_score
  FROM (
    SELECT DISTINCT ON (lower(ts.handle))
      ts.handle,
      (
        GREATEST(
          similarity(COALESCE(ts.handle, ''), search_query),
          similarity(ts.source_trader_id, search_query)
        )
        -- Boost popular traders so "did you mean" suggests well-known names
        + CASE WHEN lr.arena_score > 80 THEN 0.3
               WHEN lr.arena_score > 50 THEN 0.2
               WHEN lr.arena_score > 20 THEN 0.1
               ELSE 0.0
          END
        + CASE WHEN COALESCE(lr.followers, 0) > 100 THEN 0.15
               WHEN COALESCE(lr.followers, 0) > 10 THEN 0.05
               ELSE 0.0
          END
      ) AS combined_score
    FROM trader_sources ts
    LEFT JOIN leaderboard_ranks lr
      ON lr.source = ts.source
      AND lr.source_trader_id = ts.source_trader_id
      AND lr.season_id = '90D'
    WHERE
      ts.handle IS NOT NULL
      AND length(ts.handle) > 1
      AND (
        similarity(ts.handle, search_query) > 0.15
        OR similarity(ts.source_trader_id, search_query) > 0.15
      )
      AND lower(ts.handle) != lower(trim(search_query))
    ORDER BY lower(ts.handle), combined_score DESC
  ) sub
  ORDER BY sub.combined_score DESC
  LIMIT suggestion_limit;
END;
$function$;

DROP FUNCTION IF EXISTS public.refresh_search_published_identities();
DROP MATERIALIZED VIEW IF EXISTS public.search_published_identities;

COMMIT;
