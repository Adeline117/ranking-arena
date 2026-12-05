-- Migration: 20261204192852_promote_okx_web3_solana_rank_serving.sql
-- Description: Promote okx_web3_solana (OKX Wallet smart-money board,
--   Solana) from shadow to serving, so its boards enter the public ranking
--   (#957, owner decision on #708, comment 7431044318).
--
-- Why: 20260724010000 took okx_web3_solana out of public ranking because
--   Arena had not proved (1) a snapshot-stable multi-page population,
--   (2) native window boundaries, or (3) a reviewed USD comparison method.
--   The owner ruled: complete the evidence, and lift the quarantine only when
--   all three hold. Evidence recorded in #957 (production, read only):
--   (1) population: 20261130111007 registered the live-board exhaustion
--       contract (reported_total_drift, max_drift_bps 100); captures pass the
--       count gate and carry the exhausted population proof.
--   (2) windows: board requests use periodType 3/4/5 (the site's native
--       7D/1M/3M labels), every row echoes its periodType and the adapter
--       refuses a mismatch; the wallet summary's datePnlList holds exactly
--       7 / 30 / 90 consecutive daily points ending on the current day.
--   (3) USD: the summary carries totalPnl next to ntTotalPnl (native token,
--       SOL); their ratio tracks the SOL dollar price over the window
--       (69.6-100.6 against a spot price of about 63), so totalPnl is USD,
--       and the board row's pnl is the same quantity as the summary's
--       totalPnl. ROI is a percent.
--
-- Every okx_web3_solana-specific exclusion in the repository, and what this
-- file does with it (code facts, not assumptions):
--   1. arena.sources.serving_mode = 'shadow'. The expected set
--      (arena.freshness_expected_sources_internal), the score bundle registry
--      (public.arena_score_inputs_publish_bundle_segment_json, 20261203111529)
--      and arena_serving_sources() admit only status 'active' AND
--      serving_mode 'serving'. -> set to 'serving'.
--   2. CHECK sources_block_unverified_okx_web3_solana_serving (arena.sources)
--      forbids serving. -> dropped.
--   3. CHECK leaderboard_ranks_block_unverified_okx_web3_solana on the
--      partitioned public.leaderboard_ranks (inherited by lr_7d, lr_30d,
--      lr_90d and lr_default; 20261111140053 re-added it on the parent) keeps
--      every okx_web3_solana rank row out. -> dropped on the parent, which
--      drops the inherited copies. The publication writes ranks under the
--      filter source okx_web3_solana (no legacy_platform alias; this file
--      requires that), so the seal would fail on them otherwise.
--      20260724010000 installed no freshness or count-cache guard.
--   4. meta.rank_visibility* keys written by the quarantine. Nothing in the
--      repository reads them; they are records. -> updated, the previous
--      values kept under meta.rank_visibility_promotion.previous for the
--      rollback.
--   5. lib/rankings/publication-policy.ts PUBLIC_RANKING_SOURCE_QUARANTINES
--      lists okx_web3_solana; the publisher (scoreTraders) and every website
--      reader drop such rows. Removed in the same PR (code, not SQL).
--   Unchanged: the archive tables arena.okx_web3_rank_quarantine_batches /
--   _rows (records of what 20260724010000 removed), the row eligibility
--   function, the serving seasons reader, the public view, the capture and
--   exhaustion registrations, the trust rule.
--
-- Serving continuity (the 2026-11-29 P0, #508): serving_mode 'serving' puts
--   okx_web3_solana into the expected set at once, while every sealed serving
--   head still lists the set of its own publication. In the same transaction
--   every season whose head does not list it gets a publication isolation row
--   (reason awaiting_first_publication, the head's cohort) and its 'isolated'
--   event, as 20261204140446 does. The next publication clears the season's
--   isolation rows, finds the source fresh and publishes it. The postflight
--   refuses unless every season that served before still serves.
--
-- Evidence preflight (the board must be publishable before it is expected):
--   after the flip, inside this transaction, for each of 7D / 30D / 90D the
--   file reads the same bundle the publisher reads, narrowed to
--   okx_web3_solana
--   (public.arena_score_inputs_publish_bundle_segment_json(window, 1000, 48,
--   ARRAY['okx_web3_solana'], NULL, NULL, NULL); a partial read, so the
--   transaction is REPEATABLE READ) and the publisher's trust rule
--   (public.rank_publication_trust_evidence) for the selected snapshot, and
--   refuses unless, for every window:
--     * exactly one physical board, okx_web3_solana, evidence_status
--       'passed' (its newest PASSED count-gated snapshot, unique at its
--       instant, no later unproven failed crawl, not older than 48 h, not in
--       the future, actual_count = stored entries > 0);
--     * that snapshot is trust_bound (attempt-bound evidence);
--     * the score rows number exactly the rank-limited entries, all under
--       okx_web3_solana, each as_of inside (now - 48 h, now + 5 min] and
--       board_as_of equal to the board's scraped_at.
--   1000 is the default per-source rank limit. Only one source is read, so
--   the call stays narrow.
--
-- Locks: every lock is taken before the transaction's first query, in one
--   order, with a 3 s lock_timeout: a publication sealing right now makes
--   this file fail fast and be re-run. public.leaderboard_ranks is held
--   ACCESS EXCLUSIVE for the transaction (CHECK drop), which also blocks
--   public reads for its few seconds.
--
-- POSTDEPLOY, after 20261130111007 and 20261203111529, and after the website
--   and worker release that removes okx_web3_solana from
--   PUBLIC_RANKING_SOURCE_QUARANTINES (else the publisher scores no row).
--   That release is harmless before this file: the database guards still
--   refuse every okx_web3_solana row until it runs.
--
-- Rollback: scripts/maintenance/rollbacks/20261204192852_promote_okx_web3_solana_rank_serving.rollback.sql
--   (refuses once a sealed serving head lists okx_web3_solana: taking a
--   published source out of the expected set stops that season serving until
--   the next publication).
--
-- Generated only; not applied to any environment.

BEGIN;

SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '2min';
SET LOCAL lock_timeout = '3s';

LOCK TABLE arena.sources IN ACCESS EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_capture_contracts IN SHARE MODE;
LOCK TABLE arena.leaderboard_exhaustion_contracts IN SHARE MODE;
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolation_events IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_ranks IN ACCESS EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'repeatable read' THEN
    RAISE EXCEPTION 'okx_web3_solana promotion must run as its own REPEATABLE READ transaction (got %)',
      pg_catalog.current_setting('transaction_isolation');
  END IF;

  IF pg_catalog.to_regclass('arena.exchanges') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_snapshots') IS NULL
     OR pg_catalog.to_regprocedure('arena.freshness_expected_sources_internal(boolean)') IS NULL
     OR pg_catalog.to_regprocedure('arena.leaderboard_capture_contract_registered(integer,text)') IS NULL
     OR pg_catalog.to_regprocedure('arena.public_ranked_leaderboard_serving_seasons(timestamp with time zone)') IS NULL
     OR pg_catalog.to_regprocedure(
       'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)'
     ) IS NULL
     OR pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])') IS NULL THEN
    RAISE EXCEPTION 'okx_web3_solana promotion requires the capture-gated expected set (20261118113759), the serving seasons reader, the segmented score bundle (20261130113729) and the trust rule';
  END IF;

  -- The two quarantine guards exactly as 20260724010000 / 20261111140053
  -- leave them, validated.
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
    RAISE EXCEPTION 'okx_web3_solana promotion requires the two OKX quarantine guards of 20260724010000 (validated)';
  END IF;

  -- okx_web3_solana as the quarantine left it: the okx_web3 exchange and
  -- adapter, on-chain, human, a dollar currency, native {7,30,90}, active,
  -- shadow, the quarantine contract in meta, no alias (filter source =
  -- slug), an exact V3 capture registration and the live-board exhaustion
  -- registration of 20261130111007.
  SELECT pg_catalog.string_agg(expected.slug, ', ')
    INTO v_bad
    FROM (VALUES ('okx_web3_solana')) AS expected(slug)
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
       JOIN arena.exchanges AS exchange_row ON exchange_row.id = source_row.exchange_id
      WHERE source_row.slug = expected.slug
        AND exchange_row.slug = 'okx_web3'
        AND source_row.adapter_slug = 'okx_web3'
        AND source_row.product_type = 'onchain'
        AND source_row.trader_kind_scope = 'human'
        AND source_row.currency IN ('USDC', 'USDT', 'USD')
        AND source_row.status = 'active'
        AND source_row.serving_mode = 'shadow'
        AND source_row.timeframes_native = ARRAY[7, 30, 90]::integer[]
        AND COALESCE(source_row.timeframes_derived, ARRAY[]::integer[]) = ARRAY[]::integer[]
        AND pg_catalog.jsonb_typeof(source_row.meta) = 'object'
        AND source_row.meta->>'rank_visibility' = 'shadow'
        AND source_row.meta->>'rank_visibility_contract' = 'okx-web3-ranking-quarantine@1'
        AND NOT (source_row.meta ? 'rank_visibility_promotion')
        AND COALESCE(
              NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
              source_row.slug
            ) = 'okx_web3_solana'
        AND arena.leaderboard_capture_contract_registered(
              source_row.id::integer, source_row.adapter_slug)
        AND EXISTS (
          SELECT 1
            FROM arena.leaderboard_capture_contracts AS capture
           WHERE capture.source_id = source_row.id
             AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
             AND capture.adapter_slug = 'okx_web3'
        )
        AND EXISTS (
          SELECT 1
            FROM arena.leaderboard_exhaustion_contracts AS exhaustion
           WHERE exhaustion.source_id = source_row.id
             AND exhaustion.declaration->'board_version'->>'kind' = 'reported_total_drift'
        )
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'okx_web3_solana promotion source drift: %', v_bad;
  END IF;

  -- Nothing else may already serve or declare the filter source.
  IF EXISTS (
    SELECT 1
      FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source = 'okx_web3_solana'
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana promotion found the filter source already declared by an active serving source';
  END IF;
END
$preflight$;

SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('20261204192852_promote_okx_web3_solana_rank_serving', 0)
);

-- Seasons that serve now; the postflight requires each of them to still serve.
CREATE TEMPORARY TABLE okx_web3_promotion_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

-- 2. The source guard goes.
ALTER TABLE arena.sources
  DROP CONSTRAINT sources_block_unverified_okx_web3_solana_serving;

-- 1 + 4. The flip, keeping the quarantine's meta values for the rollback.
UPDATE arena.sources AS source_row
   SET serving_mode = 'serving',
       meta = (
         source_row.meta
           - 'rank_visibility'
           - 'rank_visibility_contract'
           - 'rank_visibility_blocker'
           - 'rank_visibility_blockers'
           - 'rank_visibility_reviewed_at'
           - 'rank_visibility_note'
       ) || pg_catalog.jsonb_build_object(
         'rank_visibility', 'serving',
         'rank_visibility_contract', 'okx-web3-rank-promotion@1',
         'rank_visibility_reviewed_at', '2026-12-05',
         'rank_visibility_note',
           'Promoted by 20261204192852 (#957, owner decision on #708): population (live-board exhaustion contract 20261130111007), native 7/30/90 window boundaries and USD PnL proved; evidence in #957.',
         'rank_visibility_promotion', pg_catalog.jsonb_build_object(
           'migration', '20261204192852',
           'issue', '#957',
           'previous', COALESCE((
             SELECT pg_catalog.jsonb_object_agg(entry.key, entry.value)
               FROM pg_catalog.jsonb_each(source_row.meta) AS entry
              WHERE entry.key IN (
                'rank_visibility',
                'rank_visibility_contract',
                'rank_visibility_blocker',
                'rank_visibility_blockers',
                'rank_visibility_reviewed_at',
                'rank_visibility_note'
              )
           ), '{}'::jsonb)
         )
       )
 WHERE source_row.slug = 'okx_web3_solana'
   AND source_row.serving_mode = 'shadow';

-- Evidence preflight, through the publisher's own bundle and trust rule.
DO $evidence$
DECLARE
  v_window text;
  v_bundle jsonb;
  v_boards jsonb;
  v_board jsonb;
  v_rows jsonb;
  v_snapshot_id bigint;
  v_scraped_at timestamptz;
  v_bad integer;
  v_trust boolean;
BEGIN
  FOREACH v_window IN ARRAY ARRAY['7D', '30D', '90D']::text[] LOOP
    v_bundle := public.arena_score_inputs_publish_bundle_segment_json(
      v_window, 1000, 48, ARRAY['okx_web3_solana']::text[], NULL, NULL, NULL
    );
    v_boards := v_bundle->'physicalBoards';
    v_rows := v_bundle->'scoreRows';

    IF pg_catalog.jsonb_typeof(v_boards) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_boards) <> 1
       OR v_boards->0->>'registry_slug' IS DISTINCT FROM 'okx_web3_solana'
       OR v_boards->0->>'filter_source' IS DISTINCT FROM 'okx_web3_solana' THEN
      RAISE EXCEPTION 'okx_web3_solana promotion: % has no single okx_web3_solana board in the score bundle: %',
        v_window, v_boards;
    END IF;
    v_board := v_boards->0;

    IF v_board->>'evidence_status' IS DISTINCT FROM 'passed'
       OR (v_board->>'latest_passed_tie_count')::bigint IS DISTINCT FROM 1
       OR v_board->'latest_attempt_passed' = 'false'::jsonb
       OR v_board->>'snapshot_id' IS NULL
       OR (v_board->>'actual_count')::bigint IS DISTINCT FROM (v_board->>'entry_count')::bigint
       OR COALESCE((v_board->>'actual_count')::bigint, 0) <= 0
       OR COALESCE((v_board->>'rank_limited_entry_count')::bigint, 0) <= 0 THEN
      RAISE EXCEPTION 'okx_web3_solana promotion: % board is not publishable (needs a passed, fresh, count-gated snapshot): %',
        v_window, v_board;
    END IF;
    v_snapshot_id := (v_board->>'snapshot_id')::bigint;
    v_scraped_at := (v_board->>'scraped_at')::timestamptz;

    SELECT evidence.trust_bound
      INTO v_trust
      FROM public.rank_publication_trust_evidence(ARRAY[v_snapshot_id]) AS evidence
     WHERE evidence.snapshot_id = v_snapshot_id;
    IF v_trust IS NOT TRUE THEN
      RAISE EXCEPTION 'okx_web3_solana promotion: % snapshot % has no attempt-bound trust evidence',
        v_window, v_snapshot_id;
    END IF;

    IF pg_catalog.jsonb_typeof(v_rows) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_rows)
          <> (v_board->>'rank_limited_entry_count')::integer THEN
      RAISE EXCEPTION 'okx_web3_solana promotion: % has % score rows for % rank-limited board entries',
        v_window,
        COALESCE(pg_catalog.jsonb_array_length(v_rows), -1),
        v_board->>'rank_limited_entry_count';
    END IF;

    SELECT pg_catalog.count(*)
      INTO v_bad
      FROM pg_catalog.jsonb_array_elements(v_rows) AS score(row_value)
     WHERE score.row_value->>'platform' IS DISTINCT FROM 'okx_web3_solana'
        OR (score.row_value->>'as_of')::timestamptz
             <= pg_catalog.now() - interval '48 hours'
        OR (score.row_value->>'as_of')::timestamptz
             > pg_catalog.now() + interval '5 minutes'
        OR (score.row_value->>'board_as_of')::timestamptz IS DISTINCT FROM v_scraped_at;
    IF v_bad <> 0 THEN
      RAISE EXCEPTION 'okx_web3_solana promotion: % has % score rows the publisher would refuse (platform, as_of or board_as_of)',
        v_window, v_bad;
    END IF;

    RAISE NOTICE 'okx_web3_solana promotion: % snapshot % (% rows, scraped %) publishable',
      v_window, v_snapshot_id, v_board->>'actual_count', v_scraped_at;
  END LOOP;
END
$evidence$;

-- Serving continuity: isolate okx_web3_solana from each season whose sealed
-- serving head does not list it (see the header).
WITH newly_expected AS (
  SELECT DISTINCT
    head.season_id,
    expected.filter_source,
    head.score_cohort_id
  FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
  JOIN arena.freshness_expected_sources_internal(false) AS expected
    ON expected.season_id = head.season_id
  WHERE expected.registry_slug = 'okx_web3_solana'
    AND NOT (expected.filter_source = ANY (head.expected_sources))
),
isolated AS (
  INSERT INTO arena.leaderboard_publication_source_isolations (
    season_id,
    filter_source,
    reasons,
    first_isolated_at,
    isolated_at,
    score_cohort_id
  )
  SELECT
    newly.season_id,
    newly.filter_source,
    ARRAY['awaiting_first_publication']::text[],
    pg_catalog.statement_timestamp(),
    pg_catalog.statement_timestamp(),
    newly.score_cohort_id
  FROM newly_expected AS newly
  ORDER BY newly.season_id, newly.filter_source
  ON CONFLICT (season_id, filter_source) DO NOTHING
  RETURNING season_id, filter_source, score_cohort_id
)
INSERT INTO arena.leaderboard_publication_source_isolation_events (
  season_id,
  filter_source,
  action,
  reasons,
  score_cohort_id
)
SELECT
  isolated.season_id,
  isolated.filter_source,
  'isolated',
  ARRAY['awaiting_first_publication']::text[],
  isolated.score_cohort_id
FROM isolated
ORDER BY isolated.season_id, isolated.filter_source;

-- 3. The public rank guard goes (dropped on the partitioned parent, which
-- drops the copies lr_7d / lr_30d / lr_90d / lr_default inherited).
ALTER TABLE public.leaderboard_ranks
  DROP CONSTRAINT leaderboard_ranks_block_unverified_okx_web3_solana;

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'okx_web3_solana'
       AND source_row.status = 'active'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->>'rank_visibility' = 'serving'
       AND source_row.meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_contract'
           = 'okx-web3-ranking-quarantine@1'
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana promotion postflight: source state is not as intended';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conname IN (
       'sources_block_unverified_okx_web3_solana_serving',
       'leaderboard_ranks_block_unverified_okx_web3_solana'
     )
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana promotion postflight: a quarantine guard (or an inherited partition copy) remains';
  END IF;

  -- okx_web3_solana is declared in every window: expected, or isolated
  -- awaiting its first publication.
  IF (
    SELECT pg_catalog.count(DISTINCT season.season_id)
      FROM (VALUES ('7D'), ('30D'), ('90D')) AS season(season_id)
     WHERE EXISTS (
             SELECT 1 FROM arena.freshness_expected_sources_internal(false) AS expected
              WHERE expected.season_id = season.season_id
                AND expected.filter_source = 'okx_web3_solana')
        OR EXISTS (
             SELECT 1 FROM arena.leaderboard_publication_source_isolations AS isolation
              WHERE isolation.season_id = season.season_id
                AND isolation.filter_source = 'okx_web3_solana')
  ) <> 3 THEN
    RAISE EXCEPTION 'okx_web3_solana promotion postflight: okx_web3_solana is not declared in every window';
  END IF;

  -- No serving head may disagree with the expected set about it.
  IF EXISTS (
    SELECT 1
      FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
      JOIN arena.freshness_expected_sources_internal(false) AS expected
        ON expected.season_id = head.season_id
     WHERE expected.registry_slug = 'okx_web3_solana'
       AND NOT (expected.filter_source = ANY (head.expected_sources))
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana promotion would leave a serving head without its expected set';
  END IF;

  -- Every season that served before still serves.
  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM okx_web3_promotion_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'okx_web3_solana promotion would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
