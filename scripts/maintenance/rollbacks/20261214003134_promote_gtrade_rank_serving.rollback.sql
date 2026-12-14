-- Rollback of 20261214003134_promote_gtrade_rank_serving.sql (#1098).
--
-- Puts gtrade back to serving_mode 'shadow' with the meta values the
-- promotion kept (meta.rank_visibility_promotion.previous) and removes the
-- gtrade publication isolation rows the promotion wrote. Isolation events are
-- append-only and stay. The promotion dropped no constraint, so there is
-- nothing else to restore.
--
-- Refuses once a sealed serving head lists gtrade, or once any public rank,
-- freshness or count-cache row carries it: taking a published source out of
-- the expected set makes every head that lists it disagree with the live
-- set, and that season stops serving until its next publication (the
-- 2026-11-29 P0). Removing a published source is a publication-coordinated
-- operation, not this file.
--
-- The postflight refuses unless every season that served before still serves.

BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '1min';
SET LOCAL lock_timeout = '3s';

LOCK TABLE arena.sources IN ACCESS EXCLUSIVE MODE;
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_ranks IN SHARE MODE;
LOCK TABLE public.leaderboard_source_freshness IN SHARE MODE;
LOCK TABLE public.leaderboard_count_cache IN SHARE MODE;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'gtrade'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->'rank_visibility_promotion'->>'migration' = '20261214003134'
       AND pg_catalog.jsonb_typeof(
             source_row.meta->'rank_visibility_promotion'->'previous') = 'object'
  ) THEN
    RAISE EXCEPTION 'gtrade rollback: the source is not in the state 20261214003134 leaves';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
     WHERE head.expected_sources && ARRAY['gtrade']::text[]
  ) THEN
    RAISE EXCEPTION 'gtrade rollback refused: a sealed serving head already lists it; removing it now would stop that season serving until its next publication';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.leaderboard_ranks AS rank_row
        WHERE rank_row.source = 'gtrade')
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_source_freshness AS freshness
        WHERE freshness.source = 'gtrade')
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_count_cache AS count_row
        WHERE count_row.source IN ('gtrade', 'gtrade_gt0')) THEN
    RAISE EXCEPTION 'gtrade rollback refused: public rank, freshness or count-cache rows already carry it';
  END IF;
END
$preflight$;

CREATE TEMPORARY TABLE gtrade_rollback_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

DELETE FROM arena.leaderboard_publication_source_isolations AS isolation
 WHERE isolation.filter_source = 'gtrade';

UPDATE arena.sources AS source_row
   SET serving_mode = 'shadow',
       meta = (
         source_row.meta
           - 'rank_visibility'
           - 'rank_visibility_contract'
           - 'rank_visibility_blocker'
           - 'rank_visibility_blockers'
           - 'rank_visibility_reviewed_at'
           - 'rank_visibility_note'
           - 'rank_visibility_promotion'
       ) || (source_row.meta->'rank_visibility_promotion'->'previous')
 WHERE source_row.slug = 'gtrade'
   AND source_row.serving_mode = 'serving';

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'gtrade'
       AND source_row.serving_mode = 'shadow'
       AND source_row.meta->>'rank_visibility' = 'shadow'
       AND source_row.meta->>'rank_visibility_blocker' = 'missing_real_roi_basis'
       AND NOT (source_row.meta ? 'rank_visibility_promotion')
  ) THEN
    RAISE EXCEPTION 'gtrade rollback postflight: the source is not back in shadow';
  END IF;

  IF EXISTS (
    SELECT 1 FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source = 'gtrade'
  ) THEN
    RAISE EXCEPTION 'gtrade rollback postflight: the filter source is still declared';
  END IF;

  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM gtrade_rollback_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'gtrade rollback would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
