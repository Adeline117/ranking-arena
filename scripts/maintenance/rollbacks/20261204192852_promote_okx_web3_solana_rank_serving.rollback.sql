-- Rollback of 20261204192852_promote_okx_web3_solana_rank_serving.sql (#957).
--
-- Puts okx_web3_solana back to serving_mode 'shadow' with the meta values the
-- promotion kept (meta.rank_visibility_promotion.previous), removes the
-- okx_web3_solana publication isolation rows the promotion wrote, and
-- restores the two quarantine guards of 20260724010000 under their original
-- names and definitions (the rank guard on the partitioned parent, inherited
-- by every partition, as 20261111140053 re-added it). Isolation events are
-- append-only and stay.
--
-- Refuses once a sealed serving head lists okx_web3_solana, or once any
-- public rank, freshness or count-cache row carries it: taking a published
-- source out of the expected set makes every head that lists it disagree
-- with the live set, and that season stops serving until its next
-- publication (the 2026-11-29 P0). Removing a published source is a
-- publication-coordinated operation, not this file. The website-side kill
-- switch is to put okx_web3_solana back into
-- PUBLIC_RANKING_SOURCE_QUARANTINES (lib/rankings/publication-policy.ts).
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
LOCK TABLE public.leaderboard_source_freshness IN SHARE MODE;
LOCK TABLE public.leaderboard_count_cache IN SHARE MODE;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'okx_web3_solana'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->'rank_visibility_promotion'->>'migration' = '20261204192852'
       AND pg_catalog.jsonb_typeof(
             source_row.meta->'rank_visibility_promotion'->'previous') = 'object'
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback: the source is not in the state 20261204192852 leaves';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conname IN (
       'sources_block_unverified_okx_web3_solana_serving',
       'leaderboard_ranks_block_unverified_okx_web3_solana'
     )
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback: a quarantine guard already exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
     WHERE head.expected_sources && ARRAY['okx_web3_solana']::text[]
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback refused: a sealed serving head already lists it; removing it now would stop that season serving until its next publication';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.leaderboard_ranks AS rank_row
        WHERE rank_row.source = 'okx_web3_solana')
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_source_freshness AS freshness
        WHERE freshness.source = 'okx_web3_solana')
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_count_cache AS count_row
        WHERE count_row.source IN ('okx_web3_solana', 'okx_web3_solana_gt0')) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback refused: public rank, freshness or count-cache rows already carry it';
  END IF;
END
$preflight$;

CREATE TEMPORARY TABLE okx_web3_rollback_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

DELETE FROM arena.leaderboard_publication_source_isolations AS isolation
 WHERE isolation.filter_source = 'okx_web3_solana';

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
 WHERE source_row.slug = 'okx_web3_solana'
   AND source_row.serving_mode = 'serving';

-- The two guards of 20260724010000, verbatim.
ALTER TABLE arena.sources
  ADD CONSTRAINT sources_block_unverified_okx_web3_solana_serving
  CHECK (
    slug <> 'okx_web3_solana'
    OR serving_mode <> 'serving'
  ) NOT VALID;
ALTER TABLE arena.sources
  VALIDATE CONSTRAINT sources_block_unverified_okx_web3_solana_serving;

ALTER TABLE public.leaderboard_ranks
  ADD CONSTRAINT leaderboard_ranks_block_unverified_okx_web3_solana
  CHECK (source <> 'okx_web3_solana');

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'okx_web3_solana'
       AND source_row.serving_mode = 'shadow'
       AND source_row.meta->>'rank_visibility_contract' = 'okx-web3-ranking-quarantine@1'
       AND NOT (source_row.meta ? 'rank_visibility_promotion')
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback postflight: the source is not back in shadow';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.contype = 'c'
       AND constraint_row.convalidated
       AND (constraint_row.conrelid, constraint_row.conname) IN (
         ('arena.sources'::pg_catalog.regclass,
          'sources_block_unverified_okx_web3_solana_serving'::name),
         ('public.leaderboard_ranks'::pg_catalog.regclass,
          'leaderboard_ranks_block_unverified_okx_web3_solana'::name)
       )
  ) <> 2 THEN
    RAISE EXCEPTION 'okx_web3_solana rollback postflight: the two guards are not both restored';
  END IF;

  IF EXISTS (
    SELECT 1 FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source = 'okx_web3_solana'
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana rollback postflight: the filter source is still declared';
  END IF;

  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM okx_web3_rollback_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'okx_web3_solana rollback would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
