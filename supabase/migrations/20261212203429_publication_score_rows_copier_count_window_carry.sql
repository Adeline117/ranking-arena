-- Migration: 20261212203429_publication_score_rows_copier_count_window_carry.sql
-- Description: A public row whose own timeframe has no attested copier count
--   takes the one the latest PASSED native board of another timeframe of the
--   same source attested for the same trader (#1057).
--
-- Why: the copier count is "how many people copy this trader now": a current
--   value, not a window value. Publication (publication-score-rows@6, body in
--   arena.publication_score_rows_segment_json since 20261130113729) outputs
--   it only when the trader_stats row of the REQUESTED timeframe carries it
--   with board evidence (20261116205144: the row's evidence pointer is the
--   selected board's source payload RAW and one of its runs, and
--   evidence_metrics lists copier_count) or with profile evidence (no profile
--   capture contract lists it). A source with a single native board window
--   only ever gets that evidence on the native timeframe's row:
--     - mexc_futures: the 7D board is native and carries the current
--       followers (#979); 30D and 90D are derived boards
--       (worker/src/ingest/processors/derive-boards.ts), which have no source
--       payload RAW and write no trader_stats, so 100% of the public 90D rows
--       have no copier count (public API, 2026-12-13).
--     - btcc_futures: 30D native, 7D and 90D derived; the same.
--   The same gap opens on any row whose own value lost its listing (another
--   writer changed it) while a sibling timeframe still holds an attested one.
--
-- What: copier-count-window-carry@1, in that one function.
--   + sibling_boards: per served source, the latest PASSED board of each
--     other timeframe, only when it is native (raw_object_id set, not
--     is_derived), inside the same freshness window as the selected board
--     (p_max_age_hours) and not in the future, with the source runs of the
--     attempt-bound acquisitions of exactly that RAW, source and timeframe.
--   + sibling_copier (LEFT JOIN LATERAL, LIMIT 1): the same trader's
--     trader_stats row of such a timeframe whose evidence pointer is exactly
--     that board's RAW and one of those runs and whose evidence_metrics lists
--     copier_count. The freshest sibling board wins.
--   ~ copiers: the row's own attested value first, exactly as before;
--     otherwise the sibling value. unevidenced_metrics no longer names
--     'copiers' when a sibling value is published. as_of also covers the
--     sibling board when its value is published (LEAST), so a row is never
--     dated newer than a value it shows.
--   Every row that published a copier count before publishes the same one;
--   every other key of every row is unchanged, except as_of on a row that
--   now carries a sibling value. No value is computed: the published number
--   is the one a native board's headline write stored from the board's RAW,
--   and the table trigger (arena.trader_stats_score_input_evidence) drops the
--   listing as soon as any later write changes it, so the value read here is
--   the one that RAW carried.
--   Exactly as strict as the row's own attestation (board_runs): the same
--   RAW, run, source and timeframe binding, and no filter on the ledger's
--   terminal_state. A published native board is not always 'complete' there:
--   an exhaustion-verified capture without a reported population is recorded
--   as 'unknown' (lib/ingest/acquisition-attempts.ts,
--   ledgerOutcomeStatesForManifest) and is published all the same
--   (tier-a-leaderboard.ts). A 'complete'-only rule matched no mexc_futures
--   row in a production dry run (2026-12-13, rolled back) although 6,486 of
--   its 6,488 fresh 7D rows carry board evidence for the copier count.
--   The season being published applies its trust gate
--   (public.rank_publication_trust_evidence) to the selected board only; the
--   sibling board is held to count_check_passed, freshness and this binding.
--
-- Cost: sibling_boards reads the PASSED snapshots of the other two timeframes
--   inside the freshness window through idx_arena_lb_snapshots_latest_good
--   (at most two rows per source survive). The lateral is one scan of that
--   small materialized set plus at most two probes of the trader_stats
--   primary key per output row, next to the probe the row already makes.
--   LIMIT keeps the planner from flattening it into a join. Not measured on
--   production data: run one segment (p_platforms narrowed to one platform)
--   inside a rolled-back transaction before applying.
--
-- Guards: the current body must be the reviewed 20261130113729 one (prosrc
--   sha256 38eeb7e0...) or this migration's own (replay). POSTDEPLOY, after
--   20261130113729. The callers (arena.publication_score_rows_json and the
--   bundle segment functions), their signatures, the output keys and their
--   types are unchanged, so the reader
--   (lib/rankings/publication/source-publication-evidence.ts) is untouched
--   and no worker release is coupled to this file. No table, column, index,
--   trigger, grant or owner changes; nothing the ingest worker startup gate
--   or 20261111192134 guards.
--   20261130113729 must not be re-applied after this file: it does not check
--   this function's body and would install the @6 one again.
--
-- Rollback: scripts/maintenance/rollbacks/20261212203429_publication_score_rows_copier_count_window_carry.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $relations$
BEGIN
  IF (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_attribute AS attribute
     WHERE NOT attribute.attisdropped
       AND (attribute.attrelid, attribute.attname) IN (
         (pg_catalog.to_regclass('arena.leaderboard_acquisition_outcomes'), 'source_run_id'),
         (pg_catalog.to_regclass('arena.leaderboard_acquisition_outcomes'), 'source_payload_raw_object_id'),
         (pg_catalog.to_regclass('arena.leaderboard_snapshots'), 'is_derived'),
         (pg_catalog.to_regclass('arena.leaderboard_snapshots'), 'raw_object_id'),
         (pg_catalog.to_regclass('arena.trader_stats'), 'evidence_raw_object_id'),
         (pg_catalog.to_regclass('arena.trader_stats'), 'evidence_source_run_id'),
         (pg_catalog.to_regclass('arena.trader_stats'), 'evidence_metrics')
       )
  ) <> 7 THEN
    RAISE EXCEPTION 'the columns copier-count-window-carry@1 reads are missing';
  END IF;
END
$relations$;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure(
          'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)');
  IF v_sha256 IS NULL OR v_sha256 NOT IN (
    -- 20261130113729 (publication-score-rows@6 with the segment filters)
    '38eeb7e08b10679739f726bb5da2dab2e304e013a692dde638b75ac2a8ed0624',
    -- this migration (replay)
    'd10475eb54b1b92cd302ccfde6fa3b73658c85815796b32eab2220259a9eac9e'
  ) THEN
    RAISE EXCEPTION
      'arena.publication_score_rows_segment_json is not the reviewed 20261130113729 body: %',
      v_sha256;
  END IF;
END
$preflight$;

-- The 20261130113729 body with copier-count-window-carry@1: the sibling_boards
-- CTE, the sibling_copier lateral and its two columns, and the three
-- expressions that use them (copiers, the copiers entry of
-- unevidenced_metrics, as_of). Nothing else differs.
CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(
  p_window text,
  p_per_platform_limit int,
  p_max_age_hours int,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after int,
  p_rank_upto int
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  -- publication-score-rows@6 (board headline + board- or profile-attested trader_stats;
  -- a board-attested value is as fresh as its board; a derived board's headline
  -- only when its entry evidence proves it; win_rate_basis labels a published
  -- win rate that is not per trade)
  -- score-bundle-segment@1: the rows of the requested platforms (NULL = all)
  -- that are not excluded, with board_rank in (p_rank_after, p_rank_upto]
  -- (NULL = unbounded; a row without a rank only when p_rank_upto is NULL).
  -- With every filter NULL this is exactly publication-score-rows@6.
  -- copier-count-window-carry@1 (#1057): the copier count is a current value,
  -- not a window value. A row whose own trader_stats row carries no attested
  -- copier count takes the one the latest PASSED native board of another
  -- timeframe of the same source attested for the same trader (see
  -- sibling_boards). Nothing else differs from @6.
  WITH requested AS MATERIALIZED (
    SELECT
      CASE p_window
        WHEN '7D' THEN 7::pg_catalog.int2
        WHEN '30D' THEN 30::pg_catalog.int2
        WHEN '90D' THEN 90::pg_catalog.int2
        ELSE NULL::pg_catalog.int2
      END AS timeframe,
      pg_catalog.now()
        - pg_catalog.make_interval(hours => p_max_age_hours)
        AS requested_cutoff
  ),
  serving_source AS MATERIALIZED (
    SELECT
      source.id,
      source.product_type,
      source.currency,
      COALESCE(
        NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
        source.slug
      ) AS platform
    FROM arena.sources AS source
    WHERE source.status = 'active'
      AND source.serving_mode = 'serving'
      AND source.currency = ANY (
        ARRAY['USDT', 'USDx', 'USDC', 'USD']::pg_catalog.text[]
      )
      AND pg_catalog.btrim(
        COALESCE(source.meta->>'legacy_platform', '')
      ) <> 'null'
      AND NOT (
        source.slug = ANY (
          ARRAY['bitget_bots_futures', 'bitget_bots_spot']::pg_catalog.text[]
        )
        OR source.adapter_slug = 'bitget_bots'
      )
      AND (
        p_platforms IS NULL
        OR COALESCE(
          NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
          source.slug
        ) = ANY (p_platforms)
      )
      AND NOT (
        COALESCE(
          NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
          source.slug
        )
          = ANY (COALESCE(p_excluded_platforms, ARRAY[]::pg_catalog.text[]))
      )
  ),
  latest_passed AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id AS snapshot_id,
      snapshot.source_id,
      snapshot.timeframe,
      snapshot.scraped_at,
      snapshot.raw_object_id,
      -- A derived board (20261128211446): its headline values are only as
      -- good as the entry evidence that proves them.
      (snapshot.is_derived AND snapshot.raw_object_id IS NULL) AS derived_board
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN serving_source AS source
      ON source.id = snapshot.source_id
    CROSS JOIN requested
    WHERE snapshot.count_check_passed
      AND snapshot.timeframe = requested.timeframe
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  -- Source runs of the attempt-bound acquisitions whose source payload is the
  -- selected board's RAW (same source and timeframe). A trader_stats value is
  -- evidence only when an attempt-bound board write of exactly this RAW and
  -- one of these runs attested it (20261116205144). Whether that acquisition
  -- is complete is the board's own trust gate
  -- (public.rank_publication_trust_evidence; an unbound board is isolated).
  board_runs AS MATERIALIZED (
    SELECT
      latest.snapshot_id,
      pg_catalog.array_agg(DISTINCT outcome.source_run_id) AS source_run_ids
    FROM latest_passed AS latest
    JOIN arena.leaderboard_acquisition_outcomes AS outcome
      ON outcome.source_payload_raw_object_id = latest.raw_object_id
    JOIN arena.leaderboard_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
     AND attempt.source_id = latest.source_id
     AND attempt.timeframe = latest.timeframe
    WHERE outcome.source_run_id IS NOT NULL
    GROUP BY latest.snapshot_id
  ),
  -- copier-count-window-carry@1: per served source, the latest PASSED board
  -- of each OTHER timeframe, kept only when it is a native board (it has a
  -- source payload RAW) inside the freshness window, with the source runs of
  -- the attempt-bound acquisitions of exactly that RAW, source and timeframe
  -- (the rule board_runs applies to the selected board). The newest PASSED board inside the window is the newest PASSED
  -- board whenever that one is inside the window, so only the window is read.
  sibling_boards AS MATERIALIZED (
    SELECT
      sibling.source_id,
      sibling.timeframe,
      sibling.scraped_at,
      sibling.raw_object_id,
      run.source_run_ids
    FROM (
      SELECT DISTINCT ON (snapshot.source_id, snapshot.timeframe)
        snapshot.source_id,
        snapshot.timeframe,
        snapshot.scraped_at,
        snapshot.raw_object_id,
        snapshot.is_derived
      FROM arena.leaderboard_snapshots AS snapshot
      JOIN serving_source AS source
        ON source.id = snapshot.source_id
      CROSS JOIN requested
      WHERE snapshot.count_check_passed
        AND snapshot.timeframe <> requested.timeframe
        AND snapshot.scraped_at > requested.requested_cutoff
      ORDER BY
        snapshot.source_id,
        snapshot.timeframe,
        snapshot.scraped_at DESC,
        snapshot.id DESC
    ) AS sibling
    CROSS JOIN LATERAL (
      SELECT pg_catalog.array_agg(DISTINCT outcome.source_run_id) AS source_run_ids
      FROM arena.leaderboard_acquisition_outcomes AS outcome
      JOIN arena.leaderboard_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
       AND attempt.source_id = sibling.source_id
       AND attempt.timeframe = sibling.timeframe
      WHERE outcome.source_payload_raw_object_id = sibling.raw_object_id
        AND outcome.source_run_id IS NOT NULL
    ) AS run
    WHERE sibling.raw_object_id IS NOT NULL
      AND NOT sibling.is_derived
      AND sibling.scraped_at <= pg_catalog.now()
      AND run.source_run_ids IS NOT NULL
  ),
  alias_board_watermarks AS MATERIALIZED (
    SELECT source.platform, pg_catalog.min(latest.scraped_at) AS board_as_of
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    GROUP BY source.platform
  ),
  attested_rows AS (
    SELECT
      latest.snapshot_id,
      latest.scraped_at AS board_scraped_at,
      source.platform,
      source.product_type,
      source.currency,
      entry.rank,
      entry.headline_roi,
      entry.headline_pnl,
      entry.headline_win_rate,
      trader.exchange_trader_id,
      trader.trader_kind,
      trader.nickname,
      trader.avatar_url_mirror,
      trader.avatar_url_origin,
      stats.trader_id AS stats_trader_id,
      stats.roi AS stats_roi,
      stats.pnl AS stats_pnl,
      stats.win_rate AS stats_win_rate,
      stats.mdd AS stats_mdd,
      stats.copier_count AS stats_copier_count,
      stats.total_positions AS stats_total_positions,
      stats.sharpe AS stats_sharpe,
      (stats.extras->>'sortino')::pg_catalog.numeric AS stats_sortino,
      (stats.extras->>'calmar')::pg_catalog.numeric AS stats_calmar,
      (stats.extras->>'volatility')::pg_catalog.numeric AS stats_volatility,
      -- The basis is a label of the source's definition of win rate (#630), not
      -- a measurement: it qualifies the published win rate and is never scored.
      -- Only a lower-case identifier string is carried; anything else is NULL.
      CASE
        WHEN pg_catalog.jsonb_typeof(stats.extras->'win_rate_basis') = 'string'
         AND (stats.extras->>'win_rate_basis') ~ '^[a-z][a-z0-9_]{0,63}$'
          THEN stats.extras->>'win_rate_basis'
      END AS stats_win_rate_basis,
      CASE
        WHEN stats.evidence_raw_object_id IS NOT NULL
         AND stats.evidence_raw_object_id = latest.raw_object_id
         AND stats.evidence_source_run_id = ANY (run.source_run_ids)
          THEN stats.evidence_metrics
        ELSE ARRAY[]::pg_catalog.text[]
      END AS board_attested,
      COALESCE(profile.metrics, ARRAY[]::pg_catalog.text[]) AS profile_attested,
      profile.captured_at AS profile_captured_at,
      latest.derived_board,
      COALESCE(derived_proof.roi_proven, false) AS derived_roi_proven,
      COALESCE(derived_proof.pnl_proven, false) AS derived_pnl_proven,
      COALESCE(derived_proof.win_rate_proven, false) AS derived_win_rate_proven,
      derived_proof.captured_at AS derived_captured_at,
      sibling_copier.copier_count AS sibling_copier_count,
      sibling_copier.scraped_at AS sibling_copier_scraped_at
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    JOIN arena.leaderboard_entries AS entry
      ON entry.snapshot_id = latest.snapshot_id
     AND entry.scraped_at = latest.scraped_at
    JOIN arena.traders AS trader
      ON trader.id = entry.trader_id
    CROSS JOIN requested
    LEFT JOIN board_runs AS run
      ON run.snapshot_id = latest.snapshot_id
    -- No trader_stats.as_of cutoff: as_of is the row's OLDEST surviving
    -- headline fact (a column an old profile crawl left behind freezes it for
    -- good), not the age of the values used here. A board-attested value was
    -- written by the selected board (same RAW and run, enforced below), so it
    -- is as fresh as that board; a profile-attested value is as fresh as its
    -- capture (checked in the lateral). Every other value stays unevidenced.
    LEFT JOIN arena.trader_stats AS stats
      ON stats.trader_id = trader.id
     AND stats.timeframe = latest.timeframe
    -- A profile attestation (20261116215328) counts only when it is a
    -- COMPLETE capture of this very source, trader and timeframe whose
    -- capture time is inside the board's freshness window. Capture time is
    -- the database-owned attempt start (before the fetch): never newer than
    -- the data it attests. The table trigger
    -- already guarantees the stored values equal the captured ones and strips
    -- any value a later write changed.
    LEFT JOIN LATERAL (
      SELECT stats.profile_evidence_metrics AS metrics, attempt.recorded_started_at AS captured_at
      FROM arena.profile_acquisition_outcomes AS outcome
      JOIN arena.profile_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      WHERE outcome.attempt_seq = stats.profile_evidence_attempt_seq
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = trader.id
        AND attempt.timeframe = latest.timeframe
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS profile ON true
    -- A derived board entry's headline value is proven only by its entry
    -- evidence (20261128211446): the metric is listed, and the cited COMPLETE
    -- capture of this source, trader and timeframe, inside the freshness
    -- window, attested it with exactly this value. Native boards never match
    -- (derived_board is false).
    LEFT JOIN LATERAL (
      SELECT
        attempt.recorded_started_at AS captured_at,
        'roi' = ANY (proof.metrics)
          AND 'roi' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,roi,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,roi,value}')::pg_catalog.numeric
              END = entry.headline_roi
          AS roi_proven,
        'pnl' = ANY (proof.metrics)
          AND 'pnl' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,pnl,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,pnl,value}')::pg_catalog.numeric
              END = entry.headline_pnl
          AS pnl_proven,
        'win_rate' = ANY (proof.metrics)
          AND 'win_rate' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,win_rate,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,win_rate,value}')::pg_catalog.numeric
              END = entry.headline_win_rate
          AS win_rate_proven
      FROM arena.derived_leaderboard_entry_evidence AS proof
      JOIN arena.derived_leaderboard_evidence AS header
        ON header.snapshot_id = proof.snapshot_id
      JOIN arena.profile_acquisition_outcomes AS outcome
        ON outcome.attempt_seq = proof.profile_attempt_seq
      JOIN arena.profile_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      WHERE latest.derived_board
        AND proof.snapshot_id = latest.snapshot_id
        AND proof.trader_id = entry.trader_id
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = entry.trader_id
        AND attempt.timeframe = latest.timeframe
        -- Inside the freshness window, like a profile attestation: a stale
        -- capture proves nothing, and the row is kept (with NULLs) rather
        -- than dropped by the as_of cutoff below, so the score rows still
        -- match the board's rank-limited entries.
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS derived_proof ON true
    -- copier-count-window-carry@1: the same trader's trader_stats row of
    -- another timeframe whose board pointer is exactly a sibling board's RAW
    -- and one of its runs, and lists copier_count: that board's
    -- headline write stored the value from that RAW (20261116205144), and the
    -- table trigger strips the listing as soon as any write changes the
    -- value. The freshest such board wins. LIMIT keeps this a per-row probe
    -- of the trader_stats primary key.
    LEFT JOIN LATERAL (
      SELECT sibling_stats.copier_count, sibling.scraped_at
      FROM sibling_boards AS sibling
      JOIN arena.trader_stats AS sibling_stats
        ON sibling_stats.trader_id = trader.id
       AND sibling_stats.timeframe = sibling.timeframe
      WHERE sibling.source_id = latest.source_id
        AND sibling_stats.evidence_raw_object_id = sibling.raw_object_id
        AND sibling_stats.evidence_source_run_id = ANY (sibling.source_run_ids)
        AND 'copier_count' = ANY (sibling_stats.evidence_metrics)
        AND sibling_stats.copier_count IS NOT NULL
      ORDER BY sibling.scraped_at DESC, sibling.timeframe
      LIMIT 1
    ) AS sibling_copier ON true
    WHERE CASE
            WHEN entry.rank IS NULL THEN p_rank_upto IS NULL
            ELSE entry.rank <= p_per_platform_limit
             AND (p_rank_after IS NULL OR entry.rank > p_rank_after)
             AND (p_rank_upto IS NULL OR entry.rank <= p_rank_upto)
          END
      AND latest.scraped_at > requested.requested_cutoff
  ),
  merged_rows AS (
    SELECT
      attested_row.*,
      attested_row.board_attested || attested_row.profile_attested AS attested
    FROM attested_rows AS attested_row
  ),
  score_rows AS (
    SELECT
      attested_row.platform,
      CASE
        WHEN attested_row.product_type = 'spot' THEN 'spot'
        ELSE 'futures'
      END AS market_type,
      attested_row.exchange_trader_id AS trader_key,
      attested_row.rank AS board_rank,
      -- Headline from the board entry; a value the board lacks only when an
      -- attestation covers the trader_stats value.
      -- (GREATEST/LEAST ignore NULL, so NULL is kept explicitly.)
      -- A derived board: the headline only when its entry evidence proves
      -- it, never a trader_stats value.
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_roi_proven
                 THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000) END
        WHEN attested_row.headline_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000)
        WHEN 'roi' = ANY (attested_row.attested) AND attested_row.stats_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_roi, -10000), 10000)
        ELSE NULL::pg_catalog.numeric
      END AS roi_pct,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_pnl_proven THEN attested_row.headline_pnl END
        ELSE COALESCE(
          attested_row.headline_pnl,
          CASE WHEN 'pnl' = ANY (attested_row.attested) THEN attested_row.stats_pnl END
        )
      END AS pnl_usd,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_win_rate_proven
                 THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100) END
        WHEN attested_row.headline_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100)
        WHEN 'win_rate' = ANY (attested_row.attested) AND attested_row.stats_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_win_rate, 0), 100)
        ELSE NULL::pg_catalog.numeric
      END AS win_rate,
      attested_row.stats_win_rate_basis,
      CASE
        WHEN 'mdd' = ANY (attested_row.attested) AND attested_row.stats_mdd IS NOT NULL
          THEN LEAST(pg_catalog.abs(attested_row.stats_mdd), 100)
        ELSE NULL::pg_catalog.numeric
      END AS max_drawdown,
      -- The row's own attested value first (unchanged from @6); otherwise the
      -- sibling board's (copier-count-window-carry@1).
      CASE
        WHEN 'copier_count' = ANY (attested_row.attested) THEN attested_row.stats_copier_count
        ELSE attested_row.sibling_copier_count
      END AS copiers,
      CASE WHEN 'total_positions' = ANY (attested_row.attested) THEN attested_row.stats_total_positions END
        AS trades_count,
      CASE WHEN 'sharpe' = ANY (attested_row.attested) THEN attested_row.stats_sharpe END AS sharpe_ratio,
      CASE WHEN 'sortino' = ANY (attested_row.attested) THEN attested_row.stats_sortino END AS sortino_ratio,
      CASE WHEN 'calmar' = ANY (attested_row.attested) THEN attested_row.stats_calmar END AS calmar_ratio,
      CASE WHEN 'volatility' = ANY (attested_row.attested) THEN attested_row.stats_volatility END
        AS volatility_pct,
      pg_catalog.array_remove(
        ARRAY[
          -- A derived board names a headline (or trader_stats) value it
          -- refused for lack of entry evidence.
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_roi_proven
                         AND (attested_row.headline_roi IS NOT NULL
                              OR attested_row.stats_roi IS NOT NULL)
                     THEN 'roi_pct' END
            WHEN attested_row.headline_roi IS NULL AND attested_row.stats_roi IS NOT NULL
                AND NOT ('roi' = ANY (attested_row.attested))
              THEN 'roi_pct'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_pnl_proven
                         AND (attested_row.headline_pnl IS NOT NULL
                              OR attested_row.stats_pnl IS NOT NULL)
                     THEN 'pnl_usd' END
            WHEN attested_row.headline_pnl IS NULL AND attested_row.stats_pnl IS NOT NULL
                AND NOT ('pnl' = ANY (attested_row.attested))
              THEN 'pnl_usd'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_win_rate_proven
                         AND (attested_row.headline_win_rate IS NOT NULL
                              OR attested_row.stats_win_rate IS NOT NULL)
                     THEN 'win_rate' END
            WHEN attested_row.headline_win_rate IS NULL AND attested_row.stats_win_rate IS NOT NULL
                AND NOT ('win_rate' = ANY (attested_row.attested))
              THEN 'win_rate'
          END,
          CASE WHEN attested_row.stats_mdd IS NOT NULL AND NOT ('mdd' = ANY (attested_row.attested))
            THEN 'max_drawdown' END,
          CASE WHEN attested_row.stats_copier_count IS NOT NULL
                AND NOT ('copier_count' = ANY (attested_row.attested))
                AND attested_row.sibling_copier_count IS NULL
            THEN 'copiers' END,
          CASE WHEN attested_row.stats_total_positions IS NOT NULL
                AND NOT ('total_positions' = ANY (attested_row.attested))
            THEN 'trades_count' END,
          CASE WHEN attested_row.stats_sharpe IS NOT NULL AND NOT ('sharpe' = ANY (attested_row.attested))
            THEN 'sharpe_ratio' END,
          CASE WHEN attested_row.stats_sortino IS NOT NULL AND NOT ('sortino' = ANY (attested_row.attested))
            THEN 'sortino_ratio' END,
          CASE WHEN attested_row.stats_calmar IS NOT NULL AND NOT ('calmar' = ANY (attested_row.attested))
            THEN 'calmar_ratio' END,
          CASE WHEN attested_row.stats_volatility IS NOT NULL
                AND NOT ('volatility' = ANY (attested_row.attested))
            THEN 'volatility_pct' END
        ]::pg_catalog.text[],
        NULL
      ) AS unevidenced_metrics,
      attested_row.trader_kind,
      attested_row.nickname AS handle,
      COALESCE(attested_row.avatar_url_mirror, attested_row.avatar_url_origin) AS avatar_url,
      attested_row.currency,
      -- A board-attested value is an observation of the selected board; a
      -- profile-attested value is as old as its capture, and so is a derived
      -- headline its entry evidence proved.
      LEAST(
        attested_row.board_scraped_at,
        CASE WHEN pg_catalog.cardinality(attested_row.profile_attested) > 0
          THEN attested_row.profile_captured_at END,
        CASE WHEN attested_row.derived_board
               AND (attested_row.derived_roi_proven
                    OR attested_row.derived_pnl_proven
                    OR attested_row.derived_win_rate_proven)
          THEN attested_row.derived_captured_at END,
        -- A carried copier count is an observation of its sibling board.
        CASE WHEN NOT ('copier_count' = ANY (attested_row.attested))
               AND attested_row.sibling_copier_count IS NOT NULL
          THEN attested_row.sibling_copier_scraped_at END
      ) AS as_of
    FROM merged_rows AS attested_row
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'platform', score_row.platform,
        'market_type', score_row.market_type,
        'trader_key', score_row.trader_key,
        'board_rank', score_row.board_rank,
        'roi_pct', score_row.roi_pct,
        'pnl_usd', score_row.pnl_usd,
        'win_rate', score_row.win_rate,
        -- NULL without a published win rate: a basis never stands alone.
        'win_rate_basis', CASE
                            WHEN score_row.win_rate IS NOT NULL
                              THEN score_row.stats_win_rate_basis
                          END,
        'max_drawdown', score_row.max_drawdown,
        'copiers', score_row.copiers,
        'trades_count', score_row.trades_count,
        'sharpe_ratio', score_row.sharpe_ratio,
        'sortino_ratio', score_row.sortino_ratio,
        'calmar_ratio', score_row.calmar_ratio,
        'volatility_pct', score_row.volatility_pct,
        'unevidenced_metrics', pg_catalog.to_jsonb(score_row.unevidenced_metrics),
        'trader_kind', score_row.trader_kind,
        'handle', score_row.handle,
        'avatar_url', score_row.avatar_url,
        'currency', score_row.currency,
        'as_of', score_row.as_of,
        'board_as_of', board_watermark.board_as_of
      )
      ORDER BY score_row.platform, score_row.board_rank, score_row.trader_key
    ),
    '[]'::pg_catalog.jsonb
  )
  FROM score_rows AS score_row
  LEFT JOIN alias_board_watermarks AS board_watermark
    ON board_watermark.platform = score_row.platform
  CROSS JOIN requested
  WHERE score_row.as_of > requested.requested_cutoff
$function$;

ALTER FUNCTION arena.publication_score_rows_segment_json(text, int, int, text[], text[], int, int)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.publication_score_rows_segment_json(text, int, int, text[], text[], int, int)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION arena.publication_score_rows_segment_json(text, int, int, text[], text[], int, int) IS
  'Publication score rows @6 of the requested platforms (NULL = all) that are not excluded, with board_rank in (rank_after, rank_upto] (a row without a rank only when rank_upto is NULL). Every filter NULL = arena.publication_score_rows_json. score-bundle-segment@1. copier-count-window-carry@1: a row without an attested copier count of its own takes the one the latest passed native board of another timeframe attested.';

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
  v_sha256 text;
BEGIN
  SELECT function_row.* INTO STRICT v_row
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)');
  v_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_sha256 <> 'd10475eb54b1b92cd302ccfde6fa3b73658c85815796b32eab2220259a9eac9e'
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE') THEN
    RAISE EXCEPTION
      'arena.publication_score_rows_segment_json was not installed as reviewed: %',
      v_sha256;
  END IF;
END
$postflight$;

COMMIT;
