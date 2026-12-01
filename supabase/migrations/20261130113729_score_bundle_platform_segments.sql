-- Migration: 20261130113729_score_bundle_platform_segments.sql
-- Description: the score-input publish bundle can be read in segments (by
--   platform, and a large platform by rank window) inside one REPEATABLE READ
--   snapshot, so no single call grows with the whole season (#727).
--
-- Why: the scoring worker reads a season's bundle with one call
--   (public.arena_score_inputs_publish_bundle_columnar_json) under a 30 s
--   deadline. Production on 2026-11-30 averaged 20.0 s (18.2-21.3 s) for
--   10-12 thousand rows per season, about 1.7 ms per row: about 17 thousand
--   rows would time out, and lifting the per-source cap to 3,000 (24-26
--   thousand rows) certainly would. A timed-out read refuses the season.
--
-- Consistency: today scoreRows and physicalBoards come from ONE statement, so
--   from one snapshot. Several calls in the publisher's READ COMMITTED
--   transaction would each see a different snapshot (a board could be
--   re-captured between them). So a partial read is only allowed inside a
--   REPEATABLE READ (or SERIALIZABLE) transaction, where every statement uses
--   the transaction's single snapshot: the segments together are exactly the
--   one-statement bundle of that snapshot. The function refuses a partial read
--   in any other isolation level (SQLSTATE 25001), so the guarantee is the
--   database's, not the caller's. now() is the transaction start in every
--   segment, as it is in the one statement.
--
-- What changes:
--   + arena.publication_score_rows_segment_json(window, limit, max_age,
--     platforms, excluded_platforms, rank_after, rank_upto): the exact body of
--     publication-score-rows@6 (20261129122803) with two filters: the platform
--     (meta.legacy_platform or slug, the alias the rows carry) is in
--     platforms (NULL = all) and not in excluded_platforms; board_rank is in
--     (rank_after, rank_upto] (NULL = unbounded), and a row without a rank is
--     kept only when rank_upto is NULL (the last window). With every filter
--     NULL it is @6.
--   + public.arena_score_inputs_publish_bundle_segment_json(same 7 arguments):
--     the exact body of the 20261122154211 bundle with the same platform
--     filter on the registry boards; physical boards only in the window that
--     starts at the top of the board (rank_after NULL).
--   + public.arena_score_inputs_publish_bundle_segment_columnar_json(same 7):
--     the 20261127103322 columnar encoding of a segment.
--   + public.arena_score_inputs_publish_bundle_segment_plan_json(window): the
--     platforms a segmented read must cover (every active serving source's
--     alias, a superset of the platforms either part of the bundle can carry)
--     in the order the bundle sorts score rows, each with the actual_count of
--     its sources' latest passed boards (to size the segments), plus the
--     transaction's now(), isolation level and read-only flag.
--   ~ arena.publication_score_rows_json(3 args),
--     public.arena_score_inputs_publish_bundle_json(3 args) and
--     public.arena_score_inputs_publish_bundle_columnar_json(3 args) keep their
--     signature, defaults, owner, SECURITY DEFINER, configuration and ACL and
--     now call their segment function with every filter NULL: one body per
--     query, and their output is unchanged (PostgreSQL 17 proof).
--   A segmented read is complete when the caller also reads the remainder
--   (platforms NULL, excluded = every planned platform) and it is empty: that
--   uses the bundle's own predicates, not the plan's.
--
-- Rollout: POSTDEPLOY, after 20261129122803 (whose @6 body it moves into the
--   segment function). The running worker keeps calling the unchanged
--   3-argument columnar function; the worker release that reads segments
--   checks for the plan function and keeps the one-call read without it, so
--   the two can ship in either order. 20261116204006, 20261122154211,
--   20261127103322 and 20261129122803 must not be re-applied after this file
--   (their preflights refuse the new bodies anyway). It touches no table, adds
--   no trigger or constraint, and changes nothing the ingest worker startup
--   gate or 20261111192134 guards.
-- Rollback: scripts/maintenance/rollbacks/20261130113729_score_bundle_platform_segments.rollback.sql
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_rows text;
  v_bundle text;
  v_columnar text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
    INTO v_rows
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid =
         pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)');
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
    INTO v_bundle
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'public.arena_score_inputs_publish_bundle_json(text,integer,integer)');
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
    INTO v_columnar
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)');

  IF v_rows IS NULL OR v_rows NOT IN (
    -- @6, 20261129122803
    'f1194b36fe766af70f819231784e10e4e704ba09b72b6fc8c3dcd8538c5f27a1',
    -- this migration's wrapper (replay)
    '6fbc7f5b62b37f2e64fbd34254f96d820dbc4cd51e95c106c677a73b053c7e9e'
  ) THEN
    RAISE EXCEPTION 'arena.publication_score_rows_json is not the reviewed @6 body (20261129122803): %',
      v_rows;
  END IF;
  IF v_bundle IS NULL OR v_bundle NOT IN (
    -- 20261122154211
    '684ea88b850844680d46476b40bcd9516e59eac578e122d1170ccb5e6af18e32',
    -- this migration's wrapper (replay)
    'd75728b8e97e5709cfbc29f57362b76eca53d30a209708b9ec9f80860efa0994'
  ) THEN
    RAISE EXCEPTION 'public.arena_score_inputs_publish_bundle_json is not the 20261122154211 body: %',
      v_bundle;
  END IF;
  IF v_columnar IS NULL OR v_columnar NOT IN (
    -- 20261127103322
    '1a9f9e0ebf312a3adc37af7817b293b035acfbb1a0b0ec4cbddb71d20c83ac76',
    -- this migration's wrapper (replay)
    '76c037a1b78241b58c968997d2cfd8ade6748a45a96f1f842dcdf265972a3a50'
  ) THEN
    RAISE EXCEPTION 'public.arena_score_inputs_publish_bundle_columnar_json is not the 20261127103322 body: %',
      v_columnar;
  END IF;
  IF pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_snapshots') IS NULL THEN
    RAISE EXCEPTION 'the tables publication score rows @6 read are missing';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Score rows of a segment: publication-score-rows@6 with the segment filters.
-- ---------------------------------------------------------------------------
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
      derived_proof.captured_at AS derived_captured_at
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
      CASE WHEN 'copier_count' = ANY (attested_row.attested) THEN attested_row.stats_copier_count END
        AS copiers,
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
          THEN attested_row.derived_captured_at END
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
  'Publication score rows @6 of the requested platforms (NULL = all) that are not excluded, with board_rank in (rank_after, rank_upto] (a row without a rank only when rank_upto is NULL). Every filter NULL = arena.publication_score_rows_json. score-bundle-segment@1.';

CREATE OR REPLACE FUNCTION arena.publication_score_rows_json(
  p_window text,
  p_per_platform_limit int,
  p_max_age_hours int
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  -- publication-score-rows@6, every platform and every rank up to the limit
  -- (score-bundle-segment@1 keeps the one body in the segment function).
  SELECT arena.publication_score_rows_segment_json(
    p_window, p_per_platform_limit, p_max_age_hours, NULL, NULL, NULL, NULL
  )
$function$;

-- ---------------------------------------------------------------------------
-- Bundle of a segment: the 20261122154211 bundle with the segment filters.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(
  p_window text,
  p_per_platform_limit integer,
  p_max_age_hours integer,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after integer,
  p_rank_upto integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_window IS NULL OR p_window NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid score-input publish window: %', p_window
      USING ERRCODE = '22023';
  END IF;

  IF p_per_platform_limit IS NULL OR p_per_platform_limit <= 0 THEN
    RAISE EXCEPTION 'score-input publish limit must be positive: %',
      p_per_platform_limit
      USING ERRCODE = '22023';
  END IF;

  IF p_max_age_hours IS NULL OR p_max_age_hours <= 0 THEN
    RAISE EXCEPTION 'score-input publish max age must be positive: %',
      p_max_age_hours
      USING ERRCODE = '22023';
  END IF;

  -- score-bundle-segment@1. A segment is part of one season's bundle; the
  -- parts are one bundle only when they read one snapshot, so a partial read
  -- is refused outside REPEATABLE READ / SERIALIZABLE (one snapshot for the
  -- whole transaction). The full read (every filter NULL) is one statement
  -- and stays allowed everywhere, as before.
  IF (p_platforms IS NOT NULL OR p_excluded_platforms IS NOT NULL
      OR p_rank_after IS NOT NULL OR p_rank_upto IS NOT NULL)
     AND pg_catalog.current_setting('transaction_isolation')
         NOT IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION 'a score bundle segment must be read in a REPEATABLE READ transaction (isolation: %)',
      pg_catalog.current_setting('transaction_isolation')
      USING ERRCODE = '25001';
  END IF;
  IF pg_catalog.array_position(p_platforms, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_excluded_platforms, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'score bundle segment platforms must not contain NULL'
      USING ERRCODE = '22004';
  END IF;
  IF p_rank_after IS NOT NULL AND p_rank_upto IS NOT NULL
     AND p_rank_upto <= p_rank_after THEN
    RAISE EXCEPTION 'score bundle segment rank window is empty: (%, %]',
      p_rank_after, p_rank_upto
      USING ERRCODE = '22023';
  END IF;

  -- Physical boards belong to the window that starts at the top of the
  -- board (p_rank_after NULL); a later window of the same platforms carries
  -- only its score rows.
  IF p_rank_after IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'scoreRows', arena.publication_score_rows_segment_json(
        p_window, p_per_platform_limit, p_max_age_hours,
        p_platforms, p_excluded_platforms, p_rank_after, p_rank_upto
      ),
      'physicalBoards', '[]'::pg_catalog.jsonb
    );
  END IF;

  -- Every arena relation and the legacy score-row RPC are read by this one SQL
  -- statement, so scoreRows and physicalBoards share one statement snapshot.
  RETURN (
  WITH requested_window AS MATERIALIZED (
    SELECT CASE p_window
      WHEN '7D' THEN 7::pg_catalog.int2
      WHEN '30D' THEN 30::pg_catalog.int2
      WHEN '90D' THEN 90::pg_catalog.int2
      ELSE NULL::pg_catalog.int2
    END AS timeframe
  ),
  registry_boards AS MATERIALIZED (
    SELECT
      source_row.id AS source_id,
      source_row.slug AS registry_slug,
      COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      ) AS filter_source,
      requested.timeframe
    FROM arena.sources AS source_row
    CROSS JOIN requested_window AS requested
    WHERE requested.timeframe IS NOT NULL
      AND source_row.status = 'active'
      AND source_row.serving_mode = 'serving'
      -- bitget-bot-cumulative-rank-quarantine@1
      AND NOT (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      )
      AND requested.timeframe = ANY (
        COALESCE(source_row.timeframes_native, ARRAY[]::pg_catalog.int4[])
        || COALESCE(source_row.timeframes_derived, ARRAY[]::pg_catalog.int4[])
      )
      AND pg_catalog.btrim(
        COALESCE(source_row.meta->>'legacy_platform', '')
      ) <> 'null'
      AND (
        p_platforms IS NULL
        OR COALESCE(
             NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
             source_row.slug
           ) = ANY (p_platforms)
      )
      AND NOT (
        COALESCE(
          NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
          source_row.slug
        ) = ANY (COALESCE(p_excluded_platforms, ARRAY[]::pg_catalog.text[]))
      )
  ),
  latest_snapshot_attempt AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.source_id,
      snapshot.id AS latest_attempt_id,
      snapshot.scraped_at AS latest_attempt_scraped_at,
      snapshot.count_check_passed AS latest_attempt_passed
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  passed_snapshots AS MATERIALIZED (
    SELECT
      snapshot.source_id,
      snapshot.id AS snapshot_id,
      snapshot.scraped_at,
      snapshot.actual_count,
      pg_catalog.count(*) OVER (
        PARTITION BY snapshot.source_id, snapshot.scraped_at
      )::bigint AS latest_passed_tie_count,
      pg_catalog.row_number() OVER (
        PARTITION BY snapshot.source_id
        ORDER BY snapshot.scraped_at DESC, snapshot.id DESC
      ) AS selected_order
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    WHERE snapshot.count_check_passed
  ),
  latest_passed_snapshot AS MATERIALIZED (
    SELECT
      passed.source_id,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      passed.latest_passed_tie_count
    FROM passed_snapshots AS passed
    WHERE passed.selected_order = 1
  ),
  -- entry-counts:begin
  -- Same two numbers as before, answered from indexes (20261122): the old
  -- join fetched every entry row from the heap to read its rank (90,840 rows,
  -- 56,000 buffers, 5.5 s in production for 23 snapshots).
  --   entry_count: the primary key (scraped_at, snapshot_id, trader_id).
  --   rank_limited_entry_count: the (snapshot_id, rank) index, which does not
  --   carry scraped_at. It is used only when the snapshot has no entry with a
  --   different scraped_at (count by snapshot_id = count by primary key; the
  --   first set contains the second), in which case both sets are the same
  --   rows. Otherwise the exact heap count is taken, as before.
  passed_entry_counts AS MATERIALIZED (
    SELECT
      passed.snapshot_id,
      exact.entry_count,
      CASE
        WHEN any_time.entry_count = exact.entry_count
          THEN any_time.rank_limited_entry_count
        ELSE (
          SELECT pg_catalog.count(*)::bigint
          FROM arena.leaderboard_entries AS entry
          WHERE entry.snapshot_id = passed.snapshot_id
            AND entry.scraped_at = passed.scraped_at
            AND entry.rank <= p_per_platform_limit
        )
      END AS rank_limited_entry_count
    FROM latest_passed_snapshot AS passed
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*)::bigint AS entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
        AND entry.scraped_at = passed.scraped_at
    ) AS exact
    CROSS JOIN LATERAL (
      SELECT
        pg_catalog.count(*)::bigint AS entry_count,
        pg_catalog.count(*) FILTER (
          WHERE entry.rank <= p_per_platform_limit
        )::bigint AS rank_limited_entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
    ) AS any_time
  ),
  -- entry-counts:end
  physical_board_evidence AS MATERIALIZED (
    SELECT
      registry.registry_slug,
      registry.filter_source,
      registry.timeframe,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.entry_count, 0::bigint)
      END AS entry_count,
      p_per_platform_limit AS rank_limit,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.rank_limited_entry_count, 0::bigint)
      END AS rank_limited_entry_count,
      COALESCE(passed.latest_passed_tie_count, 0::bigint)
        AS latest_passed_tie_count,
      CASE
        WHEN passed.snapshot_id IS NULL
             AND attempt.latest_attempt_id IS NULL THEN 'missing'
        WHEN passed.snapshot_id IS NULL THEN 'failed'
        WHEN passed.latest_passed_tie_count > 1 THEN 'ambiguous_latest'
        WHEN attempt.latest_attempt_passed IS FALSE
             AND attempt.latest_attempt_scraped_at >= passed.scraped_at
          THEN 'latest_attempt_failed'
        WHEN passed.scraped_at
             > pg_catalog.statement_timestamp() + interval '5 minutes'
          THEN 'future'
        WHEN passed.scraped_at
             <= pg_catalog.statement_timestamp()
                - pg_catalog.make_interval(hours => p_max_age_hours)
          THEN 'stale'
        WHEN passed.actual_count::bigint
             IS DISTINCT FROM COALESCE(entry_count.entry_count, 0::bigint)
          THEN 'entry_count_mismatch'
        ELSE 'passed'
      END AS evidence_status,
      attempt.latest_attempt_id,
      attempt.latest_attempt_scraped_at,
      attempt.latest_attempt_passed
    FROM registry_boards AS registry
    LEFT JOIN latest_passed_snapshot AS passed
      ON passed.source_id = registry.source_id
    LEFT JOIN passed_entry_counts AS entry_count
      ON entry_count.snapshot_id = passed.snapshot_id
    LEFT JOIN latest_snapshot_attempt AS attempt
      ON attempt.source_id = registry.source_id
  ),
  physical_boards_json AS MATERIALIZED (
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'registry_slug', evidence.registry_slug,
          'filter_source', evidence.filter_source,
          'window', evidence.timeframe::text || 'D',
          'snapshot_id', evidence.snapshot_id,
          'scraped_at', evidence.scraped_at,
          'actual_count', evidence.actual_count,
          'entry_count', evidence.entry_count,
          'rank_limit', evidence.rank_limit,
          'rank_limited_entry_count', evidence.rank_limited_entry_count,
          'latest_passed_tie_count', evidence.latest_passed_tie_count,
          'evidence_status', evidence.evidence_status,
          'latest_attempt_id', evidence.latest_attempt_id,
          'latest_attempt_scraped_at', evidence.latest_attempt_scraped_at,
          'latest_attempt_passed', evidence.latest_attempt_passed
        )
        ORDER BY evidence.registry_slug
      ),
      '[]'::pg_catalog.jsonb
    ) AS payload
    FROM physical_board_evidence AS evidence
  )
  SELECT pg_catalog.jsonb_build_object(
    'scoreRows', arena.publication_score_rows_segment_json(
      p_window,
      p_per_platform_limit,
      p_max_age_hours,
      p_platforms,
      p_excluded_platforms,
      p_rank_after,
      p_rank_upto
    ),
    'physicalBoards', physical_boards.payload
  )
  FROM physical_boards_json AS physical_boards
  );
END;
$function$;

ALTER FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  OWNER TO postgres;
REVOKE ALL
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_json(text, int, int, text[], text[], int, int)
  TO service_role;

CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_json(p_window text, p_per_platform_limit integer DEFAULT 1000, p_max_age_hours integer DEFAULT 48)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- The whole bundle: every platform, every rank up to the limit, one
  -- statement (score-bundle-segment@1 keeps the one body in the segment
  -- function, which validates the arguments).
  RETURN public.arena_score_inputs_publish_bundle_segment_json(
    p_window, p_per_platform_limit, p_max_age_hours, NULL, NULL, NULL, NULL
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- Columnar encoding of a segment (the 20261127103322 encoding).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_columnar_json(
  p_window text,
  p_per_platform_limit integer,
  p_max_age_hours integer,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after integer,
  p_rank_upto integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_columns pg_catalog.text[];
  v_bundle pg_catalog.jsonb;
  v_rows pg_catalog.jsonb;
  v_mismatched bigint;
  v_values pg_catalog.jsonb;
BEGIN
  -- The wrapped function validates the arguments.
  v_bundle := public.arena_score_inputs_publish_bundle_segment_json(
    p_window, p_per_platform_limit, p_max_age_hours,
    p_platforms, p_excluded_platforms, p_rank_after, p_rank_upto
  );
  v_rows := v_bundle->'scoreRows';
  IF v_rows IS NULL OR pg_catalog.jsonb_typeof(v_rows) <> 'array' THEN
    RAISE EXCEPTION 'score bundle has no scoreRows array'
      USING ERRCODE = 'P0001';
  END IF;

  -- The columns are the first row's keys; every row must have exactly that
  -- key set. Which keys are allowed is the publisher's strict parse, applied
  -- unchanged to the decoded rows, so this function keeps no list of its own.
  IF pg_catalog.jsonb_array_length(v_rows) > 0 THEN
    IF pg_catalog.jsonb_typeof(v_rows->0) <> 'object' THEN
      RAISE EXCEPTION 'score row 1 is not an object'
        USING ERRCODE = 'P0001';
    END IF;
    SELECT pg_catalog.array_agg(key ORDER BY key)
      INTO v_columns
      FROM pg_catalog.jsonb_object_keys(v_rows->0) AS key;
  ELSE
    v_columns := ARRAY[]::pg_catalog.text[];
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_mismatched
    FROM pg_catalog.jsonb_array_elements(v_rows) AS score_row(value)
   WHERE pg_catalog.jsonb_typeof(score_row.value) <> 'object'
      OR (SELECT pg_catalog.array_agg(key ORDER BY key)
            FROM pg_catalog.jsonb_object_keys(score_row.value) AS key)
         IS DISTINCT FROM v_columns;
  IF v_mismatched > 0 THEN
    RAISE EXCEPTION '% score row(s) do not have the key set of the first row',
      v_mismatched
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             (SELECT pg_catalog.jsonb_agg(score_row.value->name ORDER BY position)
                FROM pg_catalog.unnest(v_columns) WITH ORDINALITY AS columns(name, position))
             ORDER BY row_position
           ),
           '[]'::pg_catalog.jsonb
         )
    INTO v_values
    FROM pg_catalog.jsonb_array_elements(v_rows) WITH ORDINALITY AS score_row(value, row_position);

  RETURN pg_catalog.jsonb_build_object(
    'scoreRowColumns', pg_catalog.to_jsonb(v_columns),
    'scoreRowValues', v_values,
    'physicalBoards', v_bundle->'physicalBoards'
  );
END;
$function$;

ALTER FUNCTION public.arena_score_inputs_publish_bundle_segment_columnar_json(text, int, int, text[], text[], int, int)
  OWNER TO postgres;
REVOKE ALL
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_columnar_json(text, int, int, text[], text[], int, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE
  ON FUNCTION public.arena_score_inputs_publish_bundle_segment_columnar_json(text, int, int, text[], text[], int, int)
  TO service_role;

CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_columnar_json(
  p_window text,
  p_per_platform_limit integer DEFAULT 1000,
  p_max_age_hours integer DEFAULT 48
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  -- The whole columnar bundle, one statement (score-bundle-segment@1).
  RETURN public.arena_score_inputs_publish_bundle_segment_columnar_json(
    p_window, p_per_platform_limit, p_max_age_hours, NULL, NULL, NULL, NULL
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- Segment plan: which platforms to read, how big each is, in which order.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_plan_json(
  p_window text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_window IS NULL OR p_window NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid score-input publish window: %', p_window
      USING ERRCODE = '22023';
  END IF;

  -- score-bundle-segment-plan@1. platforms: every active serving source's
  -- alias (a superset of the platforms the bundle's score rows and physical
  -- boards can carry; an alias with nothing to publish reads as an empty
  -- segment), sorted like the bundle sorts score rows. boardCounts: the
  -- actual_count of each of its sources' latest passed board of the window,
  -- only to size the segments: completeness is checked by the remainder read
  -- and by the publisher's parse, never by this plan.
  RETURN (
    WITH requested AS MATERIALIZED (
      SELECT CASE p_window
        WHEN '7D' THEN 7::pg_catalog.int2
        WHEN '30D' THEN 30::pg_catalog.int2
        WHEN '90D' THEN 90::pg_catalog.int2
      END AS timeframe
    ),
    served AS MATERIALIZED (
      SELECT
        source.id,
        COALESCE(
          NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
          source.slug
        ) AS platform
      FROM arena.sources AS source
      WHERE source.status = 'active'
        AND source.serving_mode = 'serving'
    ),
    latest_passed AS MATERIALIZED (
      SELECT DISTINCT ON (snapshot.source_id)
        snapshot.source_id,
        snapshot.actual_count
      FROM arena.leaderboard_snapshots AS snapshot
      JOIN served
        ON served.id = snapshot.source_id
      CROSS JOIN requested
      WHERE snapshot.count_check_passed
        AND snapshot.timeframe = requested.timeframe
      ORDER BY
        snapshot.source_id,
        snapshot.scraped_at DESC,
        snapshot.id DESC
    ),
    per_platform AS (
      SELECT
        served.platform,
        COALESCE(
          pg_catalog.jsonb_agg(latest.actual_count ORDER BY latest.source_id)
            FILTER (WHERE latest.source_id IS NOT NULL),
          '[]'::pg_catalog.jsonb
        ) AS board_counts
      FROM served
      LEFT JOIN latest_passed AS latest
        ON latest.source_id = served.id
      GROUP BY served.platform
    )
    SELECT pg_catalog.jsonb_build_object(
      'window', p_window,
      'snapshotNow', pg_catalog.to_char(
        pg_catalog.now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'transactionIsolation', pg_catalog.current_setting('transaction_isolation'),
      'transactionReadOnly', pg_catalog.current_setting('transaction_read_only'),
      'platforms', COALESCE(
        (SELECT pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'platform', per_platform.platform,
                    'boardCounts', per_platform.board_counts
                  )
                  ORDER BY per_platform.platform
                )
           FROM per_platform),
        '[]'::pg_catalog.jsonb
      )
    )
  );
END;
$function$;

ALTER FUNCTION public.arena_score_inputs_publish_bundle_segment_plan_json(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_score_inputs_publish_bundle_segment_plan_json(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arena_score_inputs_publish_bundle_segment_plan_json(text)
  TO service_role;

DO $postflight$
DECLARE
  v_expected constant pg_catalog.jsonb := pg_catalog.jsonb_build_object(
    'arena.publication_score_rows_json(text,integer,integer)', '6fbc7f5b62b37f2e64fbd34254f96d820dbc4cd51e95c106c677a73b053c7e9e',
    'public.arena_score_inputs_publish_bundle_json(text,integer,integer)', 'd75728b8e97e5709cfbc29f57362b76eca53d30a209708b9ec9f80860efa0994',
    'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)', '76c037a1b78241b58c968997d2cfd8ade6748a45a96f1f842dcdf265972a3a50',
    'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)', '38eeb7e08b10679739f726bb5da2dab2e304e013a692dde638b75ac2a8ed0624',
    'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)', 'cbd9bf9f3b16e0ab9cc5cd1b53c8902f2708e7c7ce1b6acc7df46badb2892687',
    'public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer)', '6bf0be0ba3123585d478729e5ff2ae145093fe8e3a2e052f3922d34584c8128a',
    'public.arena_score_inputs_publish_bundle_segment_plan_json(text)', 'b2cb7e56404953632bf72a7fe2f6646f0ad7817f9b3e7f81a6128eb03703268a'
  );
  v_signature text;
  v_row pg_catalog.pg_proc%ROWTYPE;
  v_service boolean;
BEGIN
  FOR v_signature IN SELECT pg_catalog.jsonb_object_keys(v_expected) LOOP
    SELECT function_row.* INTO STRICT v_row
      FROM pg_catalog.pg_proc AS function_row
     WHERE function_row.oid = pg_catalog.to_regprocedure(v_signature);
    v_service := v_signature NOT LIKE 'arena.%';
    IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex')
         <> v_expected->>v_signature
       OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
       OR NOT v_row.prosecdef
       OR v_row.provolatile <> 's'
       OR v_row.proowner <> 'postgres'::pg_catalog.regrole
       OR pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE') IS DISTINCT FROM v_service THEN
      RAISE EXCEPTION '% did not take the reviewed score-bundle-segment@1 shape', v_signature;
    END IF;
  END LOOP;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
