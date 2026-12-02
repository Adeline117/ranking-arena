-- Migration: 20261130224628_leaderboard_ranks_pnl_currency.sql
-- Description: public.leaderboard_ranks gets a nullable pnl_currency column
--   and public.public_ranked_leaderboard exposes it as its last column (#802).
--
-- Why: the public view serves pnl without a unit, so the website hides every
--   ranking PnL (lib/data/serving/first-screen.ts) or, on the home board,
--   labels all of them "$" although sources settle in USDT, USDC, USDx or USD.
--   The scoring worker now writes, in the same row as the pnl it publishes,
--   the settlement currency it verified for that source
--   (lib/rankings/publication/pnl-settlement-currency.ts): the reviewed metric
--   contract's PnL currency, the fixture-backed settlement evidence and the
--   row's registry currency must all agree. Anything else is written NULL and
--   the website keeps showing the PnL as unknown.
--
-- What changes:
--   * public.leaderboard_ranks: ADD COLUMN pnl_currency text, NULL, no
--     default, no constraint (catalog-only on PostgreSQL 17, the same shape as
--     20261129122802 win_rate_basis). NULL = currency not verified (every row
--     today, and every row a scoring worker without this change writes).
--   * public.public_ranked_leaderboard: the current view with
--     rank_row.pnl_currency appended as its last column. Two current views are
--     accepted, because #728 (20261130114329_usdx_rank_board_columns) is
--     reviewed in parallel:
--       - the 38-column 20261129122802 view            -> 39 columns;
--       - the 39-column 20261130114329 view (rank_board) -> 40 columns.
--     CREATE OR REPLACE VIEW keeps the existing columns, their order, the
--     options (security_barrier, security_invoker = false), owner, grants and
--     dependents.
--   No function, trigger, constraint, index or policy changes; no row is
--   written, so no fence advances and the serving heads keep serving. No table
--   the ingest worker startup gate pins (attempt-bound-capture-readiness.ts) is
--   touched.
--
-- Static SQL only: every accepted and installed view text is written out
--   below (with and without rank_board), so migration-sql-safety-check can
--   review it; the rank_board variants are inside IF branches and are only
--   parsed when that column exists.
--
-- Safety: refuses unless the view is exactly one of the two accepted views or
--   this migration's view on top of it (replay), compared as deparsed by the
--   same server, with the expected columns, options and owner; and unless
--   pnl_currency is absent or already the reviewed nullable text column without
--   default (replay). lock_timeout 3 s: ADD COLUMN takes a brief ACCESS
--   EXCLUSIVE lock on leaderboard_ranks and its partitions and fails rather
--   than queue behind a running season publication. Retry outside one.
--
-- Order: apply BEFORE the scoring worker and website release that write and
--   select pnl_currency (both name the column). If #728's 20261130114329 is
--   applied, apply it first: its preflight accepts only the 38-column view.
-- Rollback: scripts/maintenance/rollbacks/20261130224628_leaderboard_ranks_pnl_currency.rollback.sql
-- POSTDEPLOY order slot, but must precede the worker/website release above.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The 38 columns of the 20261129122802 view, then #728's and this column.
CREATE FUNCTION pg_temp.prl_20261130224628_columns(
  p_rank_board boolean,
  p_pnl_currency boolean
) RETURNS pg_catalog.text[]
LANGUAGE sql IMMUTABLE AS $columns$
SELECT ARRAY[
  'id', 'season_id', 'source', 'source_type', 'source_trader_id', 'rank',
  'arena_score', 'arena_score_v3', 'arena_score_v4', 'roi', 'pnl', 'win_rate',
  'max_drawdown', 'followers', 'copiers', 'trades_count', 'handle', 'avatar_url',
  'computed_at', 'profitability_score', 'risk_control_score', 'execution_score',
  'score_completeness', 'trading_style', 'avg_holding_hours', 'style_confidence',
  'sharpe_ratio', 'sortino_ratio', 'profit_factor', 'calmar_ratio', 'trader_type',
  'is_outlier', 'metrics_estimated', 'rank_change', 'is_new', 'idle_window',
  'mdd_contradiction', 'win_rate_basis'
]::pg_catalog.text[]
  || CASE WHEN p_rank_board THEN ARRAY['rank_board']::pg_catalog.text[]
          ELSE ARRAY[]::pg_catalog.text[] END
  || CASE WHEN p_pnl_currency THEN ARRAY['pnl_currency']::pg_catalog.text[]
          ELSE ARRAY[]::pg_catalog.text[] END
$columns$;

DO $preflight$
DECLARE
  v_column record;
  v_has_rank_board boolean;
  v_has_pnl_currency boolean;
  v_columns pg_catalog.text[];
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL THEN
    RAISE EXCEPTION 'public.leaderboard_ranks and public.public_ranked_leaderboard are required';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'rank_board'
       AND NOT attribute.attisdropped
  ) INTO v_has_rank_board;

  SELECT attribute.atttypid, attribute.atttypmod, attribute.attnotnull, attribute.atthasdef
    INTO v_column
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
     AND attribute.attname = 'pnl_currency'
     AND NOT attribute.attisdropped;
  v_has_pnl_currency := FOUND;
  IF v_has_pnl_currency AND (
       v_column.atttypid <> 'text'::pg_catalog.regtype
       OR v_column.atttypmod <> -1
       OR v_column.attnotnull
       OR v_column.atthasdef
     ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.pnl_currency exists with an unexpected shape; refusing';
  END IF;

  SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
    INTO v_columns
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
     AND attribute.attnum > 0
     AND NOT attribute.attisdropped;
  IF v_columns IS DISTINCT FROM pg_temp.prl_20261130224628_columns(v_has_rank_board, false)
     AND v_columns IS DISTINCT FROM pg_temp.prl_20261130224628_columns(v_has_rank_board, true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has neither the accepted base columns nor this migration''s (rank_board present: %)',
      v_has_rank_board;
  END IF;

  IF v_has_rank_board THEN
    CREATE TEMPORARY VIEW expected_view_base_20261130224628 AS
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
      rank_row.win_rate_basis,
      rank_row.rank_board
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
  ELSE
    CREATE TEMPORARY VIEW expected_view_base_20261130224628 AS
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
  END IF;
  -- Without the column the view can only be the base view. With it (a
  -- replay), the view is compared after the column exists, below.
  IF NOT v_has_pnl_currency
     AND pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
         IS DISTINCT FROM pg_catalog.pg_get_viewdef(
           'pg_temp.expected_view_base_20261130224628'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the accepted base view (rank_board present: %); refusing to overwrite it',
      v_has_rank_board;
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

ALTER TABLE public.leaderboard_ranks ADD COLUMN IF NOT EXISTS pnl_currency text;

COMMENT ON COLUMN public.leaderboard_ranks.pnl_currency IS
  'Settlement currency of pnl (USDT, USDC, USDx or USD), written by the scoring worker together with pnl only when the source''s reviewed metric contract, its fixture-backed settlement evidence and the row''s registry currency agree (lib/rankings/publication/pnl-settlement-currency.ts). NULL = not verified: the website shows the PnL as unknown (#802).';

DO $install$
DECLARE
  v_has_rank_board boolean;
  v_definition text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'rank_board'
       AND NOT attribute.attisdropped
  ) INTO v_has_rank_board;

  IF v_has_rank_board THEN
    CREATE TEMPORARY VIEW expected_view_20261130224628 AS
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
      rank_row.win_rate_basis,
      rank_row.rank_board,
      rank_row.pnl_currency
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
  ELSE
    CREATE TEMPORARY VIEW expected_view_20261130224628 AS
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
      rank_row.win_rate_basis,
      rank_row.pnl_currency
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
  END IF;

  -- Exactly the base view, or this migration's view (replay): anything else
  -- someone changed is refused instead of being overwritten.
  v_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_base_20261130224628'::pg_catalog.regclass)
     AND v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_20261130224628'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is neither the accepted base view nor this migration''s; refusing to overwrite it';
  END IF;

  -- The base view; only pnl_currency is appended.
  IF v_has_rank_board THEN
    CREATE OR REPLACE VIEW public.public_ranked_leaderboard
      WITH (security_barrier = true, security_invoker = false) AS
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
      rank_row.win_rate_basis,
      rank_row.rank_board,
      rank_row.pnl_currency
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
  ELSE
    CREATE OR REPLACE VIEW public.public_ranked_leaderboard
      WITH (security_barrier = true, security_invoker = false) AS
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
      rank_row.win_rate_basis,
      rank_row.pnl_currency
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
  END IF;
  ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;
END
$install$;

DO $postflight$
DECLARE
  v_has_rank_board boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'rank_board'
       AND NOT attribute.attisdropped
  ) INTO v_has_rank_board;
  IF pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261130224628'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the reviewed view';
  END IF;
  IF (
       SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
     ) IS DISTINCT FROM pg_temp.prl_20261130224628_columns(v_has_rank_board, true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard columns are not the reviewed ones';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'pnl_currency'
       AND attribute.atttypid = 'text'::pg_catalog.regtype
       AND NOT attribute.attnotnull
       AND NOT attribute.atthasdef
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.pnl_currency did not take the reviewed shape';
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
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
