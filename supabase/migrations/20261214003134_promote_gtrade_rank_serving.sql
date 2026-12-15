-- Migration: 20261214003134_promote_gtrade_rank_serving.sql
-- Description: Promote gtrade (gains.trade leaderboard) from shadow to
--   serving, so its boards enter the public ranking with the ROI Arena
--   computes (#1098, owner decision on #708, comment 7431044318).
--
-- Why: 20260718123000 took gtrade out of public ranking because the upstream
--   board publishes USD PnL only and no capital basis, so no real ROI existed
--   (blocker missing_real_roi_basis). The owner ruled (2026-12-05): gTrade is
--   a pure DEX, Arena may compute the capital basis itself and rank on the
--   resulting ROI. What now exists:
--   * the ROI: window realized net PnL / peak open collateral (USD) of the
--     window, replayed from the wallet's own trading history (#963);
--   * its evidence: profile capture contract gtrade-profile-capture@1, whose
--     ROI is a registered derivation re-run over the hashed raw payload
--     (#1007, #1028; registered by 20261204215228);
--   * its label: public.leaderboard_ranks.roi_basis = peak_open_collateral_usd
--     (20261204221302), written by the publisher and shown wherever the ROI
--     is shown (#1073).
--   The score rows function already takes arena.trader_stats.roi for a board
--   entry without a headline ROI when 'roi' is attested by a complete profile
--   attempt of the same source, trader and timeframe (20261116215329 and its
--   successors); nothing on the read side changes here.
--
-- Every gtrade-specific exclusion in the repository, and what this file does
-- with it (code facts, not assumptions):
--   1. arena.sources.serving_mode = 'shadow'. The expected set
--      (arena.freshness_expected_sources_internal), the score bundle registry
--      (public.arena_score_inputs_publish_bundle_segment_json) and
--      arena_serving_sources() admit only status 'active' AND serving_mode
--      'serving'. -> set to 'serving'.
--   2. meta.rank_visibility* keys written by 20260718123000. Nothing in the
--      repository reads them; they are records. -> updated, the previous
--      values kept under meta.rank_visibility_promotion.previous for the
--      rollback.
--   There is no CHECK constraint, no publication-policy quarantine entry and
--   no website filter for gtrade (20260718123000 installed none), so this
--   file takes no lock on public.leaderboard_ranks and public reads are not
--   blocked. bitfinex, shadowed by the same file, is not touched (owner: it
--   stays off the board).
--
-- Serving continuity (the 2026-11-29 P0, #508): serving_mode 'serving' puts
--   gtrade into the expected set at once, while every sealed serving head
--   still lists the set of its own publication. In the same transaction every
--   season whose head does not list it gets a publication isolation row
--   (reason awaiting_first_publication, the head's cohort) and its 'isolated'
--   event, as 20261204192852 does. The next publication clears the season's
--   isolation rows, finds the source fresh and publishes it. The postflight
--   refuses unless every season that served before still serves.
--
-- Evidence preflight (the board must be publishable, WITH an ROI, before it
--   is expected): after the flip, inside this transaction, for each of 7D /
--   30D / 90D the file reads the same bundle the publisher reads, narrowed to
--   gtrade (public.arena_score_inputs_publish_bundle_segment_json(window,
--   1000, 48, ARRAY['gtrade'], NULL, NULL, NULL); a partial read, so the
--   transaction is REPEATABLE READ) and the publisher's trust rule
--   (public.rank_publication_trust_evidence) for the selected snapshot, and
--   refuses unless, for every window:
--     * exactly one physical board, gtrade, evidence_status 'passed' (its
--       newest PASSED count-gated snapshot, unique at its instant, no later
--       unproven failed crawl, not older than 48 h, actual_count = stored
--       entries > 0);
--     * that snapshot is trust_bound (attempt-bound evidence);
--     * the score rows number exactly the rank-limited entries, all under
--       gtrade, each as_of inside (now - 48 h, now + 5 min] and board_as_of
--       equal to the board's scraped_at;
--     * at least half of those score rows carry roi_pct. The publisher drops
--       a row without an ROI, and roi_pct is non-null for gtrade only when a
--       complete, in-window profile capture attests it; a board whose
--       profiles were not yet captured under the contract (or whose captures
--       went stale) is therefore refused here instead of being promoted to an
--       empty or near-empty board. Half, not all: a wallet whose history
--       cannot be replayed to a positive basis legitimately has no ROI.
--   1000 is the default per-source rank limit. Only one source is read, so
--   the call stays narrow.
--
-- Locks: every lock is taken before the transaction's first query, in one
--   order, with a 3 s lock_timeout: a publication sealing right now makes
--   this file fail fast and be re-run.
--
-- POSTDEPLOY, after 20261204215228 and 20261204221302, after the worker
--   release that carries the gtrade profile capture contract has run a full
--   profile cycle (else the evidence preflight refuses), and after the
--   scoring and website releases of #1073 (else the ROI is published without
--   its basis label).
--
-- Rollback: scripts/maintenance/rollbacks/20261214003134_promote_gtrade_rank_serving.rollback.sql
--   (refuses once a sealed serving head lists gtrade: taking a published
--   source out of the expected set stops that season serving until the next
--   publication).
--
-- Generated only; not applied to any environment.

BEGIN;

SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path = pg_catalog, pg_temp;
-- ACCESS EXCLUSIVE on arena.sources is deliberate: a publication that has
-- already read the source set holds ACCESS SHARE until it seals, so this file
-- fails fast (lock_timeout) instead of letting that publication seal a head
-- without gtrade after the flip. A weaker mode would not conflict with it.
-- The cost is that public rank reads, which read arena.sources, wait while
-- this transaction runs. statement_timeout caps each statement at 30 s and
-- transaction_timeout (PostgreSQL 17) ends the session, and with it every
-- lock, 45 s after it is set; either way the file fails as a whole, leaves
-- nothing behind and is re-run.
SET LOCAL statement_timeout = '30s';
SET LOCAL transaction_timeout = '45s';
SET LOCAL lock_timeout = '3s';

LOCK TABLE arena.sources IN ACCESS EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_capture_contracts IN SHARE MODE;
LOCK TABLE arena.leaderboard_exhaustion_contracts IN SHARE MODE;
LOCK TABLE arena.profile_capture_contracts IN SHARE MODE;
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolation_events IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'repeatable read' THEN
    RAISE EXCEPTION 'gtrade promotion must run as its own REPEATABLE READ transaction (got %)',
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
    RAISE EXCEPTION 'gtrade promotion requires the capture-gated expected set (20261118113759), the serving seasons reader, the segmented score bundle (20261130113729) and the trust rule';
  END IF;

  -- The label column the publisher writes next to the computed ROI.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'roi_basis'
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'gtrade promotion requires public.leaderboard_ranks.roi_basis (20261204221302)';
  END IF;

  -- gtrade as 20260718123000 and 20261130113155 leave it: the gtrade
  -- exchange and adapter, on-chain, human, USDC, native {7,30,90}, active,
  -- shadow with the missing-ROI-basis blocker in meta, no alias (filter
  -- source = slug), an exact V3 capture registration, the exhaustion
  -- registration of 20261130113155 and the profile capture contract of
  -- 20261204215228 (ROI only, all three windows).
  SELECT pg_catalog.string_agg(expected.slug, ', ')
    INTO v_bad
    FROM (VALUES ('gtrade')) AS expected(slug)
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
       JOIN arena.exchanges AS exchange_row ON exchange_row.id = source_row.exchange_id
      WHERE source_row.slug = expected.slug
        AND exchange_row.slug = 'gtrade'
        AND source_row.adapter_slug = 'gtrade'
        AND source_row.product_type = 'onchain'
        AND source_row.trader_kind_scope = 'human'
        AND source_row.currency = 'USDC'
        AND source_row.status = 'active'
        AND source_row.serving_mode = 'shadow'
        AND source_row.timeframes_native = ARRAY[7, 30, 90]::integer[]
        AND COALESCE(source_row.timeframes_derived, ARRAY[]::integer[]) = ARRAY[]::integer[]
        AND pg_catalog.jsonb_typeof(source_row.meta) = 'object'
        AND source_row.meta->>'rank_visibility' = 'shadow'
        AND source_row.meta->>'rank_visibility_blocker' = 'missing_real_roi_basis'
        AND NOT (source_row.meta ? 'rank_visibility_promotion')
        AND COALESCE(
              NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
              source_row.slug
            ) = 'gtrade'
        AND arena.leaderboard_capture_contract_registered(
              source_row.id::integer, source_row.adapter_slug)
        AND EXISTS (
          SELECT 1
            FROM arena.leaderboard_capture_contracts AS capture
           WHERE capture.source_id = source_row.id
             AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
             AND capture.adapter_slug = 'gtrade'
        )
        AND EXISTS (
          SELECT 1
            FROM arena.leaderboard_exhaustion_contracts AS exhaustion
           WHERE exhaustion.source_id = source_row.id
             AND exhaustion.declaration->>'completeness_mode' = 'exhausted'
        )
        AND EXISTS (
          SELECT 1
            FROM arena.profile_capture_contracts AS profile
           WHERE profile.source_id = source_row.id
             AND profile.capture_contract = 'gtrade-profile-capture@1'
             AND profile.contract_sha256
                 = '4e3f0c3c5c5fc142ee923fc7ecbf3dcf04c204f5d9ba164fe9c477de3adfbe83'
             AND profile.timeframes @> ARRAY[7, 30, 90]::smallint[]
             AND 'roi' = ANY (profile.attestable_metrics)
        )
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'gtrade promotion source drift: %', v_bad;
  END IF;

  -- Nothing else may already serve or declare the filter source.
  IF EXISTS (
    SELECT 1
      FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source = 'gtrade'
  ) THEN
    RAISE EXCEPTION 'gtrade promotion found the filter source already declared by an active serving source';
  END IF;
END
$preflight$;

SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('20261214003134_promote_gtrade_rank_serving', 0)
);

-- Seasons that serve now; the postflight requires each of them to still serve.
CREATE TEMPORARY TABLE gtrade_promotion_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

-- 1 + 2. The flip, keeping the shadow's meta values for the rollback.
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
         'rank_visibility_contract', 'gtrade-rank-promotion@1',
         'rank_visibility_reviewed_at', '2026-12-14',
         'rank_visibility_note',
           'Promoted by 20261214003134 (#1098, owner decision on #708): ROI = window realized net PnL / peak open collateral (USD), computed by Arena from the wallet trading history and attested by gtrade-profile-capture@1; published with roi_basis peak_open_collateral_usd.',
         'rank_visibility_promotion', pg_catalog.jsonb_build_object(
           'migration', '20261214003134',
           'issue', '#1098',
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
 WHERE source_row.slug = 'gtrade'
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
  v_with_roi integer;
  v_row_count integer;
  v_trust boolean;
BEGIN
  FOREACH v_window IN ARRAY ARRAY['7D', '30D', '90D']::text[] LOOP
    v_bundle := public.arena_score_inputs_publish_bundle_segment_json(
      v_window, 1000, 48, ARRAY['gtrade']::text[], NULL, NULL, NULL
    );
    v_boards := v_bundle->'physicalBoards';
    v_rows := v_bundle->'scoreRows';

    IF pg_catalog.jsonb_typeof(v_boards) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_boards) <> 1
       OR v_boards->0->>'registry_slug' IS DISTINCT FROM 'gtrade'
       OR v_boards->0->>'filter_source' IS DISTINCT FROM 'gtrade' THEN
      RAISE EXCEPTION 'gtrade promotion: % has no single gtrade board in the score bundle: %',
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
      RAISE EXCEPTION 'gtrade promotion: % board is not publishable (needs a passed, fresh, count-gated snapshot): %',
        v_window, v_board;
    END IF;
    v_snapshot_id := (v_board->>'snapshot_id')::bigint;
    v_scraped_at := (v_board->>'scraped_at')::timestamptz;

    SELECT evidence.trust_bound
      INTO v_trust
      FROM public.rank_publication_trust_evidence(ARRAY[v_snapshot_id]) AS evidence
     WHERE evidence.snapshot_id = v_snapshot_id;
    IF v_trust IS NOT TRUE THEN
      RAISE EXCEPTION 'gtrade promotion: % snapshot % has no attempt-bound trust evidence',
        v_window, v_snapshot_id;
    END IF;

    IF pg_catalog.jsonb_typeof(v_rows) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_rows)
          <> (v_board->>'rank_limited_entry_count')::integer THEN
      RAISE EXCEPTION 'gtrade promotion: % has % score rows for % rank-limited board entries',
        v_window,
        COALESCE(pg_catalog.jsonb_array_length(v_rows), -1),
        v_board->>'rank_limited_entry_count';
    END IF;
    v_row_count := pg_catalog.jsonb_array_length(v_rows);

    SELECT pg_catalog.count(*)
      INTO v_bad
      FROM pg_catalog.jsonb_array_elements(v_rows) AS score(row_value)
     WHERE score.row_value->>'platform' IS DISTINCT FROM 'gtrade'
        OR (score.row_value->>'as_of')::timestamptz
             <= pg_catalog.now() - interval '48 hours'
        OR (score.row_value->>'as_of')::timestamptz
             > pg_catalog.now() + interval '5 minutes'
        OR (score.row_value->>'board_as_of')::timestamptz IS DISTINCT FROM v_scraped_at;
    IF v_bad <> 0 THEN
      RAISE EXCEPTION 'gtrade promotion: % has % score rows the publisher would refuse (platform, as_of or board_as_of)',
        v_window, v_bad;
    END IF;

    -- The ROI the publisher needs: non-null only with an attested, complete,
    -- in-window profile capture (see the header).
    SELECT pg_catalog.count(*)
      INTO v_with_roi
      FROM pg_catalog.jsonb_array_elements(v_rows) AS score(row_value)
     WHERE pg_catalog.jsonb_typeof(score.row_value->'roi_pct') = 'number';
    IF v_with_roi * 2 < v_row_count THEN
      RAISE EXCEPTION 'gtrade promotion: % has an attested ROI on only % of % score rows (needs at least half); run a full profile cycle under gtrade-profile-capture@1 first',
        v_window, v_with_roi, v_row_count;
    END IF;

    RAISE NOTICE 'gtrade promotion: % snapshot % (% rows, % with ROI, scraped %) publishable',
      v_window, v_snapshot_id, v_board->>'actual_count', v_with_roi, v_scraped_at;
  END LOOP;
END
$evidence$;

-- Serving continuity: isolate gtrade from each season whose sealed serving
-- head does not list it (see the header).
WITH newly_expected AS (
  SELECT DISTINCT
    head.season_id,
    expected.filter_source,
    head.score_cohort_id
  FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
  JOIN arena.freshness_expected_sources_internal(false) AS expected
    ON expected.season_id = head.season_id
  WHERE expected.registry_slug = 'gtrade'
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

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'gtrade'
       AND source_row.status = 'active'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->>'rank_visibility' = 'serving'
       AND source_row.meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_blocker'
           = 'missing_real_roi_basis'
  ) THEN
    RAISE EXCEPTION 'gtrade promotion postflight: source state is not as intended';
  END IF;

  -- bitfinex, shadowed by the same file as gtrade, stays where it was.
  IF EXISTS (
    SELECT 1 FROM arena.sources AS source_row
     WHERE source_row.slug = 'bitfinex'
       AND source_row.serving_mode = 'serving'
       AND source_row.meta->>'rank_visibility_blocker' = 'missing_real_roi_basis'
  ) THEN
    RAISE EXCEPTION 'gtrade promotion postflight: bitfinex must not be promoted by this file';
  END IF;

  -- gtrade is declared in every window: expected, or isolated awaiting its
  -- first publication.
  IF (
    SELECT pg_catalog.count(DISTINCT season.season_id)
      FROM (VALUES ('7D'), ('30D'), ('90D')) AS season(season_id)
     WHERE EXISTS (
             SELECT 1 FROM arena.freshness_expected_sources_internal(false) AS expected
              WHERE expected.season_id = season.season_id
                AND expected.filter_source = 'gtrade')
        OR EXISTS (
             SELECT 1 FROM arena.leaderboard_publication_source_isolations AS isolation
              WHERE isolation.season_id = season.season_id
                AND isolation.filter_source = 'gtrade')
  ) <> 3 THEN
    RAISE EXCEPTION 'gtrade promotion postflight: gtrade is not declared in every window';
  END IF;

  -- No serving head may disagree with the expected set about it.
  IF EXISTS (
    SELECT 1
      FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
      JOIN arena.freshness_expected_sources_internal(false) AS expected
        ON expected.season_id = head.season_id
     WHERE expected.registry_slug = 'gtrade'
       AND NOT (expected.filter_source = ANY (head.expected_sources))
       AND NOT EXISTS (
         SELECT 1 FROM arena.leaderboard_publication_source_isolations AS isolation
          WHERE isolation.season_id = head.season_id
            AND isolation.filter_source = expected.filter_source
       )
  ) THEN
    RAISE EXCEPTION 'gtrade promotion would leave a serving head without its expected set';
  END IF;

  -- Every season that served before still serves.
  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM gtrade_promotion_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'gtrade promotion would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
