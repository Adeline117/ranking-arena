-- Rollback of 20261129221307_core_modules_board_backed_freshness.sql.
-- Restores public.arena_core_modules(text, text, integer) exactly as
-- 20261114101605 created it (a row whose as_of is older than 48 hours returns
-- NULL; body sha256 c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba).
-- Runs only when the function is currently the 20261129221307 definition
-- (body sha256 c87a26f5bf9e03b4e2817d93b954acf7c92f6ff1d96844f5f6053f1b88e3f795) or already the 20261114101605 one (second run, a
-- no-op replace); anything else is refused. Owner and ACL are kept by
-- CREATE OR REPLACE; owner and grants are checked afterwards.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_body_sha256 text;
BEGIN
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
    INTO v_body_sha256
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = pg_catalog.to_regprocedure('public.arena_core_modules(text,text,integer)')
     AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     AND p.prosecdef
     AND p.provolatile = 's'
     AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[];

  IF v_body_sha256 IS NULL OR v_body_sha256 NOT IN (
    'c87a26f5bf9e03b4e2817d93b954acf7c92f6ff1d96844f5f6053f1b88e3f795',  -- 20261129221307
    'c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba'   -- already rolled back
  ) THEN
    RAISE EXCEPTION
      'public.arena_core_modules is not the 20261129221307 definition (sha256 %); refusing',
      v_body_sha256;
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
      ) AS window_metrics_public
    FROM arena.traders AS trader
    JOIN arena.sources AS source_row
      ON source_row.id = trader.source_id
    JOIN arena.trader_stats AS stats
      ON stats.trader_id = trader.id
     AND stats.timeframe = p_timeframe
    WHERE source_row.slug = p_source
      AND trader.exchange_trader_id = p_trader
      -- public-snapshot-reader-sealed-profile@1
      AND stats.as_of > pg_catalog.statement_timestamp() - interval '48 hours'
  )
  SELECT pg_catalog.jsonb_build_object(
    'timeframe', resolved.timeframe,
    'asOf', resolved.as_of,
    'currency', resolved.currency,
    'stats', pg_catalog.jsonb_strip_nulls(
      pg_catalog.jsonb_build_object(
        -- bitget-bot-cumulative-public-reader-quarantine@1
        'roi', CASE
          WHEN NOT resolved.window_metrics_public OR resolved.roi IS NULL THEN NULL
          ELSE LEAST(
            10000,
            GREATEST(-10000, resolved.roi)
          )
        END,
        'pnl', CASE
          WHEN resolved.window_metrics_public THEN resolved.pnl
        END,
        'sharpe', CASE
          WHEN resolved.window_metrics_public THEN resolved.sharpe
        END,
        'mdd', CASE
          WHEN resolved.mdd >= 0
           AND resolved.mdd <= 100
           AND (
             resolved.window_metrics_public
             OR (resolved.is_bitget_bot AND resolved.timeframe = 30)
           )
          THEN resolved.mdd
        END,
        'win_rate', CASE
          WHEN resolved.window_metrics_public
           AND resolved.win_rate >= 0
           AND resolved.win_rate <= 100
          THEN resolved.win_rate
        END,
        'win_positions', CASE
          WHEN resolved.window_metrics_public THEN resolved.win_positions
        END,
        'total_positions', CASE
          WHEN resolved.window_metrics_public THEN resolved.total_positions
        END,
        'copier_pnl', CASE
          WHEN resolved.window_metrics_public THEN resolved.copier_pnl
        END,
        'copier_count', CASE
          WHEN resolved.window_metrics_public THEN resolved.copier_count
        END,
        'aum', CASE
          WHEN resolved.window_metrics_public THEN resolved.aum
        END,
        'volume', CASE
          WHEN resolved.window_metrics_public THEN resolved.volume
        END,
        'profit_share_rate', CASE
          WHEN resolved.window_metrics_public THEN resolved.profit_share_rate
        END,
        'holding_duration_avg', CASE
          WHEN resolved.window_metrics_public
           AND resolved.holding_duration_avg IS NOT NULL
          THEN pg_catalog.date_part(
            'epoch', resolved.holding_duration_avg
          ) / 3600
        END,
        'trading_preferences', CASE
          WHEN resolved.window_metrics_public
          THEN resolved.trading_preferences
        END
      )
    ),
    'extras', CASE
      WHEN resolved.window_metrics_public THEN resolved.extras
      ELSE '{}'::pg_catalog.jsonb
    END,
    'series', CASE
      WHEN NOT resolved.window_metrics_public THEN '{}'::pg_catalog.jsonb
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
     WHERE p.oid = v_fn
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
           = 'c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba'
       AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'public.arena_core_modules is not the 20261114101605 definition after the rollback';
  END IF;
  IF pg_catalog.has_function_privilege('public', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'public.arena_core_modules grants changed';
  END IF;
END
$postflight$;

COMMIT;
