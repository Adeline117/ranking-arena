-- Migration: 20261129122802_leaderboard_ranks_win_rate_basis.sql
-- Description: public.leaderboard_ranks gets a nullable win_rate_basis column
--   and public.public_ranked_leaderboard exposes it as its last column (#630).
--
-- Why: OKX reports win rate as the share of profitable DAYS, not of trades.
--   The ingest parser keeps the native value and records the basis in
--   arena.trader_stats.extras.win_rate_basis (#637). The website reads only
--   the public view, so the basis cannot reach the UI without a column that
--   the scoring worker writes in the same row as the win rate it qualifies.
--
-- What changes:
--   * public.leaderboard_ranks: ADD COLUMN win_rate_basis text, NULL, no
--     default, no constraint. On PostgreSQL 17 this is a catalog-only change
--     on the partitioned parent and its partitions (no rewrite, no scan).
--     NULL means per trade (every row today, and every row until the scoring
--     worker writes the column).
--   * public.public_ranked_leaderboard: the 20261127104836 view with
--     rank_row.win_rate_basis appended as column 38. CREATE OR REPLACE VIEW
--     keeps the 37 existing columns, their order, the options
--     (security_barrier, security_invoker = false), owner, grants and
--     dependents; nothing is removed or recreated.
--   No function, trigger, constraint, index or policy changes. The row policy
--   functions that take a public.leaderboard_ranks row read their fields by
--   name and are unaffected. No table the ingest worker startup gate pins
--   (attempt-bound-capture-readiness.ts) is touched.
--
-- Safety: refuses unless the view is exactly the 20261127104836 view or this
--   migration's view (replay), compared as deparsed by the same server, with
--   the expected columns and options; and unless win_rate_basis is absent or
--   already the reviewed nullable text column without default (replay).
--   lock_timeout 3 s: the ADD COLUMN needs a brief ACCESS EXCLUSIVE lock on
--   leaderboard_ranks and its partitions; it fails rather than queue behind a
--   running season publication. Retry outside a publication.
--
-- Order: apply BEFORE the scoring worker and website release that write and
--   select win_rate_basis (both reference the column by name). Before that
--   release the column stays NULL and nothing reads it.
--   20261129122803 (publication score rows carry the basis) follows the
--   worker release.
-- Rollback: scripts/maintenance/rollbacks/20261129122802_leaderboard_ranks_win_rate_basis.rollback.sql
-- POSTDEPLOY order slot, but must precede the worker/website release above.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The supported view states, deparsed by this server for an exact comparison
-- (session-local; gone at the end of the session).
CREATE TEMPORARY VIEW expected_view_20261127104836 AS
WITH observed AS MATERIALIZED (
  SELECT pg_catalog.statement_timestamp() AS observed_at
),
served_sources AS MATERIALIZED (
  SELECT served.season_id, served.source
  FROM observed
  CROSS JOIN LATERAL arena.public_ranked_leaderboard_served_sources(
    observed.observed_at
  ) AS served
)
SELECT
  rank_row.id,
  rank_row.season_id,
  rank_row.source,
  rank_row.source_type,
  rank_row.source_trader_id,
  rank_row.rank,
  rank_row.arena_score,
  rank_row.arena_score_v3,
  rank_row.arena_score_v4,
  rank_row.roi,
  rank_row.pnl,
  rank_row.win_rate,
  rank_row.max_drawdown,
  rank_row.followers,
  rank_row.copiers,
  rank_row.trades_count,
  rank_row.handle,
  rank_row.avatar_url,
  rank_row.computed_at,
  rank_row.profitability_score,
  rank_row.risk_control_score,
  rank_row.execution_score,
  rank_row.score_completeness,
  rank_row.trading_style,
  rank_row.avg_holding_hours,
  rank_row.style_confidence,
  rank_row.sharpe_ratio,
  rank_row.sortino_ratio,
  rank_row.profit_factor,
  rank_row.calmar_ratio,
  rank_row.trader_type,
  rank_row.is_outlier,
  rank_row.metrics_estimated,
  rank_row.rank_change,
  rank_row.is_new,
  COALESCE(
    (rank_row.score_factors -> 'idle_window') = 'true'::pg_catalog.jsonb,
    false
  ) AS idle_window,
  COALESCE(
    (rank_row.score_factors -> 'mdd_contradiction') = 'true'::pg_catalog.jsonb,
    false
  ) AS mdd_contradiction
FROM public.leaderboard_ranks AS rank_row
JOIN served_sources AS served
  ON served.season_id = rank_row.season_id
 AND served.source = rank_row.source
JOIN ONLY arena.public_ranked_leaderboard_serving_heads AS head
  ON head.season_id = rank_row.season_id
 AND head.score_cohort_id = rank_row.rank_publication_id
JOIN ONLY arena.public_ranked_leaderboard_serving_sources AS source_witness
  ON source_witness.season_id = rank_row.season_id
 AND source_witness.source = rank_row.source
 AND source_witness.score_cohort_id = rank_row.rank_publication_id
CROSS JOIN observed
WHERE rank_row.rank IS NOT NULL
  AND arena.leaderboard_rank_row_is_public_eligible_expr(
    rank_row,
    observed.observed_at
  );


DO $preflight$
DECLARE
  v_columns pg_catalog.text[];
  v_view_definition text;
  v_column record;
  v_has_column boolean;
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL THEN
    RAISE EXCEPTION 'public.leaderboard_ranks and public.public_ranked_leaderboard are required';
  END IF;

  SELECT attribute.atttypid, attribute.atttypmod, attribute.attnotnull, attribute.atthasdef
    INTO v_column
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
     AND attribute.attname = 'win_rate_basis'
     AND NOT attribute.attisdropped;
  v_has_column := FOUND;
  IF v_has_column AND (
       v_column.atttypid <> 'text'::pg_catalog.regtype
       OR v_column.atttypmod <> -1
       OR v_column.attnotnull
       OR v_column.atthasdef
     ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.win_rate_basis exists with an unexpected shape; refusing';
  END IF;

  SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
    INTO v_columns
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
     AND attribute.attnum > 0
     AND NOT attribute.attisdropped;
  IF v_columns IS DISTINCT FROM ARRAY[
      'id',
      'season_id',
      'source',
      'source_type',
      'source_trader_id',
      'rank',
      'arena_score',
      'arena_score_v3',
      'arena_score_v4',
      'roi',
      'pnl',
      'win_rate',
      'max_drawdown',
      'followers',
      'copiers',
      'trades_count',
      'handle',
      'avatar_url',
      'computed_at',
      'profitability_score',
      'risk_control_score',
      'execution_score',
      'score_completeness',
      'trading_style',
      'avg_holding_hours',
      'style_confidence',
      'sharpe_ratio',
      'sortino_ratio',
      'profit_factor',
      'calmar_ratio',
      'trader_type',
      'is_outlier',
      'metrics_estimated',
      'rank_change',
      'is_new',
      'idle_window',
      'mdd_contradiction'
    ]::pg_catalog.text[]
     AND v_columns IS DISTINCT FROM ARRAY[
      'id',
      'season_id',
      'source',
      'source_type',
      'source_trader_id',
      'rank',
      'arena_score',
      'arena_score_v3',
      'arena_score_v4',
      'roi',
      'pnl',
      'win_rate',
      'max_drawdown',
      'followers',
      'copiers',
      'trades_count',
      'handle',
      'avatar_url',
      'computed_at',
      'profitability_score',
      'risk_control_score',
      'execution_score',
      'score_completeness',
      'trading_style',
      'avg_holding_hours',
      'style_confidence',
      'sharpe_ratio',
      'sortino_ratio',
      'profit_factor',
      'calmar_ratio',
      'trader_type',
      'is_outlier',
      'metrics_estimated',
      'rank_change',
      'is_new',
      'idle_window',
      'mdd_contradiction',
      'win_rate_basis'
    ]::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has neither the 37-column 20261127104836 shape nor this migration''s';
  END IF;

  -- Without the column the view can only be the 104836 view. With it (a
  -- replay), the view is compared again after the column check below.
  v_view_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF NOT v_has_column
     AND v_view_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261127104836'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the 20261127104836 view; refusing to overwrite it';
  END IF;
  IF (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard options changed';
  END IF;
  IF (SELECT pg_catalog.pg_get_userbyid(relation.relowner) FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not owned by postgres';
  END IF;
END
$preflight$;

ALTER TABLE public.leaderboard_ranks ADD COLUMN IF NOT EXISTS win_rate_basis text;

CREATE TEMPORARY VIEW expected_view_20261129122802 AS
WITH observed AS MATERIALIZED (
  SELECT pg_catalog.statement_timestamp() AS observed_at
),
served_sources AS MATERIALIZED (
  SELECT served.season_id, served.source
  FROM observed
  CROSS JOIN LATERAL arena.public_ranked_leaderboard_served_sources(
    observed.observed_at
  ) AS served
)
SELECT
  rank_row.id,
  rank_row.season_id,
  rank_row.source,
  rank_row.source_type,
  rank_row.source_trader_id,
  rank_row.rank,
  rank_row.arena_score,
  rank_row.arena_score_v3,
  rank_row.arena_score_v4,
  rank_row.roi,
  rank_row.pnl,
  rank_row.win_rate,
  rank_row.max_drawdown,
  rank_row.followers,
  rank_row.copiers,
  rank_row.trades_count,
  rank_row.handle,
  rank_row.avatar_url,
  rank_row.computed_at,
  rank_row.profitability_score,
  rank_row.risk_control_score,
  rank_row.execution_score,
  rank_row.score_completeness,
  rank_row.trading_style,
  rank_row.avg_holding_hours,
  rank_row.style_confidence,
  rank_row.sharpe_ratio,
  rank_row.sortino_ratio,
  rank_row.profit_factor,
  rank_row.calmar_ratio,
  rank_row.trader_type,
  rank_row.is_outlier,
  rank_row.metrics_estimated,
  rank_row.rank_change,
  rank_row.is_new,
  COALESCE(
    (rank_row.score_factors -> 'idle_window') = 'true'::pg_catalog.jsonb,
    false
  ) AS idle_window,
  COALESCE(
    (rank_row.score_factors -> 'mdd_contradiction') = 'true'::pg_catalog.jsonb,
    false
  ) AS mdd_contradiction,
  rank_row.win_rate_basis
FROM public.leaderboard_ranks AS rank_row
JOIN served_sources AS served
  ON served.season_id = rank_row.season_id
 AND served.source = rank_row.source
JOIN ONLY arena.public_ranked_leaderboard_serving_heads AS head
  ON head.season_id = rank_row.season_id
 AND head.score_cohort_id = rank_row.rank_publication_id
JOIN ONLY arena.public_ranked_leaderboard_serving_sources AS source_witness
  ON source_witness.season_id = rank_row.season_id
 AND source_witness.source = rank_row.source
 AND source_witness.score_cohort_id = rank_row.rank_publication_id
CROSS JOIN observed
WHERE rank_row.rank IS NOT NULL
  AND arena.leaderboard_rank_row_is_public_eligible_expr(
    rank_row,
    observed.observed_at
  );


-- Exactly the 104836 view, or this migration's view (replay): anything else
-- someone changed is refused instead of being overwritten.
DO $view_preflight$
DECLARE
  v_view_definition text;
BEGIN
  v_view_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF v_view_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261127104836'::pg_catalog.regclass)
     AND v_view_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261129122802'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is neither the 20261127104836 view nor this migration''s; refusing to overwrite it';
  END IF;
END
$view_preflight$;

COMMENT ON COLUMN public.leaderboard_ranks.win_rate_basis IS
  'Basis of win_rate when it is not a per-trade rate, from arena.trader_stats.extras.win_rate_basis of the published row (profitable_days = share of profitable days, OKX). NULL = per trade, or no win rate. Written by the scoring worker together with win_rate (#630).';

-- The 20261127104836 view; only win_rate_basis is appended.
CREATE OR REPLACE VIEW public.public_ranked_leaderboard
WITH (security_barrier = true, security_invoker = false)
AS
WITH observed AS MATERIALIZED (
  SELECT pg_catalog.statement_timestamp() AS observed_at
),
served_sources AS MATERIALIZED (
  SELECT served.season_id, served.source
  FROM observed
  CROSS JOIN LATERAL arena.public_ranked_leaderboard_served_sources(
    observed.observed_at
  ) AS served
)
SELECT
  rank_row.id,
  rank_row.season_id,
  rank_row.source,
  rank_row.source_type,
  rank_row.source_trader_id,
  rank_row.rank,
  rank_row.arena_score,
  rank_row.arena_score_v3,
  rank_row.arena_score_v4,
  rank_row.roi,
  rank_row.pnl,
  rank_row.win_rate,
  rank_row.max_drawdown,
  rank_row.followers,
  rank_row.copiers,
  rank_row.trades_count,
  rank_row.handle,
  rank_row.avatar_url,
  rank_row.computed_at,
  rank_row.profitability_score,
  rank_row.risk_control_score,
  rank_row.execution_score,
  rank_row.score_completeness,
  rank_row.trading_style,
  rank_row.avg_holding_hours,
  rank_row.style_confidence,
  rank_row.sharpe_ratio,
  rank_row.sortino_ratio,
  rank_row.profit_factor,
  rank_row.calmar_ratio,
  rank_row.trader_type,
  rank_row.is_outlier,
  rank_row.metrics_estimated,
  rank_row.rank_change,
  rank_row.is_new,
  COALESCE(
    (rank_row.score_factors -> 'idle_window') = 'true'::pg_catalog.jsonb,
    false
  ) AS idle_window,
  COALESCE(
    (rank_row.score_factors -> 'mdd_contradiction') = 'true'::pg_catalog.jsonb,
    false
  ) AS mdd_contradiction,
  rank_row.win_rate_basis
FROM public.leaderboard_ranks AS rank_row
JOIN served_sources AS served
  ON served.season_id = rank_row.season_id
 AND served.source = rank_row.source
JOIN ONLY arena.public_ranked_leaderboard_serving_heads AS head
  ON head.season_id = rank_row.season_id
 AND head.score_cohort_id = rank_row.rank_publication_id
JOIN ONLY arena.public_ranked_leaderboard_serving_sources AS source_witness
  ON source_witness.season_id = rank_row.season_id
 AND source_witness.source = rank_row.source
 AND source_witness.score_cohort_id = rank_row.rank_publication_id
CROSS JOIN observed
WHERE rank_row.rank IS NOT NULL
  AND arena.leaderboard_rank_row_is_public_eligible_expr(
    rank_row,
    observed.observed_at
  );


ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;

DO $postflight$
BEGIN
  IF pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261129122802'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the reviewed view';
  END IF;
  IF (
       SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
     ) IS DISTINCT FROM ARRAY[
      'id',
      'season_id',
      'source',
      'source_type',
      'source_trader_id',
      'rank',
      'arena_score',
      'arena_score_v3',
      'arena_score_v4',
      'roi',
      'pnl',
      'win_rate',
      'max_drawdown',
      'followers',
      'copiers',
      'trades_count',
      'handle',
      'avatar_url',
      'computed_at',
      'profitability_score',
      'risk_control_score',
      'execution_score',
      'score_completeness',
      'trading_style',
      'avg_holding_hours',
      'style_confidence',
      'sharpe_ratio',
      'sortino_ratio',
      'profit_factor',
      'calmar_ratio',
      'trader_type',
      'is_outlier',
      'metrics_estimated',
      'rank_change',
      'is_new',
      'idle_window',
      'mdd_contradiction',
      'win_rate_basis'
    ]::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard columns are not the reviewed 38';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'win_rate_basis'
       AND attribute.atttypid = 'text'::pg_catalog.regtype
       AND NOT attribute.attnotnull
       AND NOT attribute.atthasdef
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.win_rate_basis did not take the reviewed shape';
  END IF;
  IF (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard options changed';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
