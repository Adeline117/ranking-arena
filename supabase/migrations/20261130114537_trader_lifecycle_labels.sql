-- Migration: 20261130114537_trader_lifecycle_labels.sql
-- Description: lifecycle label T1-T7 for every arena.traders identity, kept in
--   a separate small table and refreshed by bounded primary-key batches
--   (docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md §2.2, issue #736).
--
-- Labels, first match wins:
--   T1 user-linked   followed (follows, trader_follows), watch-listed,
--                    claimed (trader_claims, meta.claimed), linked
--                    (user_linked_traders) or alerted (trader_alerts)
--   T2 ranked        has a leaderboard_ranks row of the serving cohort, with a
--                    rank, in a season whose serving witness lists its source
--                    (arena.public_ranked_leaderboard_serving_sources)
--   T3 stale residue has a leaderboard_ranks row that is not served and was
--                    last computed more than 7 days ago (or never): what
--                    20261130113530 purges on the next publication
--   T7 source stopped the source is S4 (status <> 'active') or S5 (active but
--                    no registered attempt-bound capture contract,
--                    arena.leaderboard_capture_contract_registered)
--   T4 active        last_seen_at within 7 days (source still collected)
--   T5 recently gone last_seen_at 7-90 days ago
--   T6 dormant       last_seen_at more than 90 days ago
--   T7 is tested before T4-T6 because those three are defined as "source
--   still collected". The research counts in docs/data-plan-2026-11-30/02
--   used "no passed snapshot in 7 days" for the stopped class; this label uses
--   the source category instead (as the plan asks), so a source that is
--   active, registered but failing (okx_web3_solana, mexc today) lands in
--   T5/T6 by last_seen_at, and a source marked inactive while paused
--   (hyperliquid) lands in T7. Labels are soft: nothing is deleted or hidden
--   by this migration.
--
-- Storage: arena.trader_lifecycle (trader_id PK, lifecycle, changed_at) and a
--   one-row cursor arena.trader_lifecycle_refresh_state. Not a column of
--   arena.traders: every Tier-A publication upserts whole boards into
--   arena.traders and the table was tuned for HOT updates (20261128001008,
--   20261128022326); a daily label rewrite there would add dead tuples and
--   row-lock contention to the hottest write path. Neither new table has a
--   foreign key (an FK would add RI triggers on arena.traders), a trigger or a
--   reference to any table the worker startup gate pins
--   (worker/src/ingest/attempt-bound-capture-readiness.ts). Identities are
--   never deleted (soft archive only); a label row whose trader is gone is
--   removed by the batch that covers its id.
--
-- Refresh: arena.refresh_trader_lifecycle_batch(batch_size, min_pass_hours)
--   classifies the next <= 5,000 traders after the cursor (primary-key range
--   scan), reads only small tables, the serving witness table and
--   leaderboard_ranks through its (season_id, source, source_trader_id)
--   unique key, and writes only rows whose label changed. It takes a
--   transaction advisory lock (a concurrent runner gets 'busy'), and starts a
--   new pass only when the last one completed more than min_pass_hours ago
--   ('fresh' otherwise). The caller sets statement_timeout per batch; the
--   ingest worker's maintenance step runs batches under a time budget.
--
-- Readers: public.arena_trader_lifecycle_lookup(jsonb) returns the labels of
--   up to 1,000 (source, source_trader_id) pairs, by serving name, for the
--   website's opt-in filter (service_role only). Workers read the table.
--
-- Release: POSTDEPLOY, independent. The worker step and the website filter
--   call nothing until to_regprocedure finds these functions; the filters are
--   off by default. Generated only; not applied to any environment.
--
-- Rollback: scripts/maintenance/rollbacks/20261130114537_trader_lifecycle_labels.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('arena.traders') IS NULL
     OR pg_catalog.to_regclass('arena.sources') IS NULL
     OR pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('arena.public_ranked_leaderboard_serving_sources') IS NULL
     OR pg_catalog.to_regclass('public.follows') IS NULL
     OR pg_catalog.to_regclass('public.trader_follows') IS NULL
     OR pg_catalog.to_regclass('public.trader_watchlist') IS NULL
     OR pg_catalog.to_regclass('public.trader_claims') IS NULL
     OR pg_catalog.to_regclass('public.user_linked_traders') IS NULL
     OR pg_catalog.to_regclass('public.trader_alerts') IS NULL
     OR pg_catalog.to_regprocedure(
          'arena.leaderboard_capture_contract_registered(integer,text)'
        ) IS NULL THEN
    RAISE EXCEPTION
      'trader lifecycle labels need arena.traders/sources, leaderboard_ranks, the serving witness table, the user-link tables and the capture-contract predicate';
  END IF;
  IF pg_catalog.to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'service_role must exist';
  END IF;
  IF pg_catalog.to_regclass('arena.trader_lifecycle') IS NOT NULL
     OR pg_catalog.to_regclass('arena.trader_lifecycle_refresh_state') IS NOT NULL THEN
    -- A replay must find exactly what this migration created.
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid = 'arena.trader_lifecycle'::pg_catalog.regclass
        AND attname = 'lifecycle' AND NOT attisdropped
    ) THEN
      RAISE EXCEPTION 'arena.trader_lifecycle exists with another shape';
    END IF;
  END IF;
END;
$preflight$;

CREATE TABLE IF NOT EXISTS arena.trader_lifecycle (
  trader_id bigint PRIMARY KEY,
  lifecycle text NOT NULL
    CONSTRAINT trader_lifecycle_label_check
    CHECK (lifecycle IN ('T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7')),
  changed_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS arena.trader_lifecycle_refresh_state (
  singleton boolean PRIMARY KEY DEFAULT true
    CONSTRAINT trader_lifecycle_refresh_state_singleton CHECK (singleton),
  cursor_trader_id bigint NOT NULL DEFAULT 0
    CONSTRAINT trader_lifecycle_refresh_state_cursor_check CHECK (cursor_trader_id >= 0),
  pass_started_at timestamptz,
  pass_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_completed_at timestamptz,
  last_pass_counts jsonb
);

INSERT INTO arena.trader_lifecycle_refresh_state (singleton) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

ALTER TABLE arena.trader_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE arena.trader_lifecycle_refresh_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE arena.trader_lifecycle, arena.trader_lifecycle_refresh_state
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE arena.trader_lifecycle, arena.trader_lifecycle_refresh_state
  TO service_role;

COMMENT ON TABLE arena.trader_lifecycle IS
  'trader-lifecycle@1: T1 user-linked, T2 ranked, T3 stale residue, T7 source stopped (S4/S5), T4 seen <7d, T5 7-90d, T6 >90d (first match wins). Written only by arena.refresh_trader_lifecycle_batch; no FK, no trigger.';

CREATE OR REPLACE FUNCTION arena.refresh_trader_lifecycle_batch(
  p_batch_size integer,
  p_min_pass_hours integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '3s'
AS $function$
DECLARE
  -- trader-lifecycle@1
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_state arena.trader_lifecycle_refresh_state%ROWTYPE;
  v_batch integer;
  v_first bigint;
  v_last bigint;
  v_processed integer;
  v_changed integer;
  v_removed integer;
  v_batch_counts jsonb;
  v_pass_counts jsonb;
  v_done boolean;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5000 THEN
    RAISE EXCEPTION 'lifecycle batch size must be 1..5000' USING ERRCODE = '22023';
  END IF;
  IF p_min_pass_hours IS NULL OR p_min_pass_hours < 0 OR p_min_pass_hours > 168 THEN
    RAISE EXCEPTION 'lifecycle minimum pass interval must be 0..168 hours'
      USING ERRCODE = '22023';
  END IF;
  v_batch := p_batch_size;

  IF NOT pg_catalog.pg_try_advisory_xact_lock(
       pg_catalog.hashtextextended('arena.trader_lifecycle', 0)
     ) THEN
    RETURN pg_catalog.jsonb_build_object('contract', 'trader-lifecycle@1', 'status', 'busy');
  END IF;

  SELECT * INTO STRICT v_state
  FROM arena.trader_lifecycle_refresh_state
  WHERE singleton
  FOR UPDATE;

  IF v_state.cursor_trader_id = 0 THEN
    IF v_state.last_completed_at IS NOT NULL
       AND v_state.last_completed_at
           > v_now - pg_catalog.make_interval(hours => p_min_pass_hours) THEN
      RETURN pg_catalog.jsonb_build_object(
        'contract', 'trader-lifecycle@1',
        'status', 'fresh',
        'last_completed_at', v_state.last_completed_at,
        'last_pass_counts', v_state.last_pass_counts
      );
    END IF;
    v_state.pass_started_at := v_now;
    v_state.pass_counts := '{}'::jsonb;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.trader_lifecycle_batch (
    trader_id bigint PRIMARY KEY,
    lifecycle text NOT NULL
  ) ON COMMIT DROP;
  DELETE FROM pg_temp.trader_lifecycle_batch;

  WITH batch AS MATERIALIZED (
    SELECT t.id, t.source_id, t.exchange_trader_id, t.last_seen_at, t.meta
    FROM arena.traders AS t
    WHERE t.id > v_state.cursor_trader_id
    ORDER BY t.id
    LIMIT v_batch
  ),
  source_class AS MATERIALIZED (
    SELECT
      s.id AS source_id,
      COALESCE(NULLIF(pg_catalog.btrim(s.meta->>'legacy_platform'), ''), s.slug) AS serving_name,
      (s.status IS DISTINCT FROM 'active'
        OR NOT arena.leaderboard_capture_contract_registered(s.id::integer, s.adapter_slug)
      ) AS stopped
    FROM arena.sources AS s
  ),
  -- Every user reference, keyed by (serving name or NULL when the table has
  -- no source, exchange trader id). These tables are small (tens of rows).
  user_links AS MATERIALIZED (
    SELECT NULL::text AS source, f.trader_id FROM public.follows AS f
    UNION SELECT tf.source, tf.trader_id FROM public.trader_follows AS tf
    UNION SELECT w.source, w.source_trader_id FROM public.trader_watchlist AS w
    UNION SELECT c.source, c.trader_id FROM public.trader_claims AS c
    UNION SELECT u.source, u.trader_id FROM public.user_linked_traders AS u
    UNION SELECT a.source, a.trader_id FROM public.trader_alerts AS a
  ),
  served AS MATERIALIZED (
    SELECT w.season_id, w.source, w.score_cohort_id
    FROM ONLY arena.public_ranked_leaderboard_serving_sources AS w
  ),
  keyed AS MATERIALIZED (
    SELECT b.id, b.exchange_trader_id, b.last_seen_at, b.meta,
           sc.serving_name, COALESCE(sc.stopped, true) AS stopped
    FROM batch AS b
    LEFT JOIN source_class AS sc ON sc.source_id = b.source_id
  )
  INSERT INTO pg_temp.trader_lifecycle_batch (trader_id, lifecycle)
  SELECT k.id,
    CASE
      WHEN (k.meta->>'claimed') = 'true'
        OR EXISTS (
          SELECT 1 FROM user_links AS l
          WHERE l.trader_id = k.exchange_trader_id
            AND (l.source IS NULL OR l.source = k.serving_name)
        ) THEN 'T1'
      WHEN EXISTS (
          SELECT 1
          FROM served AS s
          JOIN public.leaderboard_ranks AS r
            ON r.season_id = s.season_id
           AND r.source = s.source
           AND r.source_trader_id = k.exchange_trader_id
          WHERE s.source = k.serving_name
            AND r.rank_publication_id = s.score_cohort_id
            AND r.rank IS NOT NULL
        ) THEN 'T2'
      WHEN EXISTS (
          SELECT 1
          FROM public.leaderboard_ranks AS r
          WHERE r.season_id IN ('7D', '30D', '90D')
            AND r.source = k.serving_name
            AND r.source_trader_id = k.exchange_trader_id
            AND (r.computed_at IS NULL
                 OR r.computed_at < v_now - pg_catalog.make_interval(days => 7))
        ) THEN 'T3'
      WHEN k.stopped THEN 'T7'
      WHEN k.last_seen_at >= v_now - pg_catalog.make_interval(days => 7) THEN 'T4'
      WHEN k.last_seen_at >= v_now - pg_catalog.make_interval(days => 90) THEN 'T5'
      ELSE 'T6'
    END
  FROM keyed AS k;

  GET DIAGNOSTICS v_processed = ROW_COUNT;
  SELECT pg_catalog.min(trader_id), pg_catalog.max(trader_id)
  INTO v_first, v_last
  FROM pg_temp.trader_lifecycle_batch;
  v_done := v_processed < v_batch;

  INSERT INTO arena.trader_lifecycle AS current_row (trader_id, lifecycle, changed_at)
  SELECT b.trader_id, b.lifecycle, v_now
  FROM pg_temp.trader_lifecycle_batch AS b
  ON CONFLICT (trader_id) DO UPDATE
    SET lifecycle = EXCLUDED.lifecycle,
        changed_at = EXCLUDED.changed_at
    WHERE current_row.lifecycle IS DISTINCT FROM EXCLUDED.lifecycle;
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  -- Labels of identities that no longer exist in the covered id range (and,
  -- on the last batch, beyond it).
  DELETE FROM arena.trader_lifecycle AS l
  WHERE l.trader_id > v_state.cursor_trader_id
    AND (v_done OR l.trader_id <= v_last)
    AND NOT EXISTS (
      SELECT 1 FROM pg_temp.trader_lifecycle_batch AS b WHERE b.trader_id = l.trader_id
    );
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  SELECT COALESCE(pg_catalog.jsonb_object_agg(b.lifecycle, b.n), '{}'::jsonb)
  INTO v_batch_counts
  FROM (
    SELECT lifecycle, pg_catalog.count(*) AS n
    FROM pg_temp.trader_lifecycle_batch
    GROUP BY lifecycle
  ) AS b;

  SELECT COALESCE(pg_catalog.jsonb_object_agg(label,
           COALESCE((v_state.pass_counts->>label)::bigint, 0)
           + COALESCE((v_batch_counts->>label)::bigint, 0)), '{}'::jsonb)
  INTO v_pass_counts
  FROM pg_catalog.unnest(ARRAY['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']) AS label;

  IF v_done THEN
    UPDATE arena.trader_lifecycle_refresh_state
    SET cursor_trader_id = 0,
        pass_started_at = v_state.pass_started_at,
        pass_counts = '{}'::jsonb,
        last_completed_at = v_now,
        last_pass_counts = v_pass_counts
    WHERE singleton;
  ELSE
    UPDATE arena.trader_lifecycle_refresh_state
    SET cursor_trader_id = v_last,
        pass_started_at = v_state.pass_started_at,
        pass_counts = v_pass_counts
    WHERE singleton;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'trader-lifecycle@1',
    'status', CASE WHEN v_done THEN 'completed' ELSE 'progress' END,
    'processed', v_processed,
    'changed', v_changed,
    'removed', v_removed,
    'cursor', CASE WHEN v_done THEN 0 ELSE v_last END,
    'pass_counts', v_pass_counts
  );
END;
$function$;

ALTER FUNCTION arena.refresh_trader_lifecycle_batch(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.refresh_trader_lifecycle_batch(integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION arena.refresh_trader_lifecycle_batch(integer, integer)
  TO service_role;

-- Labels for up to 1,000 (serving name, source_trader_id) pairs; unknown or
-- not yet labelled identities are simply absent from the result.
CREATE OR REPLACE FUNCTION public.arena_trader_lifecycle_lookup(p_traders jsonb)
RETURNS TABLE (source text, source_trader_id text, lifecycle text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  -- trader-lifecycle@1
  IF p_traders IS NULL OR pg_catalog.jsonb_typeof(p_traders) <> 'array' THEN
    RAISE EXCEPTION 'p_traders must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_traders) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 traders per lifecycle lookup' USING ERRCODE = '54000';
  END IF;

  RETURN QUERY
  WITH wanted AS MATERIALIZED (
    SELECT DISTINCT item.value->>'source' AS source, item.value->>'source_trader_id' AS trader_id
    FROM pg_catalog.jsonb_array_elements(p_traders) AS item(value)
    WHERE pg_catalog.jsonb_typeof(item.value) = 'object'
      AND pg_catalog.jsonb_typeof(item.value->'source') = 'string'
      AND pg_catalog.jsonb_typeof(item.value->'source_trader_id') = 'string'
  )
  SELECT w.source, w.trader_id, l.lifecycle
  FROM wanted AS w
  JOIN arena.sources AS s
    ON COALESCE(NULLIF(pg_catalog.btrim(s.meta->>'legacy_platform'), ''), s.slug) = w.source
  JOIN arena.traders AS t
    ON t.source_id = s.id AND t.exchange_trader_id = w.trader_id
  JOIN arena.trader_lifecycle AS l
    ON l.trader_id = t.id;
END;
$function$;

ALTER FUNCTION public.arena_trader_lifecycle_lookup(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_trader_lifecycle_lookup(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_trader_lifecycle_lookup(jsonb) TO service_role;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid IN ('arena.trader_lifecycle'::pg_catalog.regclass,
                      'arena.trader_lifecycle_refresh_state'::pg_catalog.regclass)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE contype = 'f'
      AND conrelid IN ('arena.trader_lifecycle'::pg_catalog.regclass,
                       'arena.trader_lifecycle_refresh_state'::pg_catalog.regclass)
  ) THEN
    RAISE EXCEPTION 'lifecycle tables must have no trigger and no foreign key';
  END IF;
  IF pg_catalog.has_function_privilege('anon',
       'public.arena_trader_lifecycle_lookup(jsonb)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated',
       'arena.refresh_trader_lifecycle_batch(integer,integer)', 'EXECUTE')
     OR pg_catalog.has_table_privilege('anon', 'arena.trader_lifecycle', 'SELECT') THEN
    RAISE EXCEPTION 'lifecycle surfaces must be service_role only';
  END IF;
END;
$postflight$;

COMMIT;
