-- Migration: 20261130113530_purge_stale_leaderboard_rank_sources.sql
-- Description: the season publisher removes leaderboard_ranks rows of sources
--   that left the season's authority more than 7 days ago (lifecycle T3,
--   "stale residue"), in the publication transaction, before rerank and seal.
--
-- Why: public.cleanup_leaderboard_rank_publication (20260725013000) deletes
--   only rows of the season's authority sources (arena_freshness_expected_
--   sources()). A source that leaves that set (inactive, no registered capture
--   contract, isolated, quarantined) keeps its last rows forever: rerank sets
--   their rank to NULL and the public view hides them through the served
--   sources, but the rows stay. On 2026-11-30 that was about 2,727 rows
--   (bitget_futures 1,308, mexc 1,166, phemex 203, xt_spot 29, bitmart 23)
--   whose data stops in July-October; any reader of leaderboard_ranks that
--   does not go through public_ranked_leaderboard can still show them.
--   docs/data-plan-2026-11-30/02-identities-and-tables.md §2.2, issue #726.
--
-- What it adds: public.purge_stale_leaderboard_rank_sources(season, cohort).
--   It deletes, in one season, at most 5,000 rows that are all of:
--     * of a source NOT in the season's authority (the same distinct
--       filter_source set cleanup, rerank and seal read, frozen under the
--       same arena.sources/exchanges SHARE -> leaderboard_ranks SHARE ROW
--       EXCLUSIVE lock order);
--     * not written by this cohort;
--     * computed_at older than 7 days, or NULL (a source isolated for a
--       shorter time keeps its rows; the publisher isolates on 48 hours, so a
--       source that comes back within a week is not touched).
--   It refuses unless it runs inside the publication of that cohort, between
--   cleanup and seal: the cleanup receipt of (season, cohort) exists, the
--   cohort holds a live generation claim of the season, and no seal receipt
--   exists for it yet. A DELETE on leaderboard_ranks advances the season
--   mutation fence; seal records the fence it sees, so a purge before seal is
--   covered by that seal, while a purge after it would blank the season. The
--   guards make the second case impossible.
--   It never deletes an authority row, so the rows the new seal serves are
--   exactly the rows it would serve without the purge (PostgreSQL 17 proof:
--   supabase/migrations/__tests__/public-ranking-season-publication.pg17.sh,
--   "Stale residue" section).
--
-- Not changed: cleanup, rerank, seal, the public view, every trigger. No
--   table, column, index, constraint or trigger is added; nothing the worker
--   startup gate pins (worker/src/ingest/attempt-bound-capture-readiness.ts)
--   is touched. The function is SECURITY DEFINER owned by postgres, EXECUTE
--   for service_role only.
--
-- Release: POSTDEPLOY, no ordering dependency on a website or worker release.
--   The publisher (lib/rankings/publication/publish-season.ts) calls the
--   function only when to_regprocedure finds it, so a publisher released
--   before this migration keeps today's behaviour, and this migration applied
--   before that publisher release changes nothing until the publisher calls it.
--   Generated only; not applied to any environment.
--
-- Rollback: scripts/maintenance/rollbacks/20261130113530_purge_stale_leaderboard_rank_sources.rollback.sql
--   (drops the function; rows already purged are not restored, they were not
--   served and the next publication of their source rewrites them).

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('arena.sources') IS NULL
     OR pg_catalog.to_regclass('arena.exchanges') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_rank_cleanup_receipts') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_rank_generation_claims') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_rank_publications') IS NULL
     OR pg_catalog.to_regprocedure('public.arena_freshness_expected_sources()') IS NULL
     OR pg_catalog.to_regprocedure(
          'public.cleanup_leaderboard_rank_publication(text,uuid,jsonb)'
        ) IS NULL THEN
    RAISE EXCEPTION
      'rank publication cleanup, claim, seal and expected sources must exist before the stale-source purge';
  END IF;

  IF pg_catalog.to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'service_role must exist';
  END IF;

  -- One unambiguous PostgREST/pg surface: refuse a same-name overload.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS function_row
    JOIN pg_catalog.pg_namespace AS namespace_row
      ON namespace_row.oid = function_row.pronamespace
    WHERE namespace_row.nspname = 'public'
      AND function_row.proname = 'purge_stale_leaderboard_rank_sources'
      AND function_row.oid IS DISTINCT FROM pg_catalog.to_regprocedure(
        'public.purge_stale_leaderboard_rank_sources(text,uuid)'
      )
  ) THEN
    RAISE EXCEPTION 'stale-source purge has an unsupported overload';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.purge_stale_leaderboard_rank_sources(
  p_season_id text,
  p_score_cohort_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '10s'
AS $function$
DECLARE
  -- leaderboard-rank-stale-source-purge@1
  v_cutoff timestamptz :=
    pg_catalog.statement_timestamp() - pg_catalog.make_interval(days => 7);
  v_batch_limit constant integer := 5000;
  v_authority_sources text[];
  v_deleted_count bigint;
  v_remaining_count bigint;
BEGIN
  IF p_season_id IS NULL OR p_season_id NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid stale-source purge season: %', p_season_id
      USING ERRCODE = '22023';
  END IF;
  IF p_score_cohort_id IS NULL THEN
    RAISE EXCEPTION 'score cohort id is required'
      USING ERRCODE = '22023';
  END IF;

  -- Inside the publication of this cohort, after its cleanup, before its seal.
  IF NOT EXISTS (
    SELECT 1
    FROM arena.leaderboard_rank_cleanup_receipts AS receipt
    WHERE receipt.season_id = p_season_id
      AND receipt.score_cohort_id = p_score_cohort_id
  ) THEN
    RAISE EXCEPTION 'stale-source purge requires the cleanup receipt of this cohort'
      USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM arena.leaderboard_rank_generation_claims AS claim
    WHERE claim.season_id = p_season_id
      AND claim.score_cohort_id = p_score_cohort_id
      AND claim.lease_expires_at > pg_catalog.clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'stale-source purge requires a live generation claim of this cohort'
      USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM arena.leaderboard_rank_publications AS publication
    WHERE publication.id = p_score_cohort_id
  ) THEN
    RAISE EXCEPTION 'stale-source purge must run before the cohort is sealed'
      USING ERRCODE = '55000';
  END IF;

  -- Same registry -> rank lock order as cleanup, rerank and seal.
  LOCK TABLE arena.sources, arena.exchanges IN SHARE MODE;

  SELECT COALESCE(
    pg_catalog.array_agg(DISTINCT authority.filter_source),
    ARRAY[]::text[]
  )
  INTO STRICT v_authority_sources
  FROM public.arena_freshness_expected_sources() AS authority
  WHERE authority.season_id = p_season_id;

  -- With an empty authority every row would look stale. Cleanup refuses an
  -- empty authority too, so a receipt cannot exist; refuse regardless.
  IF pg_catalog.cardinality(v_authority_sources) = 0 THEN
    RAISE EXCEPTION 'season source authority is empty; stale-source purge refused'
      USING ERRCODE = '55000';
  END IF;

  LOCK TABLE public.leaderboard_ranks IN SHARE ROW EXCLUSIVE MODE;

  WITH doomed AS MATERIALIZED (
    SELECT ranks.id
    FROM public.leaderboard_ranks AS ranks
    WHERE ranks.season_id = p_season_id
      AND NOT (ranks.source = ANY (v_authority_sources))
      AND ranks.rank_publication_id IS DISTINCT FROM p_score_cohort_id
      AND (ranks.computed_at IS NULL OR ranks.computed_at < v_cutoff)
    ORDER BY ranks.id
    LIMIT v_batch_limit
  )
  DELETE FROM public.leaderboard_ranks AS ranks
  USING doomed
  WHERE ranks.season_id = p_season_id
    AND ranks.id = doomed.id;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  SELECT pg_catalog.count(*)::bigint
  INTO STRICT v_remaining_count
  FROM public.leaderboard_ranks AS ranks
  WHERE ranks.season_id = p_season_id
    AND NOT (ranks.source = ANY (v_authority_sources))
    AND ranks.rank_publication_id IS DISTINCT FROM p_score_cohort_id
    AND (ranks.computed_at IS NULL OR ranks.computed_at < v_cutoff);

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'leaderboard-rank-stale-source-purge@1',
    'season_id', p_season_id,
    'score_cohort_id', p_score_cohort_id,
    'retention_days', 7,
    'batch_limit', v_batch_limit,
    'deleted_count', v_deleted_count,
    'remaining_count', v_remaining_count
  );
END;
$function$;

ALTER FUNCTION public.purge_stale_leaderboard_rank_sources(text, uuid)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.purge_stale_leaderboard_rank_sources(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.purge_stale_leaderboard_rank_sources(text, uuid)
  TO service_role;

COMMENT ON FUNCTION public.purge_stale_leaderboard_rank_sources(text, uuid) IS
  'leaderboard-rank-stale-source-purge@1: inside a season publication (after cleanup, before seal) deletes at most 5,000 rows of sources outside the season authority whose computed_at is older than 7 days (lifecycle T3). Never touches an authority row or a row of the cohort.';

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS function_row
    WHERE function_row.oid = pg_catalog.to_regprocedure(
        'public.purge_stale_leaderboard_rank_sources(text,uuid)'
      )
      AND function_row.proowner = 'postgres'::pg_catalog.regrole
      AND function_row.prosecdef
      AND function_row.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'stale-source purge function was not installed as reviewed';
  END IF;
  IF pg_catalog.has_function_privilege(
       'anon', 'public.purge_stale_leaderboard_rank_sources(text,uuid)', 'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated', 'public.purge_stale_leaderboard_rank_sources(text,uuid)', 'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'service_role', 'public.purge_stale_leaderboard_rank_sources(text,uuid)', 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'stale-source purge EXECUTE boundary is not service_role only';
  END IF;
END;
$postflight$;

COMMIT;
