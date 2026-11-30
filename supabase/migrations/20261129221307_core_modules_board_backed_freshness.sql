-- Migration: 20261129221307_core_modules_board_backed_freshness.sql
-- Description: public.arena_core_modules(text, text, integer) no longer drops
--   a trader of the currently served sealed leaderboard because
--   arena.trader_stats.as_of is older than 48 hours (issue #657).
--
-- Why: as_of is, by design, the age of the OLDEST headline value the row
--   still holds (lib/ingest/serving/headline-stats-sql.ts: a column this
--   board did not send but an earlier writer left behind keeps as_of at
--   LEAST(old, new)). A board that re-sends ROI and PnL every round therefore
--   does not advance it. Read-only on production, 2026-11-30: 2,921 of the
--   7,625 traders on the 90D public board (38 %) have as_of older than 48
--   hours, the oldest from 2026-07-16. The 48-hour as_of filter of
--   20261114101605 returns NULL for all of them. The publication reader
--   already stopped using as_of for this reason (20261120233328 /
--   20261128214042: "a board-attested value is as fresh as its board").
--
-- What changes: only the body of public.arena_core_modules.
--   * A row whose as_of is inside 48 hours is returned exactly as before
--     (every key, every value).
--   * A row whose as_of is older (or NULL) is now returned, reduced to what a
--     board attested, when BOTH hold (marker
--     core-modules-board-backed-freshness@1):
--       1. the trader has a row in public.public_ranked_leaderboard for this
--          timeframe's season: the currently served sealed publication, whose
--          source watermark is current (the view applies the sealed-source
--          48-hour rule of 20261124114140 and the row policy);
--       2. the row's board evidence (evidence_raw_object_id, 20261116205144)
--          is the RAW of a count-check-passed leaderboard snapshot of the
--          same source and timeframe scraped inside the last 48 hours. This
--          is the publication reader's rule: the values that board write
--          sent are as fresh as that board.
--     It then carries: asOf = that board's scraped_at; the metrics listed in
--     evidence_metrics (roi, pnl, win_rate, mdd, sharpe, copier_count,
--     total_positions; the table trigger strips a listed metric as soon as
--     another writer changes it); from extras only merged_portfolio_count
--     (how the board ranked the row, re-sent by every board write of a
--     merging source) and the evidence-listed sortino / calmar / volatility.
--     Every other column (aum, volume, copier_pnl, win_positions,
--     profit_share_rate, holding_duration_avg, trading_preferences, the rest
--     of extras) and the series have no time of their own other than as_of,
--     so for such a row they stay unpublished, as today.
--   * Everything else still returns NULL: a stale row of a trader who is not
--     on the served sealed board, of a source whose sealed watermark or
--     latest board is older than 48 hours, or without board evidence.
--   The Bitget-bot quarantine predicates are kept verbatim. Signature, return
--   type and JSON keys, LANGUAGE sql, STABLE, SECURITY DEFINER, search_path,
--   owner and grants are unchanged, so lib/supabase/database.types.ts and the
--   one reader (lib/data/serving/ranked-portfolio.ts) need no change.
--
-- Safety: refuses unless the function is exactly the 20261114101605
--   definition (body sha256 c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba) or this migration's own
--   (replay), with the expected attributes and grants, and unless the view
--   and the evidence columns it reads exist. Function body only: no table,
--   index, trigger or grant changes, and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts does not name this
--   function).
--
-- Replay note: 20261114101605 and 20261115013558 re-create this function
--   with the old rule; do not replay either after this one.
--
-- Rollback: scripts/maintenance/rollbacks/20261129221307_core_modules_board_backed_freshness.rollback.sql
--
-- POSTDEPLOY, after 20261114101605 (predeploy) and 20261127104836 (the view).
--   No application or worker release depends on it.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_fn regprocedure := pg_catalog.to_regprocedure('public.arena_core_modules(text,text,integer)');
  v_row record;
  v_body_sha256 text;
BEGIN
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'public.arena_core_modules(text,text,integer) is missing';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
      FROM pg_catalog.pg_attribute AS a
     WHERE NOT a.attisdropped
       AND (a.attrelid, a.attname::text) IN (
         (pg_catalog.to_regclass('public.public_ranked_leaderboard'), 'season_id'),
         (pg_catalog.to_regclass('public.public_ranked_leaderboard'), 'source'),
         (pg_catalog.to_regclass('public.public_ranked_leaderboard'), 'source_trader_id'),
         (pg_catalog.to_regclass('arena.trader_stats'), 'evidence_raw_object_id'),
         (pg_catalog.to_regclass('arena.trader_stats'), 'evidence_metrics'),
         (pg_catalog.to_regclass('arena.leaderboard_snapshots'), 'raw_object_id'),
         (pg_catalog.to_regclass('arena.leaderboard_snapshots'), 'count_check_passed'),
         (pg_catalog.to_regclass('arena.leaderboard_snapshots'), 'scraped_at')
       )
  ) <> 8 THEN
    RAISE EXCEPTION 'the sealed public leaderboard view or the board evidence columns are missing; refusing';
  END IF;

  SELECT p.prosrc, p.proconfig, p.prokind, p.provolatile, p.prosecdef,
         p.proisstrict, p.proretset, p.pronargdefaults, p.proargnames,
         p.prosqlbody IS NOT NULL AS standard_body,
         p.prorettype::regtype::text AS rettype,
         pg_catalog.pg_get_userbyid(p.proowner) AS owner,
         l.lanname
    INTO v_row
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
   WHERE p.oid = v_fn;

  IF v_row.owner <> 'postgres'
     OR v_row.lanname <> 'sql'
     OR v_row.prokind <> 'f'
     OR v_row.provolatile <> 's'
     OR NOT v_row.prosecdef
     OR v_row.proisstrict
     OR v_row.proretset
     OR v_row.pronargdefaults <> 0
     OR v_row.standard_body
     OR v_row.rettype <> 'jsonb'
     OR v_row.proargnames IS DISTINCT FROM ARRAY['p_source', 'p_trader', 'p_timeframe']::text[]
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[] THEN
    RAISE EXCEPTION 'public.arena_core_modules has unexpected attributes; refusing';
  END IF;

  v_body_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_body_sha256 NOT IN (
    'c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba',  -- 20261114101605
    'c87a26f5bf9e03b4e2817d93b954acf7c92f6ff1d96844f5f6053f1b88e3f795'   -- this migration (replay)
  ) THEN
    RAISE EXCEPTION
      'public.arena_core_modules body (sha256 %) is neither the 20261114101605 definition nor this migration''s; refusing',
      v_body_sha256;
  END IF;

  IF pg_catalog.has_function_privilege('public', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'public.arena_core_modules grants are unexpected; refusing';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_core_modules(
  p_source text,
  p_trader text,
  p_timeframe integer
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  WITH resolved AS (
    SELECT
      stats.*,
      (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      ) AS is_bitget_bot,
      (
        NOT (
          source_row.slug = ANY (
            ARRAY[
              'bitget_bots_futures',
              'bitget_bots_spot'
            ]::pg_catalog.text[]
          )
          OR source_row.adapter_slug = 'bitget_bots'
        )
        OR stats.timeframe = 0
        OR CASE
          WHEN pg_catalog.jsonb_typeof(
            stats.extras -> '_arena_profile_publication_epoch_ms'
          ) = 'number'
          THEN (
            stats.extras ->> '_arena_profile_publication_epoch_ms'
          )::pg_catalog.numeric >= 0
          ELSE false
        END
      ) AS window_metrics_public,
      -- Every value of the row is inside the freshness window.
      COALESCE(
        stats.as_of > pg_catalog.statement_timestamp() - interval '48 hours',
        false
      ) AS row_fresh,
      board.board_as_of
    FROM arena.traders AS trader
    JOIN arena.sources AS source_row
      ON source_row.id = trader.source_id
    JOIN arena.trader_stats AS stats
      ON stats.trader_id = trader.id
     AND stats.timeframe = p_timeframe
    -- core-modules-board-backed-freshness@1
    -- as_of is the row's OLDEST surviving headline value, not the age of what
    -- the board keeps re-sending. For a row outside the window: the trader is
    -- on the currently served sealed board, and the row's board evidence is a
    -- passed board of this source and timeframe scraped inside the window.
    -- The values that board write attested are as fresh as that board.
    LEFT JOIN LATERAL (
      SELECT snapshot.scraped_at AS board_as_of
      FROM public.public_ranked_leaderboard AS ranked
      JOIN arena.leaderboard_snapshots AS snapshot
        ON snapshot.source_id = trader.source_id
       AND snapshot.timeframe = stats.timeframe
       AND snapshot.raw_object_id = stats.evidence_raw_object_id
       AND snapshot.count_check_passed
       AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
      WHERE NOT COALESCE(
              stats.as_of > pg_catalog.statement_timestamp() - interval '48 hours',
              false
            )
        AND ranked.season_id = stats.timeframe::pg_catalog.text || 'D'
        AND ranked.source = COALESCE(
          NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
          source_row.slug
        )
        AND ranked.source_trader_id = trader.exchange_trader_id
      ORDER BY snapshot.scraped_at DESC
      LIMIT 1
    ) AS board ON true
    WHERE source_row.slug = p_source
      AND trader.exchange_trader_id = p_trader
      -- public-snapshot-reader-sealed-profile@1
      AND (
        stats.as_of > pg_catalog.statement_timestamp() - interval '48 hours'
        OR board.board_as_of IS NOT NULL
      )
  )
  SELECT pg_catalog.jsonb_build_object(
    'timeframe', resolved.timeframe,
    'asOf', CASE
      WHEN resolved.row_fresh THEN resolved.as_of
      ELSE resolved.board_as_of
    END,
    'currency', resolved.currency,
    'stats', pg_catalog.jsonb_strip_nulls(
      pg_catalog.jsonb_build_object(
        -- bitget-bot-cumulative-public-reader-quarantine@1
        'roi', CASE
          WHEN NOT resolved.window_metrics_public OR resolved.roi IS NULL THEN NULL
          WHEN resolved.row_fresh OR 'roi' = ANY (resolved.evidence_metrics)
          THEN LEAST(
            10000,
            GREATEST(-10000, resolved.roi)
          )
        END,
        'pnl', CASE
          WHEN resolved.window_metrics_public
           AND (resolved.row_fresh OR 'pnl' = ANY (resolved.evidence_metrics))
          THEN resolved.pnl
        END,
        'sharpe', CASE
          WHEN resolved.window_metrics_public
           AND (resolved.row_fresh OR 'sharpe' = ANY (resolved.evidence_metrics))
          THEN resolved.sharpe
        END,
        'mdd', CASE
          WHEN resolved.mdd >= 0
           AND resolved.mdd <= 100
           AND (
             resolved.window_metrics_public
             OR (resolved.is_bitget_bot AND resolved.timeframe = 30)
           )
           AND (resolved.row_fresh OR 'mdd' = ANY (resolved.evidence_metrics))
          THEN resolved.mdd
        END,
        'win_rate', CASE
          WHEN resolved.window_metrics_public
           AND resolved.win_rate >= 0
           AND resolved.win_rate <= 100
           AND (resolved.row_fresh OR 'win_rate' = ANY (resolved.evidence_metrics))
          THEN resolved.win_rate
        END,
        'win_positions', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.win_positions
        END,
        'total_positions', CASE
          WHEN resolved.window_metrics_public
           AND (resolved.row_fresh OR 'total_positions' = ANY (resolved.evidence_metrics))
          THEN resolved.total_positions
        END,
        'copier_pnl', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.copier_pnl
        END,
        'copier_count', CASE
          WHEN resolved.window_metrics_public
           AND (resolved.row_fresh OR 'copier_count' = ANY (resolved.evidence_metrics))
          THEN resolved.copier_count
        END,
        'aum', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.aum
        END,
        'volume', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.volume
        END,
        'profit_share_rate', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.profit_share_rate
        END,
        'holding_duration_avg', CASE
          WHEN resolved.window_metrics_public
           AND resolved.row_fresh
           AND resolved.holding_duration_avg IS NOT NULL
          THEN pg_catalog.date_part(
            'epoch', resolved.holding_duration_avg
          ) / 3600
        END,
        'trading_preferences', CASE
          WHEN resolved.window_metrics_public AND resolved.row_fresh
          THEN resolved.trading_preferences
        END
      )
    ),
    'extras', CASE
      WHEN NOT resolved.window_metrics_public THEN '{}'::pg_catalog.jsonb
      WHEN resolved.row_fresh THEN resolved.extras
      -- Board-written keys only: how the board ranked the row, and the
      -- ratios the board evidence lists.
      ELSE pg_catalog.jsonb_strip_nulls(
        pg_catalog.jsonb_build_object(
          'merged_portfolio_count', resolved.extras -> 'merged_portfolio_count',
          'sortino', CASE
            WHEN 'sortino' = ANY (resolved.evidence_metrics)
            THEN resolved.extras -> 'sortino'
          END,
          'calmar', CASE
            WHEN 'calmar' = ANY (resolved.evidence_metrics)
            THEN resolved.extras -> 'calmar'
          END,
          'volatility', CASE
            WHEN 'volatility' = ANY (resolved.evidence_metrics)
            THEN resolved.extras -> 'volatility'
          END
        )
      )
    END,
    'series', CASE
      WHEN NOT resolved.window_metrics_public OR NOT resolved.row_fresh
      THEN '{}'::pg_catalog.jsonb
      ELSE COALESCE((
        SELECT pg_catalog.jsonb_object_agg(series_by_metric.metric, series_by_metric.points)
        FROM (
          SELECT
            recent.metric,
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'ts', recent.ts,
                'value', recent.value
              )
              ORDER BY recent.ts
            ) AS points
          FROM (
            SELECT series.metric, series.ts, series.value
            FROM arena.trader_series AS series
            WHERE series.trader_id = resolved.trader_id
              AND series.timeframe = resolved.timeframe
            ORDER BY series.ts DESC
            LIMIT 1000
          ) AS recent
          GROUP BY recent.metric
        ) AS series_by_metric
      ), '{}'::pg_catalog.jsonb)
    END
  )
  FROM resolved;
$function$;

DO $postflight$
DECLARE
  v_fn regprocedure := pg_catalog.to_regprocedure('public.arena_core_modules(text,text,integer)');
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
     WHERE p.oid = v_fn
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
           = 'c87a26f5bf9e03b4e2817d93b954acf7c92f6ff1d96844f5f6053f1b88e3f795'
       AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
       AND l.lanname = 'sql'
       AND p.provolatile = 's'
       AND p.prosecdef
       AND NOT p.proisstrict
       AND p.prosqlbody IS NULL
       AND p.prorettype = 'jsonb'::regtype
       AND p.proargnames IS NOT DISTINCT FROM ARRAY['p_source', 'p_trader', 'p_timeframe']::text[]
       AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'public.arena_core_modules is not the expected definition after replace';
  END IF;

  -- CREATE OR REPLACE keeps owner and ACL; prove the grants are as before.
  IF pg_catalog.has_function_privilege('public', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'public.arena_core_modules grants changed';
  END IF;
END
$postflight$;

COMMIT;
