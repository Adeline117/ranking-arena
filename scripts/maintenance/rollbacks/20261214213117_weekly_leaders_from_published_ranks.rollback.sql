-- Rollback of 20261214213117_weekly_leaders_from_published_ranks.sql.
-- Restores, verbatim, the arena_weekly_leaders body it replaced (prosrc
-- sha256 72d31755…2cd2b8: the pool is every row of each source's latest raw
-- 7D snapshot). Refuses when the current body is neither this migration's
-- (84339665…270fbf) nor the restored one; a second run is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '1min';

DO $guard$
DECLARE
  v_sha text;
BEGIN
  SELECT pg_catalog.encode(
           pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')),
           'hex'
         )
  INTO v_sha
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = 'public.arena_weekly_leaders(integer)'::pg_catalog.regprocedure;

  IF v_sha NOT IN (
    '843396659c7577bd08cb23ca3ff3e0c1dc34c25d99397c8d556e54d573270fbf',
    '72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8'
  ) THEN
    RAISE EXCEPTION 'weekly-leaders rollback: unexpected arena_weekly_leaders body %', v_sha;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.arena_weekly_leaders(p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH sealed AS MATERIALIZED (
    SELECT sealed_source.filter_source, sealed_source.source_as_of
    FROM arena.public_sealed_rank_sources() AS sealed_source
    WHERE sealed_source.season_id = '7D'
  ),
  latest AS (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id,
      snapshot.source_id,
      snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.sources AS source_row
      ON source_row.id = snapshot.source_id
    -- public-snapshot-reader-sealed-freshness@1
    JOIN sealed
      ON sealed.filter_source = COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      )
    WHERE snapshot.timeframe = 7
      AND snapshot.count_check_passed
      AND snapshot.actual_count > 0
      AND snapshot.scraped_at <= sealed.source_as_of
      AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
      AND source_row.serving_mode <> 'legacy'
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
    ORDER BY snapshot.source_id, snapshot.scraped_at DESC
  ),
  pooled AS (
    SELECT
      entry.headline_roi,
      entry.headline_pnl,
      entry.headline_win_rate,
      entry.rank,
      COALESCE(entry.currency, source_row.currency) AS currency,
      latest.scraped_at AS as_of,
      trader.exchange_trader_id,
      trader.nickname,
      trader.trader_kind,
      trader.avatar_url_mirror,
      trader.avatar_url_origin,
      source_row.slug AS source,
      source_row.product_type,
      exchange_row.slug AS exchange_slug,
      exchange_row.name AS exchange_name,
      (7 = ANY(source_row.timeframes_derived)) AS derived
    FROM latest
    JOIN arena.leaderboard_entries AS entry
      ON entry.snapshot_id = latest.id
    JOIN arena.traders AS trader
      ON trader.id = entry.trader_id
    JOIN arena.sources AS source_row
      ON source_row.id = latest.source_id
    JOIN arena.exchanges AS exchange_row
      ON exchange_row.id = source_row.exchange_id
    WHERE entry.headline_roi IS NOT NULL
    ORDER BY entry.headline_roi DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  )
  SELECT pg_catalog.jsonb_build_object(
    'nonLegacyCount', (
      SELECT pg_catalog.count(*)
      FROM arena.sources AS source_row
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
    ),
    'rows', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source', source,
          'exchangeSlug', exchange_slug,
          'exchangeName', exchange_name,
          'productType', product_type,
          'exchangeTraderId', exchange_trader_id,
          'nickname', nickname,
          'traderKind', trader_kind,
          'avatarMirrorUrl', avatar_url_mirror,
          'avatarOriginUrl', avatar_url_origin,
          'sourceRank', rank,
          'roi', headline_roi,
          'pnl', CASE
            WHEN headline_pnl IS NULL THEN NULL
            ELSE pg_catalog.jsonb_build_object(
              'value', headline_pnl,
              'currency', currency
            )
          END,
          'winRate', headline_win_rate,
          'derived', derived,
          'asOf', as_of
        )
        ORDER BY headline_roi DESC
      )
      FROM pooled
    ), '[]'::pg_catalog.jsonb),
    'bitmartWeekly', (
      SELECT source_row.meta->'weekly_arena_latest'
      FROM arena.sources AS source_row
      WHERE source_row.slug = 'bitmart_futures'
        AND (source_row.meta->>'weekly_arena_surface')::boolean IS TRUE
    )
  );
$function$;

ALTER FUNCTION public.arena_weekly_leaders(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_weekly_leaders(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_weekly_leaders(integer)
  TO anon, authenticated, service_role;

DO $postcondition$
BEGIN
  IF (
    SELECT pg_catalog.encode(
             pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')),
             'hex'
           )
    FROM pg_catalog.pg_proc AS function_row
    WHERE function_row.oid = 'public.arena_weekly_leaders(integer)'::pg_catalog.regprocedure
  ) <> '72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8' THEN
    RAISE EXCEPTION 'weekly-leaders rollback: restored body hash mismatch';
  END IF;
END
$postcondition$;

COMMIT;
