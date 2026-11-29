-- Rollback of 20261128174534_retire_leaderboard_count_cache.sql.
-- Recreates public.leaderboard_count_cache, its policies and constraint, the
-- three refresh functions exactly as 20260729224000 defined them, and
-- get_expected_platform_counts(text) as 20260519130926 defined it, then
-- refills the cache from public.leaderboard_ranks. Not a migration: applied
-- by hand only inside an owner-approved window.
--
-- The table was created outside this repository's migrations, so its DDL is
-- reconstructed: columns and nullability from lib/supabase/database.types.ts,
-- the primary key from the refresh function's (season_id, source) rows, the
-- policies from 20260403c, the constraint from 20261111135302. The column
-- defaults (source, total_count, updated_at) and the table grants are a best
-- reconstruction, not a copy of production; no caller relied on the defaults.
--
-- Refuses if the table already exists, so it cannot overwrite anything.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_count_cache') IS NOT NULL THEN
    RAISE EXCEPTION 'public.leaderboard_count_cache already exists; nothing to roll back';
  END IF;
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL THEN
    RAISE EXCEPTION 'public.leaderboard_ranks is missing';
  END IF;
END
$preflight$;

CREATE TABLE public.leaderboard_count_cache (
  season_id text NOT NULL,
  source text NOT NULL DEFAULT '_all',
  total_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (season_id, source),
  CONSTRAINT leaderboard_count_cache_block_unverified_bingx CHECK (
    source <> ALL (
      ARRAY[
        'bingx',
        'bingx_futures',
        'bingx_spot',
        'bingx_gt0',
        'bingx_futures_gt0',
        'bingx_spot_gt0'
      ]::pg_catalog.text[]
    )
  )
);

ALTER TABLE public.leaderboard_count_cache OWNER TO postgres;
ALTER TABLE public.leaderboard_count_cache ENABLE ROW LEVEL SECURITY;

CREATE POLICY "leaderboard_count_cache_public_read"
  ON public.leaderboard_count_cache FOR SELECT USING (true);
CREATE POLICY "leaderboard_count_cache_service_write"
  ON public.leaderboard_count_cache FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.leaderboard_count_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.leaderboard_count_cache TO anon, authenticated;
GRANT ALL ON TABLE public.leaderboard_count_cache TO service_role;

-- Verbatim from 20260729224000_rank_eligible_leaderboard_count_cache.sql.
CREATE OR REPLACE FUNCTION public.refresh_public_rank_count_cache_for_seasons(
  p_season_ids text[]
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $function$
DECLARE
  v_target_season_ids text[];
BEGIN
  IF p_season_ids IS NULL
     OR pg_catalog.cardinality(p_season_ids) = 0 THEN
    RAISE EXCEPTION 'season_ids must be a non-empty array'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.unnest(p_season_ids) AS requested(season_id)
    WHERE requested.season_id IS NULL
       OR requested.season_id <> ALL (
         ARRAY['7D', '30D', '90D']::text[]
       )
  ) THEN
    RAISE EXCEPTION 'season_ids may contain only non-NULL 7D, 30D, or 90D values'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.cardinality(p_season_ids) IS DISTINCT FROM (
    SELECT pg_catalog.count(DISTINCT requested.season_id)::integer
    FROM pg_catalog.unnest(p_season_ids) AS requested(season_id)
  ) THEN
    RAISE EXCEPTION 'season_ids must not contain duplicates'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(requested.season_id ORDER BY requested.season_id)
    INTO STRICT v_target_season_ids
  FROM pg_catalog.unnest(p_season_ids) AS requested(season_id);

  -- Freeze rank membership across the delete/insert refresh. Rank first,
  -- count-cache second is the publication lock order used by the forthcoming
  -- single-transaction finalizer and cannot observe a concurrently rewritten
  -- cohort half a generation later.
  LOCK TABLE public.leaderboard_ranks IN SHARE MODE;
  LOCK TABLE public.leaderboard_count_cache IN SHARE ROW EXCLUSIVE MODE;

  DELETE FROM public.leaderboard_count_cache AS cache
  WHERE cache.season_id = ANY (v_target_season_ids);

  -- One statement gives all four families one MVCC snapshot and generation
  -- timestamp. Unsuffixed rows retain the legacy score-based baseline; only
  -- `_gt0` rows describe the public rank cohort.
  INSERT INTO public.leaderboard_count_cache (
    season_id,
    source,
    total_count,
    updated_at
  )
  SELECT
    ranks.season_id,
    '_all',
    pg_catalog.count(*)::integer,
    pg_catalog.statement_timestamp()
  FROM public.leaderboard_ranks AS ranks
  WHERE ranks.season_id = ANY (v_target_season_ids)
    AND ranks.arena_score > 10
    AND ranks.is_outlier IS NOT TRUE
  GROUP BY ranks.season_id

  UNION ALL

  SELECT
    ranks.season_id,
    ranks.source,
    pg_catalog.count(*)::integer,
    pg_catalog.statement_timestamp()
  FROM public.leaderboard_ranks AS ranks
  WHERE ranks.season_id = ANY (v_target_season_ids)
    AND ranks.arena_score > 10
    AND ranks.is_outlier IS NOT TRUE
  GROUP BY ranks.season_id, ranks.source

  UNION ALL

  SELECT
    ranks.season_id,
    '_all_gt0',
    pg_catalog.count(*)::integer,
    pg_catalog.statement_timestamp()
  FROM public.leaderboard_ranks AS ranks
  WHERE ranks.season_id = ANY (v_target_season_ids)
    AND ranks.rank IS NOT NULL
    AND ranks.arena_score > 0
    AND ranks.is_outlier IS NOT TRUE
  GROUP BY ranks.season_id

  UNION ALL

  SELECT
    ranks.season_id,
    ranks.source || '_gt0',
    pg_catalog.count(*)::integer,
    pg_catalog.statement_timestamp()
  FROM public.leaderboard_ranks AS ranks
  WHERE ranks.season_id = ANY (v_target_season_ids)
    AND ranks.rank IS NOT NULL
    AND ranks.arena_score > 0
    AND ranks.is_outlier IS NOT TRUE
  GROUP BY ranks.season_id, ranks.source;
END
$function$;

ALTER FUNCTION public.refresh_public_rank_count_cache_for_seasons(text[])
  OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.refresh_leaderboard_count_cache_for_seasons(
  p_season_ids text[]
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $function$
BEGIN
  PERFORM public.refresh_public_rank_count_cache_for_seasons(p_season_ids);
END
$function$;

ALTER FUNCTION public.refresh_leaderboard_count_cache_for_seasons(text[])
  OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.refresh_leaderboard_count_cache()
RETURNS void
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '10s'
AS $function$
BEGIN
  PERFORM public.refresh_public_rank_count_cache_for_seasons(
    ARRAY['7D', '30D', '90D']::text[]
  );
END
$function$;

ALTER FUNCTION public.refresh_leaderboard_count_cache()
  OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.refresh_public_rank_count_cache_for_seasons(text[]),
  public.refresh_leaderboard_count_cache_for_seasons(text[]),
  public.refresh_leaderboard_count_cache()
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.refresh_public_rank_count_cache_for_seasons(text[]),
  public.refresh_leaderboard_count_cache_for_seasons(text[]),
  public.refresh_leaderboard_count_cache()
  TO service_role;

COMMENT ON FUNCTION
  public.refresh_public_rank_count_cache_for_seasons(text[]) IS
  'Service-only scoped refresh: legacy unsuffixed degradation baselines plus rank-authoritative public _gt0 counts.';

-- Verbatim body from 20260519130926_atomic_leaderboard_cleanup.sql; ACL as
-- 20260611190924 left it (no anon / authenticated execute).
CREATE OR REPLACE FUNCTION public.get_expected_platform_counts(p_season_id text)
RETURNS TABLE(source text, expected_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT source, total_count::bigint
  FROM leaderboard_count_cache
  WHERE season_id = p_season_id
    AND source != '_all'
    AND total_count > 0;
$$;

ALTER FUNCTION public.get_expected_platform_counts(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_expected_platform_counts(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_expected_platform_counts(text) TO service_role;

SELECT public.refresh_public_rank_count_cache_for_seasons(
  ARRAY['7D', '30D', '90D']::text[]
);

DO $postflight$
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_count_cache') IS NULL
     OR pg_catalog.to_regprocedure('public.refresh_public_rank_count_cache_for_seasons(text[])') IS NULL
     OR pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache_for_seasons(text[])') IS NULL
     OR pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache()') IS NULL
     OR pg_catalog.to_regprocedure('public.get_expected_platform_counts(text)') IS NULL THEN
    RAISE EXCEPTION 'count cache was not fully restored';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
