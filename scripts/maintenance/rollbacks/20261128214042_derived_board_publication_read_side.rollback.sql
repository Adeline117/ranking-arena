-- Rollback of 20261128214042_derived_board_publication_read_side.sql.
-- Restores, verbatim, the three bodies it replaced:
--   public.rank_publication_trust_evidence       (20261118144144, a2ab3a86)
--   public.record_leaderboard_rank_publication_evidence @3 (20261116210657, a30a9702)
--   arena.publication_score_rows_json @4          (20261120233328, d7fc97d6)
-- drops arena.rank_publication_native_trust_evidence, and drops the column
-- arena.leaderboard_rank_publication_source_evidence.derived_evidence_snapshot_ids
-- with its CHECK.
--
-- Refuses when a sealed publication already names a derived board in that
-- column: the seal is immutable audit evidence and the column is its derived
-- identity, so the owner must decide (roll back the worker instead; with no
-- derived evidence recorded the read side accepts nothing new). Refuses when
-- a replaced body is neither this migration's nor the restored one. A second
-- run, after the rollback, is a no-op. Deploy order in reverse: the publisher
-- release that accepts @4 also accepts @3, so it may stay.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $guard$
DECLARE
  v_expected record;
  v_sha256 text;
BEGIN
  FOR v_expected IN
    SELECT *
    FROM (VALUES
      ('public.rank_publication_trust_evidence(bigint[])',
       'ad2df353ebca6f13977c19a05ceabb923860112ec2ea3eee3fc46f8b2763fc33',
       'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5'),
      ('public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)',
       '34062daa356cb44eb9eb497c86abf671f858b3601b886881d6c38faf45c631b1',
       'a30a9702f61f60f206f441ba62379ae1701a45d3673219684e5c8606bcaf5c40'),
      ('arena.publication_score_rows_json(text,integer,integer)',
       '9ea377853a00fb68b3fefee1be492fe54f90f1566ce4513c4a566e39aeaa7917',
       'd7fc97d626c831e0eb3d3a1e5adf9354d37d89bfbcad300b9e147de9ea865b18')
    ) AS expected(signature, migrated, restored)
  LOOP
    SELECT pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
    INTO STRICT v_sha256
    FROM pg_catalog.pg_proc AS function_row
    WHERE function_row.oid = pg_catalog.to_regprocedure(v_expected.signature);
    IF v_sha256 NOT IN (v_expected.migrated, v_expected.restored) THEN
      RAISE EXCEPTION '% is neither the 20261128214042 body nor the one this restores: %',
        v_expected.signature, v_sha256;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid =
          'arena.leaderboard_rank_publication_source_evidence'::pg_catalog.regclass
      AND attribute.attname = 'derived_evidence_snapshot_ids'
      AND NOT attribute.attisdropped
  ) THEN
    EXECUTE 'SELECT pg_catalog.count(*) FROM arena.leaderboard_rank_publication_source_evidence
             WHERE pg_catalog.cardinality(derived_evidence_snapshot_ids) > 0'
    INTO v_sha256;
    IF v_sha256::bigint > 0 THEN
      RAISE EXCEPTION
        '% sealed publication evidence row(s) name derived boards; refusing to drop their derived identity',
        v_sha256;
    END IF;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint[])
RETURNS TABLE (
  snapshot_id bigint,
  trust_bound boolean,
  raw_object_id bigint,
  source_run_id text,
  manifest_raw_object_id bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT requested.id,
         -- rank-publication-trust-requires-run@1: an outcome alone is not
         -- enough. The board's own metric-trust run must still exist, and the
         -- board must not be inside trust evidence retention (a purge in
         -- progress, or a daily representative kept without its runs).
         bound.source_run_id IS NOT NULL
           AND EXISTS (
             SELECT 1
               FROM arena.metric_trust_runs AS run
              WHERE run.snapshot_id = snapshot.id
                AND run.source_run_id = bound.source_run_id
           )
           AND NOT EXISTS (
             SELECT 1
               FROM arena.trust_evidence_retention_purges AS purge
              WHERE purge.snapshot_id = snapshot.id
                AND (purge.state = 'in_progress' OR purge.disposition = 'runs_only')
           ),
         snapshot.raw_object_id,
         bound.source_run_id,
         bound.manifest_raw_object_id
  FROM (SELECT DISTINCT pg_catalog.unnest(p_snapshot_ids) AS id) AS requested
  LEFT JOIN arena.leaderboard_snapshots AS snapshot
    ON snapshot.id = requested.id
   AND snapshot.count_check_passed
  LEFT JOIN LATERAL (
    SELECT outcome.source_run_id, outcome.manifest_raw_object_id
    FROM arena.leaderboard_acquisition_outcomes AS outcome
    JOIN arena.leaderboard_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
    WHERE attempt.source_id = snapshot.source_id
      AND attempt.timeframe = snapshot.timeframe
      AND attempt.capture_contract IN (
        'arena.ingest.leaderboard-acquisition-manifest@3',
        'arena.ingest.leaderboard-acquisition-manifest@4'
      )
      AND outcome.source_run_id IS NOT NULL
      AND outcome.manifest_raw_object_id IS NOT NULL
      AND outcome.source_payload_raw_object_id = snapshot.raw_object_id
      -- Completeness mode: a complete outcome (reported total equal to the
      -- accepted rows), or an exhausted outcome whose recorded proof holds.
      AND (
        outcome.terminal_state = 'complete'
        OR arena.leaderboard_outcome_exhaustion_bound(outcome.attempt_seq)
      )
    ORDER BY outcome.attempt_seq DESC
    LIMIT 1
  ) AS bound ON true
  ORDER BY requested.id
$function$;

ALTER FUNCTION public.rank_publication_trust_evidence(bigint[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rank_publication_trust_evidence(bigint[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rank_publication_trust_evidence(bigint[]) TO service_role;

CREATE OR REPLACE FUNCTION public.record_leaderboard_rank_publication_evidence(
  p_season_id text,
  p_score_cohort_id uuid,
  p_source_publications jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_publication arena.leaderboard_rank_publications%ROWTYPE;
  v_item record;
  v_snapshot_ids bigint[];
  v_valid_count integer;
  v_raw_object_ids bigint[];
  v_run_ids text[];
  v_manifest_ids bigint[];
  v_bound_count integer;
  v_score_input_sha256 text;
  v_grades jsonb := '{}'::jsonb;
BEGIN
  -- leaderboard-rank-publication-evidence@3 (attempt-bound + score-input digest required)
  SELECT publication.*
  INTO v_publication
  FROM ONLY arena.leaderboard_rank_publications AS publication
  WHERE publication.id = p_score_cohort_id
    AND publication.season_id = p_season_id
    AND publication.xmin = pg_catalog.pg_current_xact_id()::pg_catalog.xid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence may be recorded only by the transaction that sealed the cohort'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_source_publications) IS DISTINCT FROM 'array'
     OR (
       SELECT pg_catalog.array_agg(item.value->>'source' ORDER BY item.value->>'source')
       FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
     ) IS DISTINCT FROM (
       SELECT pg_catalog.array_agg(proof.value->>'source' ORDER BY proof.value->>'source')
       FROM pg_catalog.jsonb_array_elements(v_publication.proofs) AS proof(value)
     ) THEN
    RAISE EXCEPTION 'evidence sources must equal the sealed publication sources'
      USING ERRCODE = '22023';
  END IF;

  FOR v_item IN
    SELECT item.value->>'source' AS source, item.value->'snapshot_ids' AS snapshot_ids,
           item.value->>'score_input_sha256' AS score_input_sha256
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.snapshot_ids) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_item.snapshot_ids) NOT BETWEEN 1 AND 64 THEN
      RAISE EXCEPTION 'evidence for % needs 1..64 snapshot ids', v_item.source
        USING ERRCODE = '22023';
    END IF;
    SELECT pg_catalog.array_agg(DISTINCT (id.value)::bigint ORDER BY (id.value)::bigint)
    INTO v_snapshot_ids
    FROM pg_catalog.jsonb_array_elements_text(v_item.snapshot_ids) AS id(value);

    SELECT pg_catalog.count(*)::integer
    INTO v_valid_count
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.sources AS source_row ON source_row.id = snapshot.source_id
    WHERE snapshot.id = ANY (v_snapshot_ids)
      AND snapshot.count_check_passed
      AND snapshot.timeframe = pg_catalog.rtrim(p_season_id, 'D')::smallint
      AND COALESCE(
            NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
            source_row.slug
          ) = v_item.source;
    IF v_valid_count <> pg_catalog.cardinality(v_snapshot_ids) THEN
      RAISE EXCEPTION 'evidence snapshots for % are not passed % boards of that source',
        v_item.source, p_season_id
        USING ERRCODE = '23514';
    END IF;

    SELECT pg_catalog.count(*) FILTER (WHERE evidence.trust_bound)::integer,
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.raw_object_id)
             FILTER (WHERE evidence.trust_bound), '{}'),
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.source_run_id)
             FILTER (WHERE evidence.trust_bound), '{}'),
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.manifest_raw_object_id)
             FILTER (WHERE evidence.trust_bound), '{}')
    INTO v_bound_count, v_raw_object_ids, v_run_ids, v_manifest_ids
    FROM public.rank_publication_trust_evidence(v_snapshot_ids) AS evidence;
    IF v_bound_count <> pg_catalog.cardinality(v_snapshot_ids) THEN
      RAISE EXCEPTION 'rank publication requires attempt-bound evidence: % has % of % boards bound',
        v_item.source, v_bound_count, pg_catalog.cardinality(v_snapshot_ids)
        USING ERRCODE = '23514';
    END IF;

    -- The canonical digest of the score-input rows the orchestrator scored for
    -- this source (lib/rankings/publication/score-input-digest.ts,
    -- arena-score-input-set@1), so the sealed scores can be recomputed from
    -- the evidence.
    v_score_input_sha256 := v_item.score_input_sha256;
    IF v_score_input_sha256 IS NULL OR v_score_input_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'evidence for % needs a lowercase sha256 score_input_sha256', v_item.source
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO arena.leaderboard_rank_publication_source_evidence (
      score_cohort_id, season_id, source, evidence_grade, snapshot_ids,
      raw_object_ids, source_run_ids, manifest_raw_object_ids, score_input_sha256
    ) VALUES (
      p_score_cohort_id, p_season_id, v_item.source, 'attempt_bound', v_snapshot_ids,
      v_raw_object_ids, v_run_ids, v_manifest_ids, v_score_input_sha256
    );
    v_grades := v_grades || pg_catalog.jsonb_build_object(v_item.source, 'attempt_bound');
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'leaderboard-rank-publication-evidence@3',
    'season_id', p_season_id,
    'score_cohort_id', p_score_cohort_id,
    'grades', v_grades
  );
END;
$function$;

ALTER FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  TO service_role;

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
  -- publication-score-rows@4 (board headline + board- or profile-attested trader_stats;
  -- a board-attested value is as fresh as its board)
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
      snapshot.raw_object_id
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
      CASE
        WHEN stats.evidence_raw_object_id IS NOT NULL
         AND stats.evidence_raw_object_id = latest.raw_object_id
         AND stats.evidence_source_run_id = ANY (run.source_run_ids)
          THEN stats.evidence_metrics
        ELSE ARRAY[]::pg_catalog.text[]
      END AS board_attested,
      COALESCE(profile.metrics, ARRAY[]::pg_catalog.text[]) AS profile_attested,
      profile.captured_at AS profile_captured_at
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
      CASE
        WHEN attested_row.headline_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000)
        WHEN 'roi' = ANY (attested_row.attested) AND attested_row.stats_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_roi, -10000), 10000)
        ELSE NULL::pg_catalog.numeric
      END AS roi_pct,
      COALESCE(
        attested_row.headline_pnl,
        CASE WHEN 'pnl' = ANY (attested_row.attested) THEN attested_row.stats_pnl END
      ) AS pnl_usd,
      CASE
        WHEN attested_row.headline_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100)
        WHEN 'win_rate' = ANY (attested_row.attested) AND attested_row.stats_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_win_rate, 0), 100)
        ELSE NULL::pg_catalog.numeric
      END AS win_rate,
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
          CASE WHEN attested_row.headline_roi IS NULL AND attested_row.stats_roi IS NOT NULL
                AND NOT ('roi' = ANY (attested_row.attested))
            THEN 'roi_pct' END,
          CASE WHEN attested_row.headline_pnl IS NULL AND attested_row.stats_pnl IS NOT NULL
                AND NOT ('pnl' = ANY (attested_row.attested))
            THEN 'pnl_usd' END,
          CASE WHEN attested_row.headline_win_rate IS NULL AND attested_row.stats_win_rate IS NOT NULL
                AND NOT ('win_rate' = ANY (attested_row.attested))
            THEN 'win_rate' END,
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
      -- profile-attested value is as old as its capture.
      LEAST(
        attested_row.board_scraped_at,
        CASE WHEN pg_catalog.cardinality(attested_row.profile_attested) > 0
          THEN attested_row.profile_captured_at END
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
  'Publication score rows: headline metrics from the bound board entry; a trader_stats value only when an attempt-bound write of that board RAW, or a complete fresh profile capture of the same source/trader/timeframe, attested it; unevidenced_metrics lists refused trader_stats values.';

DROP FUNCTION IF EXISTS arena.rank_publication_native_trust_evidence(bigint[]);

ALTER TABLE arena.leaderboard_rank_publication_source_evidence
  DROP CONSTRAINT IF EXISTS rank_publication_evidence_derived_snapshot_ids_shape;
ALTER TABLE arena.leaderboard_rank_publication_source_evidence
  DROP COLUMN IF EXISTS derived_evidence_snapshot_ids;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public.rank_publication_trust_evidence(bigint[])',
       'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5'),
      ('public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)',
       'a30a9702f61f60f206f441ba62379ae1701a45d3673219684e5c8606bcaf5c40'),
      ('arena.publication_score_rows_json(text,integer,integer)',
       'd7fc97d626c831e0eb3d3a1e5adf9354d37d89bfbcad300b9e147de9ea865b18')
    ) AS expected(signature, sha256)
    JOIN pg_catalog.pg_proc AS function_row
      ON function_row.oid = pg_catalog.to_regprocedure(expected.signature)
    WHERE pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
          <> expected.sha256
  ) OR pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])')
       IS NOT NULL THEN
    RAISE EXCEPTION 'the rollback did not restore the reviewed bodies';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
