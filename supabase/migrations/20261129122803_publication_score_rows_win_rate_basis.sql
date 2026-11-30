-- Migration: 20261129122803_publication_score_rows_win_rate_basis.sql
-- Description: publication score rows @5 -> @6 carry win_rate_basis (#630).
--
-- Why: OKX reports win rate as the share of profitable DAYS. The ingest
--   parser keeps the native value and records the basis in
--   arena.trader_stats.extras.win_rate_basis (#637). The scoring worker builds
--   every public leaderboard row from arena.publication_score_rows_json, so the
--   basis has to travel in the score row to reach
--   public.leaderboard_ranks.win_rate_basis (20261129122802).
--
-- What changes: only the body of arena.publication_score_rows_json(text, int,
--   int), the exact @5 body of 20261128214042 plus one key per row:
--     win_rate_basis = trader_stats.extras->>'win_rate_basis' when it is a JSON
--     string matching ^[a-z][a-z0-9_]{0,63}$ AND the row's published win_rate
--     is not NULL; otherwise NULL.
--   Every other key, every value, the row set and the order are unchanged (the
--   PostgreSQL 17 proof compares @6 minus the new key with @5). The basis is a
--   label, not a score input: it is not in the arena-score-input-set@1 digest
--   (score-input-digest.ts), so sealed digests do not change. Signature,
--   LANGUAGE sql, STABLE, SECURITY DEFINER, search_path, owner and ACL (no
--   API role executes it) are unchanged. The two bundle RPCs that wrap it pass
--   the key through unchanged (the columnar one takes its columns from the
--   first row's keys).
--
-- Order: the scoring worker release that accepts the optional win_rate_basis
--   key (source-publication-evidence.ts, strict parse) and writes it
--   (publish-season.ts) must serve BEFORE this applies: the deployed publisher
--   refuses an unknown score-row key and would refuse every season. That
--   release writes the leaderboard_ranks column, so 20261129122802 precedes it.
--   Sequence: 20261129122802 -> worker + website release -> this file.
--
-- Safety: refuses unless the body is the reviewed @5 (sha256 9ea37785...7917)
--   or this migration's @6 (replay). Touches no table, trigger or constraint,
--   and nothing the ingest worker startup gate or 192134 guards.
--   lock_timeout 3 s.
-- Rollback: scripts/maintenance/rollbacks/20261129122803_publication_score_rows_win_rate_basis.rollback.sql
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  IF pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)') IS NULL
     OR pg_catalog.to_regclass('arena.trader_stats') IS NULL
     OR pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence') IS NULL THEN
    RAISE EXCEPTION 'publication score rows @5 (20261128214042) are required';
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)');
  IF v_sha256 NOT IN (
    -- @5, 20261128214042
    '9ea377853a00fb68b3fefee1be492fe54f90f1566ce4513c4a566e39aeaa7917',
    -- @6, this migration (replay)
    'f1194b36fe766af70f819231784e10e4e704ba09b72b6fc8c3dcd8538c5f27a1'
  ) THEN
    RAISE EXCEPTION 'publication_score_rows_json is not the reviewed @5 body (20261128214042): %',
      v_sha256;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Publication score rows @6.
-- ---------------------------------------------------------------------------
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
  -- publication-score-rows@6 (board headline + board- or profile-attested trader_stats;
  -- a board-attested value is as fresh as its board; a derived board's headline
  -- only when its entry evidence proves it; win_rate_basis labels a published
  -- win rate that is not per trade)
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
    WHERE (entry.rank IS NULL OR entry.rank <= p_per_platform_limit)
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

ALTER FUNCTION arena.publication_score_rows_json(text, int, int) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.publication_score_rows_json(text, int, int)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION arena.publication_score_rows_json(text, int, int) IS
  'Publication score rows: headline metrics from the bound board entry (a derived board''s only when its entry evidence proves them); a trader_stats value only when an attempt-bound write of that board RAW, or a complete fresh profile capture of the same source/trader/timeframe, attested it; unevidenced_metrics lists refused values; win_rate_basis labels a published win rate that is not per trade (trader_stats.extras, #630).';

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT function_row.* INTO STRICT v_row
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)');
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex')
       <> 'f1194b36fe766af70f819231784e10e4e704ba09b72b6fc8c3dcd8538c5f27a1'
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'arena.publication_score_rows_json did not take the reviewed @6 shape';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
