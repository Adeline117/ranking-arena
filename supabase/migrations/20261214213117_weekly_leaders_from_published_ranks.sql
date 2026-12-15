-- Migration: 20261214213117_weekly_leaders_from_published_ranks.sql
--
-- WHY (#955 R-04): public.arena_weekly_leaders pooled the top 7D ROI across
-- every row of each source's latest raw leaderboard snapshot. Production
-- (12-15 05:3xZ, read-only): of the top 25 it returned, the first 7 carried
-- the clamped ROI 10000 / 9571 and none of them, nor 8 others, is on the
-- published 7D leaderboard (they are filtered by the scorer); the page
-- therefore crowned traders Arena itself does not rank.
--
-- FIX: the pool is the published 7D leaderboard (public.public_ranked_leaderboard:
-- sealed cohort, served sources, public eligibility), ordered by ROI. Same
-- signature, same JSON keys:
--   source / exchangeSlug / exchangeName / productType   from arena.sources/exchanges
--     (the published source name is matched to COALESCE(legacy_platform, slug));
--   exchangeTraderId = source_trader_id; nickname/avatars/traderKind from
--     arena.traders (published handle as fallback);
--   roi / winRate / pnl{value,currency} from the published row (same units as
--     the board headline: verified on mexc 84085439 / 85907331);
--   sourceRank = null (the published rank is Arena's, not the exchange's; the
--     page does not read it); asOf = the row's computed_at; derived as before;
--   bitmartWeekly unchanged.
-- The pool carries no bitget-bot clause of its own: bot rows are public only
-- when the published leaderboard admits them. nonLegacyCount keeps its clause.
-- Preflight pins the current body (sha256 72d31755…2cd2b8); owner and grants
-- are restated as they are.
-- Rollback: scripts/maintenance/rollbacks/20261214213117_weekly_leaders_from_published_ranks.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '1min';

DO $preflight$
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

  IF v_sha IS DISTINCT FROM '72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8' THEN
    RAISE EXCEPTION
      'weekly-leaders-from-published preflight: unexpected arena_weekly_leaders body %', v_sha;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_weekly_leaders(p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- weekly-leaders-published-pool@1: the pool is the published 7D leaderboard.
  WITH published AS MATERIALIZED (
    SELECT
      ranked.source AS public_source,
      ranked.source_trader_id,
      ranked.handle,
      ranked.avatar_url,
      ranked.trader_type,
      ranked.roi,
      ranked.pnl,
      ranked.pnl_currency,
      ranked.win_rate,
      ranked.computed_at,
      ranked.arena_score
    FROM public.public_ranked_leaderboard AS ranked
    WHERE ranked.season_id = '7D'
      AND ranked.roi IS NOT NULL
  ),
  pooled AS (
    SELECT
      published.roi,
      published.pnl,
      published.win_rate,
      COALESCE(published.pnl_currency, source_row.currency) AS currency,
      published.computed_at AS as_of,
      published.source_trader_id AS exchange_trader_id,
      COALESCE(trader.nickname, published.handle) AS nickname,
      COALESCE(
        trader.trader_kind,
        CASE WHEN published.trader_type = 'bot' THEN 'bot' ELSE 'human' END
      ) AS trader_kind,
      trader.avatar_url_mirror,
      COALESCE(trader.avatar_url_origin, published.avatar_url) AS avatar_url_origin,
      source_row.slug AS source,
      source_row.product_type,
      exchange_row.slug AS exchange_slug,
      exchange_row.name AS exchange_name,
      (7 = ANY(source_row.timeframes_derived)) AS derived,
      published.arena_score
    FROM published
    JOIN arena.sources AS source_row
      ON COALESCE(
           NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
           source_row.slug
         ) = published.public_source
    JOIN arena.exchanges AS exchange_row
      ON exchange_row.id = source_row.exchange_id
    LEFT JOIN arena.traders AS trader
      ON trader.source_id = source_row.id
     AND trader.exchange_trader_id = published.source_trader_id
    -- No bot-source clause here: the published leaderboard is the authority
    -- (bot rows reach it only once their publication is allowed).
    WHERE source_row.serving_mode <> 'legacy'
      AND source_row.status = 'active'
    ORDER BY
      published.roi DESC,
      published.arena_score DESC NULLS LAST,
      source_row.slug,
      published.source_trader_id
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
          'sourceRank', NULL::integer,
          'roi', roi,
          'pnl', CASE
            WHEN pnl IS NULL THEN NULL
            ELSE pg_catalog.jsonb_build_object(
              'value', pnl,
              'currency', currency
            )
          END,
          'winRate', win_rate,
          'derived', derived,
          'asOf', as_of
        )
        ORDER BY roi DESC, arena_score DESC NULLS LAST, source, exchange_trader_id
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

COMMIT;
