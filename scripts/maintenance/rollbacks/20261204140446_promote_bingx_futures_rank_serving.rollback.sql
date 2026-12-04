-- Rollback of 20261204140446_promote_bingx_futures_rank_serving.sql (#926).
--
-- Puts bingx_futures back to serving_mode 'shadow' with the meta values the
-- promotion kept (meta.rank_visibility_promotion.previous), removes the
-- `bingx` publication isolation rows the promotion wrote, and restores the
-- four quarantine guards of 20260804045000 under their original names and
-- definitions. Isolation events are append-only and stay.
--
-- Refuses once a sealed serving head lists `bingx`, or once any public rank,
-- freshness or count-cache row carries a BingX alias: taking a published
-- source out of the expected set makes every head that lists it disagree with
-- the live set, and that season stops serving until its next publication
-- (the 2026-11-29 P0). Removing a published bingx is a publication-coordinated
-- operation, not this file. The website-side kill switch is to put `bingx`
-- back into PUBLIC_RANKING_SOURCE_QUARANTINES (lib/rankings/publication-policy.ts).
--
-- The postflight refuses unless every season that served before still serves.

BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '1min';
SET LOCAL lock_timeout = '3s';

LOCK TABLE arena.sources IN ACCESS EXCLUSIVE MODE;
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_ranks IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_source_freshness IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_count_cache IN ACCESS EXCLUSIVE MODE;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'bingx_futures'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->'rank_visibility_promotion'->>'migration' = '20261204140446'
       AND pg_catalog.jsonb_typeof(
             source_row.meta->'rank_visibility_promotion'->'previous') = 'object'
  ) THEN
    RAISE EXCEPTION 'bingx rollback: bingx_futures is not in the state 20261204140446 leaves';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.contype = 'c'
       AND (constraint_row.conrelid, constraint_row.conname) IN (
         ('arena.sources'::pg_catalog.regclass,
          'sources_block_unverified_bingx_spot_serving'::name),
         ('public.leaderboard_ranks'::pg_catalog.regclass,
          'leaderboard_ranks_block_unverified_bingx_aliases'::name),
         ('public.leaderboard_source_freshness'::pg_catalog.regclass,
          'leaderboard_freshness_block_unverified_bingx_aliases'::name),
         ('public.leaderboard_count_cache'::pg_catalog.regclass,
          'leaderboard_count_cache_block_unverified_bingx_aliases'::name)
       )
  ) <> 4 THEN
    RAISE EXCEPTION 'bingx rollback: the guards 20261204140446 installs are not all present';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
     WHERE head.expected_sources && ARRAY['bingx', 'bingx_futures', 'bingx_spot']::text[]
  ) THEN
    RAISE EXCEPTION 'bingx rollback refused: a sealed serving head already lists bingx; removing it now would stop that season serving until its next publication';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.leaderboard_ranks AS rank_row
        WHERE rank_row.source IN ('bingx', 'bingx_futures', 'bingx_spot'))
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_source_freshness AS freshness
        WHERE freshness.source IN ('bingx', 'bingx_futures', 'bingx_spot'))
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_count_cache AS count_row
        WHERE count_row.source IN ('bingx', 'bingx_futures', 'bingx_spot',
                                   'bingx_gt0', 'bingx_futures_gt0', 'bingx_spot_gt0')) THEN
    RAISE EXCEPTION 'bingx rollback refused: public rank, freshness or count-cache rows already carry a BingX alias';
  END IF;
END
$preflight$;

CREATE TEMPORARY TABLE bingx_rollback_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

DELETE FROM arena.leaderboard_publication_source_isolations AS isolation
 WHERE isolation.filter_source = 'bingx';

ALTER TABLE arena.sources
  DROP CONSTRAINT sources_block_unverified_bingx_spot_serving;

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
 WHERE source_row.slug = 'bingx_futures'
   AND source_row.serving_mode = 'serving';

-- The four guards of 20260804045000, verbatim.
ALTER TABLE arena.sources
  ADD CONSTRAINT sources_block_unverified_bingx_serving
  CHECK (
    slug <> ALL (
      ARRAY['bingx_futures', 'bingx_spot']::pg_catalog.text[]
    )
    OR serving_mode <> 'serving'
  ) NOT VALID;
ALTER TABLE arena.sources
  VALIDATE CONSTRAINT sources_block_unverified_bingx_serving;

ALTER TABLE public.leaderboard_ranks
  DROP CONSTRAINT leaderboard_ranks_block_unverified_bingx_aliases;
ALTER TABLE public.leaderboard_ranks
  ADD CONSTRAINT leaderboard_ranks_block_unverified_bingx
  CHECK (
    source <> ALL (
      ARRAY['bingx', 'bingx_futures', 'bingx_spot']::pg_catalog.text[]
    )
  ) NOT VALID;
ALTER TABLE public.leaderboard_ranks
  VALIDATE CONSTRAINT leaderboard_ranks_block_unverified_bingx;

ALTER TABLE public.leaderboard_source_freshness
  DROP CONSTRAINT leaderboard_freshness_block_unverified_bingx_aliases;
ALTER TABLE public.leaderboard_source_freshness
  ADD CONSTRAINT leaderboard_freshness_block_unverified_bingx
  CHECK (
    source <> ALL (
      ARRAY['bingx', 'bingx_futures', 'bingx_spot']::pg_catalog.text[]
    )
  ) NOT VALID;
ALTER TABLE public.leaderboard_source_freshness
  VALIDATE CONSTRAINT leaderboard_freshness_block_unverified_bingx;

ALTER TABLE public.leaderboard_count_cache
  DROP CONSTRAINT leaderboard_count_cache_block_unverified_bingx_aliases;
ALTER TABLE public.leaderboard_count_cache
  ADD CONSTRAINT leaderboard_count_cache_block_unverified_bingx
  CHECK (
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
  ) NOT VALID;
ALTER TABLE public.leaderboard_count_cache
  VALIDATE CONSTRAINT leaderboard_count_cache_block_unverified_bingx;

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'bingx_futures'
       AND source_row.serving_mode = 'shadow'
       AND source_row.meta->>'rank_visibility_contract' = 'bingx-ranking-quarantine@1'
       AND NOT (source_row.meta ? 'rank_visibility_promotion')
  ) THEN
    RAISE EXCEPTION 'bingx rollback postflight: bingx_futures is not back in shadow';
  END IF;

  IF EXISTS (
    SELECT 1 FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source IN ('bingx', 'bingx_futures', 'bingx_spot')
  ) THEN
    RAISE EXCEPTION 'bingx rollback postflight: a BingX alias is still declared';
  END IF;

  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM bingx_rollback_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'bingx rollback would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
