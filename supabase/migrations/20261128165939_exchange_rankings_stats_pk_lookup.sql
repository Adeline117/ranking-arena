-- Migration: 20261128165939_exchange_rankings_stats_pk_lookup.sql
-- Description: public.arena_exchange_rankings(integer) reads copier_pnl with
--   one primary-key lookup per board entry instead of a LEFT JOIN over the
--   whole timeframe of arena.trader_stats.
--
-- Why: the function is LANGUAGE sql with a SET clause, so it is never inlined
--   and always runs with a generic plan (p_timeframe unknown). For the
--   LEFT JOIN arena.trader_stats ON (trader_id, timeframe = p_timeframe) inside
--   the per-source CROSS JOIN LATERAL, that plan is a Hash Right Join whose
--   build side is a Bitmap Heap Scan of the whole timeframe through
--   idx_arena_trader_stats_tf_roi: about 233k rows, once per source (loops=16),
--   to match about 2.4k entries. Measured read-only on production
--   (2026-11-29 00:57Z, EXPLAIN on a generic-plan PREPARE): 4.8 s and 786k
--   buffers per call when quiet; pg_stat_statements shows 26.9 s and 710k
--   blocks per call on average under publication load. It powers
--   /rankings/exchanges (30 min revalidate).
--
-- What changes: only the body of public.arena_exchange_rankings(integer).
--   pg_catalog.sum(stats.copier_pnl) becomes
--   pg_catalog.sum((SELECT stats.copier_pnl FROM arena.trader_stats AS stats
--   WHERE stats.trader_id = trader.id AND stats.timeframe = p_timeframe)) and
--   the LEFT JOIN is removed. (trader_id, timeframe) is the primary key of
--   arena.trader_stats (checked below), so the join matched at most one row
--   per entry: every count, percentile and ratio sees the same rows as
--   before, and a missing row or a NULL copier_pnl contributes NULL to the
--   sum exactly as the LEFT JOIN did. The marker comment
--   exchange-rankings-stats-pk-lookup@1 is added next to it; every other byte
--   of the 20261113012028 body is kept, including the markers
--   public-snapshot-reader-sealed-freshness@1 (once) and
--   bitget-bot-cumulative-public-reader-quarantine@1 (twice). Signature,
--   return type, LANGUAGE sql, STABLE, SECURITY DEFINER, SET search_path,
--   owner and grants are unchanged (CREATE OR REPLACE keeps owner and ACL;
--   both are checked before and after). The output JSON is unchanged: the
--   PostgreSQL 17 proof compares old and new results on a fixture.
--
-- After it, this function no longer reads idx_arena_trader_stats_tf_roi. That
--   index is NOT dropped here; dropping it is a separate change.
--
-- Safety: refuses unless the function is exactly the 20261113012028 definition
--   (body sha256 52ede500...00b4, equal to the production definition read
--   2026-11-29) or this migration's own (replay, body sha256 cb73f6e5...b1e1),
--   with the expected attributes and ACL, and unless (trader_id, timeframe) is
--   still the primary key of arena.trader_stats. No table, index, trigger or
--   other function changes, and nothing the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts pins only arena.*
--   tables, columns and trigger/guard functions).
--
-- Replay note: the preflight of 20261113012028 only looks for the Bitget
--   marker, which this body keeps, so replaying 20261113012028 after this
--   migration would put the slow body back; do not replay it after this one.
--   20261115013558 pins the pre-20261113012028 bodies by sha256 and already
--   refuses after 20261113012028; that is unchanged.
--
-- Rollback: scripts/maintenance/rollbacks/20261128165939_exchange_rankings_stats_pk_lookup.rollback.sql
--
-- POSTDEPLOY. No application or worker release depends on it.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_fn regprocedure := pg_catalog.to_regprocedure('public.arena_exchange_rankings(integer)');
  v_row record;
  v_body_sha256 text;
BEGIN
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings(integer) is missing';
  END IF;
  IF pg_catalog.to_regclass('arena.trader_stats') IS NULL THEN
    RAISE EXCEPTION 'arena.trader_stats is missing';
  END IF;

  -- The rewrite preserves results only while (trader_id, timeframe) is
  -- unique in arena.trader_stats.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'arena.trader_stats'::regclass
       AND c.contype = 'p'
       AND pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (trader_id, timeframe)'
  ) THEN
    RAISE EXCEPTION 'arena.trader_stats primary key is not (trader_id, timeframe); refusing';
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
     OR v_row.proargnames IS DISTINCT FROM ARRAY['p_timeframe']::text[]
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[] THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings has unexpected attributes; refusing';
  END IF;

  v_body_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_body_sha256 NOT IN (
    '52ede5007062fc89e71614b4f307f84160b2ee93154239b197f2faccd91c00b4',  -- 20261113012028
    'cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1'   -- this migration (replay)
  ) THEN
    RAISE EXCEPTION
      'public.arena_exchange_rankings body (sha256 %) is neither the 20261113012028 definition nor this migration''s; refusing',
      v_body_sha256;
  END IF;

  IF pg_catalog.has_function_privilege('public', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings grants are unexpected; refusing';
  END IF;
END
$preflight$;

-- Owner and ACL as they are now; CREATE OR REPLACE must keep both.
CREATE TEMP TABLE exchange_rankings_acl_before_20261128165939
ON COMMIT DROP
AS
SELECT p.proowner, p.proacl::text AS acl
  FROM pg_catalog.pg_proc AS p
 WHERE p.oid = 'public.arena_exchange_rankings(integer)'::regprocedure;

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
              -- exchange-rankings-stats-pk-lookup@1: at most one trader_stats row
              -- per (trader_id, timeframe) primary key, looked up per entry.
              pg_catalog.sum((
                SELECT stats.copier_pnl
                FROM arena.trader_stats AS stats
                WHERE stats.trader_id = trader.id
                  AND stats.timeframe = p_timeframe
              )) AS copier_pnl,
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
  v_fn regprocedure := pg_catalog.to_regprocedure('public.arena_exchange_rankings(integer)');
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
     WHERE p.oid = v_fn
       AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex')
           = 'cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1'
       AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
       AND l.lanname = 'sql'
       AND p.provolatile = 's'
       AND p.prosecdef
       AND NOT p.proisstrict
       AND p.prosqlbody IS NULL
       AND p.prorettype = 'jsonb'::regtype
       AND p.proargnames IS NOT DISTINCT FROM ARRAY['p_timeframe']::text[]
       AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
       AND pg_catalog.strpos(p.prosrc, 'LEFT JOIN arena.trader_stats') = 0
       AND (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(
             p.prosrc, 'public-snapshot-reader-sealed-freshness@1', '')))
           / pg_catalog.length('public-snapshot-reader-sealed-freshness@1') = 1
       AND (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(
             p.prosrc, 'bitget-bot-cumulative-public-reader-quarantine@1', '')))
           / pg_catalog.length('bitget-bot-cumulative-public-reader-quarantine@1') = 2
       AND pg_catalog.strpos(p.prosrc, 'exchange-rankings-stats-pk-lookup@1') > 0
  ) THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings is not the expected definition after replace';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_temp.exchange_rankings_acl_before_20261128165939 AS before
        ON before.proowner = p.proowner
       AND before.acl IS NOT DISTINCT FROM p.proacl::text
     WHERE p.oid = v_fn
  ) THEN
    RAISE EXCEPTION 'public.arena_exchange_rankings owner or ACL changed';
  END IF;
END
$postflight$;

COMMIT;
