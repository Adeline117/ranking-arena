-- Rollback of 20261128165939_exchange_rankings_stats_pk_lookup.sql.
-- Restores public.arena_exchange_rankings(integer) exactly as 20261113012028
-- created it (the LEFT JOIN arena.trader_stats body, sha256 52ede500...00b4).
-- Runs only when the function is currently the 20261128165939 definition
-- (body sha256 cb73f6e5...b1e1) or already the 20261113012028 one (second run,
-- a no-op replace); anything else is refused. Owner and ACL are kept by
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
   WHERE p.oid = pg_catalog.to_regprocedure('public.arena_exchange_rankings(integer)')
     AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     AND p.prosecdef
     AND p.provolatile = 's'
     AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[];

  IF v_body_sha256 IS NULL OR v_body_sha256 NOT IN (
    'cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1',  -- 20261128165939
    '52ede5007062fc89e71614b4f307f84160b2ee93154239b197f2faccd91c00b4'   -- already rolled back
  ) THEN
    RAISE EXCEPTION
      'public.arena_exchange_rankings is not the 20261128165939 definition (sha256 %); refusing',
      v_body_sha256;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_exchange_rankings(
  p_timeframe integer
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'nonLegacyCount', (
      SELECT pg_catalog.count(*)
      FROM arena.sources AS source_count
      WHERE source_count.serving_mode <> 'legacy'
        AND source_count.status = 'active'
        -- bitget-bot-cumulative-public-reader-quarantine@1
        AND NOT (
          source_count.slug = ANY (
            ARRAY[
              'bitget_bots_futures',
              'bitget_bots_spot'
            ]::pg_catalog.text[]
          )
          OR source_count.adapter_slug = 'bitget_bots'
        )
    ),
    'timeframe', p_timeframe,
    'rows', CASE
      WHEN p_timeframe NOT IN (7, 30, 90) THEN '[]'::pg_catalog.jsonb
      ELSE COALESCE((
        SELECT pg_catalog.jsonb_agg(
          source_projection.row_object
          ORDER BY source_projection.ranked_traders DESC
        )
        FROM (
          SELECT
            pg_catalog.jsonb_build_object(
              'source', source_row.slug,
              'exchangeSlug', exchange_row.slug,
              'exchangeName', exchange_row.name,
              'productType', source_row.product_type,
              'currency', source_row.currency,
              'derived', p_timeframe = ANY(source_row.timeframes_derived),
              'asOf', aggregate_row.as_of,
              'rankedTraders', aggregate_row.ranked_traders,
              'medianRoi', aggregate_row.median_roi,
              'topDecileRoi', aggregate_row.top_decile_roi,
              'pctProfitable', aggregate_row.pct_profitable,
              'copierPnl', CASE
                WHEN aggregate_row.copier_pnl IS NULL THEN NULL
                ELSE pg_catalog.jsonb_build_object(
                  'value', aggregate_row.copier_pnl,
                  'currency', source_row.currency
                )
              END,
              'botShare', aggregate_row.bot_share
            ) AS row_object,
            aggregate_row.ranked_traders
          FROM arena.sources AS source_row
          JOIN arena.exchanges AS exchange_row
            ON exchange_row.id = source_row.exchange_id
          CROSS JOIN LATERAL (
            SELECT
              latest.scraped_at AS as_of,
              pg_catalog.count(*) AS ranked_traders,
              pg_catalog.percentile_cont(0.5) WITHIN GROUP (
                ORDER BY entry.headline_roi
              ) FILTER (
                WHERE entry.headline_roi IS NOT NULL
              ) AS median_roi,
              pg_catalog.percentile_cont(0.9) WITHIN GROUP (
                ORDER BY entry.headline_roi
              ) FILTER (
                WHERE entry.headline_roi IS NOT NULL
              ) AS top_decile_roi,
              CASE
                WHEN pg_catalog.count(entry.headline_roi) = 0 THEN NULL
                ELSE pg_catalog.round(
                  100.0 * pg_catalog.count(*) FILTER (
                    WHERE entry.headline_roi > 0
                  ) / pg_catalog.count(entry.headline_roi),
                  1
                )
              END AS pct_profitable,
              pg_catalog.sum(stats.copier_pnl) AS copier_pnl,
              pg_catalog.round(
                100.0 * pg_catalog.count(*) FILTER (
                  WHERE trader.trader_kind = 'bot'
                ) / pg_catalog.count(*),
                1
              ) AS bot_share
            FROM (
              SELECT snapshot.id, snapshot.scraped_at
              FROM arena.leaderboard_snapshots AS snapshot
              -- public-snapshot-reader-sealed-freshness@1
              JOIN arena.public_sealed_rank_sources() AS sealed
                ON sealed.season_id = (p_timeframe::text || 'D')
               AND sealed.filter_source = COALESCE(
                 NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
                 source_row.slug
               )
              WHERE snapshot.source_id = source_row.id
                AND snapshot.timeframe = p_timeframe
                AND snapshot.count_check_passed
                AND snapshot.actual_count > 0
                AND snapshot.scraped_at <= sealed.source_as_of
                AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
              ORDER BY snapshot.scraped_at DESC
              LIMIT 1
            ) AS latest
            JOIN arena.leaderboard_entries AS entry
              ON entry.snapshot_id = latest.id
            JOIN arena.traders AS trader
              ON trader.id = entry.trader_id
            LEFT JOIN arena.trader_stats AS stats
              ON stats.trader_id = trader.id
             AND stats.timeframe = p_timeframe
            GROUP BY latest.scraped_at
          ) AS aggregate_row
          WHERE source_row.serving_mode <> 'legacy'
            AND source_row.status = 'active'
            -- bitget-bot-cumulative-public-reader-quarantine@1
            AND NOT (
              source_row.slug = ANY (
                ARRAY[
                  'bitget_bots_futures',
                  'bitget_bots_spot'
                ]::pg_catalog.text[]
              )
              OR source_row.adapter_slug = 'bitget_bots'
            )
        ) AS source_projection
      ), '[]'::pg_catalog.jsonb)
    END
  );
$function$;

DO $postflight$
DECLARE
  v_fn regprocedure := 'public.arena_exchange_rankings(integer)'::regprocedure;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_fn
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
           = '52ede5007062fc89e71614b4f307f84160b2ee93154239b197f2faccd91c00b4'
       AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
       AND p.prosecdef
       AND p.provolatile = 's'
       AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
  ) THEN
    RAISE EXCEPTION 'rollback left public.arena_exchange_rankings in an unexpected state';
  END IF;

  -- CREATE OR REPLACE keeps owner and ACL; prove the grants are as before.
  IF pg_catalog.has_function_privilege('public', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings grants changed';
  END IF;
END
$postflight$;

COMMIT;
