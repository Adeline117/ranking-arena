-- Migration: 20261214214314_search_reads_published_identities.sql
--
-- WHY (#1160, #955 T3/R-07): in production both search RPCs fail on every
-- call with "function similarity(text, text) does not exist": they pin
-- search_path = public, pg_temp while pg_trgm lives in the extensions schema.
-- lib/data/trader/queries.ts swallows the error and falls back to an ILIKE on
-- public.trader_sources, which has had no writer since 2026-11-17: 11,724 of
-- the 23,421 published identities are not in it and cannot be found;
-- "did you mean" is always empty.
--
-- FIX:
--   * public.search_published_identities: one row per published identity
--     (source, source_trader_id) taken from public.public_ranked_leaderboard,
--     i.e. exactly what the search results may show (the app still
--     materializes every candidate against the public leaderboard). The
--     90D row's score/roi/pnl/rank/followers ride along, as the old LEFT JOIN
--     on leaderboard_ranks 90D did. Trigram indexes on handle and id.
--   * Both RPCs read it, with extensions.similarity qualified. Signatures,
--     result columns, scoring formulas, ordering and SECURITY INVOKER are
--     unchanged; the view is readable by anon/authenticated (public
--     published identities only).
--   * public.refresh_search_published_identities(): CONCURRENTLY, 5s lock
--     wait; pg_cron every two hours at :25 (after the even-hour scoring
--     rounds, clear of :15–:18).
-- Preflight pins both current bodies. Nothing else is touched;
-- public.trader_sources stays as it is.
-- Rollback: scripts/maintenance/rollbacks/20261214214314_search_reads_published_identities.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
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

  IF v_fuzzy IS DISTINCT FROM '9c898d7eb9d2c039f98ff00e08256577bb58cdb35c8d2c2ec0eb3bedd3d63a5c' THEN
    RAISE EXCEPTION 'search-published-identities preflight: unexpected search_traders_fuzzy body %', v_fuzzy;
  END IF;
  IF v_dym IS DISTINCT FROM 'b863e7c0cd79a422a493dcec0e97fed12175cb6dfe0c2257e04361feb6c00f13' THEN
    RAISE EXCEPTION 'search-published-identities preflight: unexpected search_did_you_mean body %', v_dym;
  END IF;
  IF pg_catalog.to_regclass('public.search_published_identities') IS NOT NULL THEN
    RAISE EXCEPTION 'search-published-identities preflight: public.search_published_identities already exists';
  END IF;
END
$preflight$;

CREATE MATERIALIZED VIEW public.search_published_identities AS
SELECT DISTINCT ON (ranked.source, ranked.source_trader_id)
  ranked.source,
  ranked.source_trader_id,
  ranked.handle,
  ranked.avatar_url,
  ranked.trader_type,
  CASE WHEN ranked.season_id = '90D' THEN ranked.arena_score END AS arena_score_90d,
  CASE WHEN ranked.season_id = '90D' THEN ranked.roi END AS roi_90d,
  CASE WHEN ranked.season_id = '90D' THEN ranked.pnl END AS pnl_90d,
  CASE WHEN ranked.season_id = '90D' THEN ranked.rank END AS rank_90d,
  CASE WHEN ranked.season_id = '90D' THEN ranked.followers END AS followers_90d
FROM public.public_ranked_leaderboard AS ranked
WHERE ranked.source IS NOT NULL
  AND ranked.source_trader_id IS NOT NULL
ORDER BY
  ranked.source,
  ranked.source_trader_id,
  (ranked.season_id = '90D') DESC,
  ranked.computed_at DESC NULLS LAST,
  ranked.season_id;

CREATE UNIQUE INDEX search_published_identities_key
  ON public.search_published_identities (source, source_trader_id);
CREATE INDEX search_published_identities_handle_trgm
  ON public.search_published_identities USING gin (handle extensions.gin_trgm_ops);
CREATE INDEX search_published_identities_id_trgm
  ON public.search_published_identities USING gin (source_trader_id extensions.gin_trgm_ops);

REVOKE ALL ON TABLE public.search_published_identities FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.search_published_identities TO anon, authenticated, service_role;

COMMENT ON MATERIALIZED VIEW public.search_published_identities IS
  'Published leaderboard identities for search (#1160). Refreshed by refresh_search_published_identities() every two hours at :25.';

CREATE FUNCTION public.refresh_search_published_identities()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET lock_timeout TO '5s'
 SET statement_timeout TO '120s'
AS $function$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY public.search_published_identities;
END;
$function$;

ALTER FUNCTION public.refresh_search_published_identities() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refresh_search_published_identities()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search_traders_fuzzy(search_query text, result_limit integer DEFAULT 20, platform_filter text DEFAULT NULL::text)
 RETURNS TABLE(source_trader_id text, handle text, source text, avatar_url text, relevance_score double precision, arena_score numeric, roi numeric, pnl numeric, rank integer, trader_type text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  q text := lower(trim(search_query));
BEGIN
  -- search-published-identities@1: published identities, qualified similarity.
  RETURN QUERY
  SELECT
    ident.source_trader_id,
    ident.handle,
    ident.source,
    ident.avatar_url,
    (
      CASE WHEN lower(ident.handle) = q THEN 10000.0
           WHEN lower(ident.source_trader_id) = q THEN 9000.0
           ELSE 0.0
      END
      +
      CASE WHEN lower(ident.handle) LIKE q || '%' THEN 1000.0
           WHEN lower(ident.source_trader_id) LIKE q || '%' THEN 800.0
           ELSE 0.0
      END
      +
      CASE WHEN lower(ident.handle) LIKE '%' || q || '%' THEN 100.0
           WHEN lower(ident.source_trader_id) LIKE '%' || q || '%' THEN 80.0
           ELSE 0.0
      END
      +
      GREATEST(
        extensions.similarity(COALESCE(ident.handle, ''), search_query),
        extensions.similarity(ident.source_trader_id, search_query)
      ) * 50.0
      + COALESCE(ident.arena_score_90d, 0)::float8 * 2.0
      + LEAST(COALESCE(ident.followers_90d, 0), 500)::float8 * 0.1
    ) AS relevance_score,
    ident.arena_score_90d,
    ident.roi_90d,
    ident.pnl_90d,
    ident.rank_90d::int,
    ident.trader_type
  FROM public.search_published_identities AS ident
  WHERE
    (platform_filter IS NULL OR ident.source = platform_filter)
    AND (
      ident.handle ILIKE '%' || q || '%'
      OR ident.source_trader_id ILIKE '%' || q || '%'
      OR extensions.similarity(COALESCE(ident.handle, ''), search_query) > 0.15
      OR extensions.similarity(ident.source_trader_id, search_query) > 0.15
    )
  ORDER BY relevance_score DESC, ident.source, ident.source_trader_id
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
  -- search-published-identities@1: published identities, qualified similarity.
  RETURN QUERY
  SELECT
    sub.handle AS suggested_query,
    sub.combined_score::float AS similarity_score
  FROM (
    SELECT DISTINCT ON (lower(ident.handle))
      ident.handle,
      (
        GREATEST(
          extensions.similarity(COALESCE(ident.handle, ''), search_query),
          extensions.similarity(ident.source_trader_id, search_query)
        )
        -- Boost popular traders so "did you mean" suggests well-known names
        + CASE WHEN ident.arena_score_90d > 80 THEN 0.3
               WHEN ident.arena_score_90d > 50 THEN 0.2
               WHEN ident.arena_score_90d > 20 THEN 0.1
               ELSE 0.0
          END
        + CASE WHEN COALESCE(ident.followers_90d, 0) > 100 THEN 0.15
               WHEN COALESCE(ident.followers_90d, 0) > 10 THEN 0.05
               ELSE 0.0
          END
      ) AS combined_score
    FROM public.search_published_identities AS ident
    WHERE
      ident.handle IS NOT NULL
      AND length(ident.handle) > 1
      AND (
        extensions.similarity(ident.handle, search_query) > 0.15
        OR extensions.similarity(ident.source_trader_id, search_query) > 0.15
      )
      AND lower(ident.handle) != lower(trim(search_query))
    ORDER BY lower(ident.handle), combined_score DESC
  ) sub
  ORDER BY sub.combined_score DESC, sub.handle
  LIMIT suggestion_limit;
END;
$function$;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-search-published-identities') THEN
    RAISE EXCEPTION 'search-published-identities: cron job already exists';
  END IF;
END
$cron$;

SELECT cron.schedule(
  'refresh-search-published-identities',
  '25 */2 * * *',
  $$SELECT public.refresh_search_published_identities()$$
);

COMMIT;
