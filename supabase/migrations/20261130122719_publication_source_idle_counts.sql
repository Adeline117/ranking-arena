-- Migration: 20261130122719_publication_source_idle_counts.sql
-- Description: the publication records, per sealed cohort and source, how many
--   of its published ranks are idle-window rows, and a public reader returns
--   the served per-source counts (published, idle, active) without scanning
--   the public view (#727, phase 5 step 2).
--
-- Why: the sitemap's trader count and the exchange page's "N ranked traders"
--   count public_ranked_leaderboard with idle_window = false. The view runs
--   its row policy on every row, about 0.24 ms per row; lifting the per-source
--   cap (3,000 -> 7,000 -> unlimited) makes those counts grow with the board
--   (90D about 6 s at 3,000, 18 s unlimited, docs/data-plan-2026-11-30).
--   The sealed freshness proof already records each source's published rank
--   count (leaderboard_source_freshness.published_rank_count, equal to the
--   view's per-source count, 20261121201553); idle_window is in score_factors
--   and is not recorded anywhere, so "active" (non-idle) needs this record.
--
-- What changes:
--   + arena.leaderboard_publication_source_idle_counts (season_id, score_cohort_id,
--     source, idle_rank_count, recorded_at): one row per source of a sealed
--     cohort. Owner-only (RLS on, no policy, no grant).
--   + arena.record_publication_source_idle_counts(season, cohort): counts, for
--     every source of the cohort's freshness proofs, its ranked rows whose
--     score_factors.idle_window is true (the view's own idle_window
--     expression), replaces the season's rows of any other cohort, returns the
--     number of sources recorded. The publisher calls it in its transaction
--     right after the seal (worker release; without it nothing is recorded).
--   + public.arena_published_source_rank_counts(season): for the sources the
--     season serves right now (the same gate and proofs as
--     public.arena_visible_sources), published_rank_count, idle_rank_count and
--     active_rank_count = published - idle. idle/active are NULL while the
--     serving cohort has no record (callers then fall back to counting the
--     view). Executable by anon, authenticated and service_role.
--   Touches no existing table, view, function or trigger; nothing the ingest
--   worker startup gate or 20261111192134 guards.
--
-- Rollout: POSTDEPLOY. Additive; the website reads the counts only when the
--   reader exists and the serving cohort has a record; the worker records only
--   when the recorder exists. Any order works; until both are live the
--   website keeps counting the view.
-- Rollback: scripts/maintenance/rollbacks/20261130122719_publication_source_idle_counts.rollback.sql
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_source_freshness') IS NULL
     OR pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('arena.public_ranked_leaderboard_serving_heads') IS NULL
     OR pg_catalog.to_regprocedure(
          'arena.public_ranked_leaderboard_served_sources(timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'the sealed publication relations (20261124114140) are required';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS arena.leaderboard_publication_source_idle_counts (
  season_id text NOT NULL CHECK (season_id IN ('7D', '30D', '90D')),
  score_cohort_id uuid NOT NULL,
  source text NOT NULL,
  idle_rank_count integer NOT NULL CHECK (idle_rank_count >= 0),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (score_cohort_id, source)
);
CREATE INDEX IF NOT EXISTS leaderboard_publication_source_idle_counts_season
  ON arena.leaderboard_publication_source_idle_counts (season_id, score_cohort_id);
ALTER TABLE arena.leaderboard_publication_source_idle_counts OWNER TO postgres;
ALTER TABLE arena.leaderboard_publication_source_idle_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON arena.leaderboard_publication_source_idle_counts
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE arena.leaderboard_publication_source_idle_counts IS
  'Per sealed cohort and source: published ranks whose score_factors.idle_window is true. Written by arena.record_publication_source_idle_counts in the publication transaction; read through public.arena_published_source_rank_counts.';

CREATE OR REPLACE FUNCTION arena.record_publication_source_idle_counts(
  p_season_id text,
  p_score_cohort_id uuid
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_recorded integer;
BEGIN
  IF p_season_id IS NULL OR p_season_id NOT IN ('7D', '30D', '90D') OR p_score_cohort_id IS NULL THEN
    RAISE EXCEPTION 'invalid season or cohort: %, %', p_season_id, p_score_cohort_id
      USING ERRCODE = '22023';
  END IF;

  -- publication-source-idle-counts@1. Only the latest cohort of a season is
  -- kept; a re-run for the same cohort replaces its rows.
  DELETE FROM arena.leaderboard_publication_source_idle_counts AS recorded
   WHERE recorded.season_id = p_season_id;

  -- Every source of the cohort's freshness proofs, also those without an idle
  -- row (0). Ranked rows only (rank IS NOT NULL), as published_rank_count; the
  -- idle test is the public view's idle_window expression.
  INSERT INTO arena.leaderboard_publication_source_idle_counts
    (season_id, score_cohort_id, source, idle_rank_count)
  SELECT
    freshness.season_id,
    freshness.score_cohort_id,
    freshness.source,
    (SELECT pg_catalog.count(*)::integer
       FROM public.leaderboard_ranks AS rank_row
      WHERE rank_row.season_id = freshness.season_id
        AND rank_row.source = freshness.source
        AND rank_row.rank_publication_id = freshness.score_cohort_id
        AND rank_row.rank IS NOT NULL
        AND COALESCE(
              (rank_row.score_factors -> 'idle_window') = 'true'::pg_catalog.jsonb,
              false
            ))
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season_id
    AND freshness.score_cohort_id = p_score_cohort_id;
  GET DIAGNOSTICS v_recorded = ROW_COUNT;
  RETURN v_recorded;
END;
$function$;

ALTER FUNCTION arena.record_publication_source_idle_counts(text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.record_publication_source_idle_counts(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.arena_published_source_rank_counts(
  p_season_id text DEFAULT '90D'
)
RETURNS TABLE (
  source text,
  published_rank_count integer,
  idle_rank_count integer,
  active_rank_count integer,
  recorded_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  -- published-source-rank-counts@1: the sources the season serves right now
  -- (public.arena_visible_sources' gate and proofs), one row per source.
  SELECT
    freshness.source,
    freshness.published_rank_count,
    idle.idle_rank_count,
    freshness.published_rank_count - idle.idle_rank_count,
    freshness.recorded_at
  FROM arena.public_ranked_leaderboard_served_sources(
         pg_catalog.statement_timestamp()
       ) AS serving
  JOIN arena.public_ranked_leaderboard_serving_heads AS head
    ON head.season_id = serving.season_id
  JOIN public.leaderboard_source_freshness AS freshness
    ON freshness.season_id = head.season_id
   AND freshness.source = serving.source
   AND freshness.score_cohort_id = head.score_cohort_id
  LEFT JOIN arena.leaderboard_publication_source_idle_counts AS idle
    ON idle.score_cohort_id = head.score_cohort_id
   AND idle.source = freshness.source
   AND idle.season_id = head.season_id
  WHERE p_season_id IN ('7D', '30D', '90D')
    AND serving.season_id = p_season_id
    AND freshness.published_rank_count > 0
  ORDER BY freshness.source
$function$;

ALTER FUNCTION public.arena_published_source_rank_counts(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_published_source_rank_counts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.arena_published_source_rank_counts(text)
  TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
