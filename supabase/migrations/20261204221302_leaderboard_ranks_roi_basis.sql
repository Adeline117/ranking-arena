-- Migration: 20261204221302_leaderboard_ranks_roi_basis.sql
-- Description: public.leaderboard_ranks gets a nullable roi_basis column and
--   public.public_ranked_leaderboard exposes it as its last column (#1033).
--
-- Why: owner decision 2026-12-05 (#708, #958): gTrade is a pure DEX whose
--   boards publish PnL only, so Arena computes its ROI (window realized net
--   PnL / peak open collateral). A value Arena computed must be labelled as
--   such wherever it is shown. The website reads only the public view (the
--   public core projection is quarantined, so trader_stats.extras never
--   reaches a page), so the label cannot reach the UI without a column the
--   scoring worker writes in the same row as the ROI it qualifies. This is
--   the win_rate_basis path of 20261129122802 (#630), for ROI.
--
-- What the column means:
--   NULL = the ROI is the exchange's own figure, or there is no ROI (every
--   row today, and every row a scoring worker without this change writes).
--   A lower-case identifier = the ROI was computed by Arena on that basis.
--   The scoring worker writes it only when the source's board contract has no
--   ROI at all and its registered profile capture contract declares ROI as a
--   registered derivation (gtrade: 'peak_open_collateral_usd'); anything else
--   is written NULL, so an exchange-provided ROI is never labelled as derived.
--
-- What changes:
--   * public.leaderboard_ranks: ADD COLUMN roi_basis text, NULL, no default,
--     no constraint (catalog-only on PostgreSQL 17, the same shape as
--     20261129122802 win_rate_basis and 20261130224628 pnl_currency).
--   * public.public_ranked_leaderboard: the current 40-column view
--     (20261130224628 on top of 20261130114329) with rank_row.roi_basis
--     appended as column 41. CREATE OR REPLACE VIEW keeps the existing
--     columns, their order, the options (security_barrier,
--     security_invoker = false), owner, grants and dependents.
--   No function, trigger, constraint, index or policy changes; no row is
--   written, so no fence advances and the serving heads keep serving. No table
--   the ingest worker startup gate pins (attempt-bound-capture-readiness.ts) is
--   touched.
--
-- Static SQL only: the accepted and the installed view text are written out
--   below so migration-sql-safety-check can review them.
--
-- Safety: refuses unless the view is exactly the 40-column view or this
--   migration's view (replay), compared as deparsed by the same server, with
--   the expected columns, options and owner; and unless roi_basis is absent
--   or already the reviewed nullable text column without default (replay).
--   lock_timeout 3 s: ADD COLUMN takes a brief ACCESS EXCLUSIVE lock on
--   leaderboard_ranks and its partitions and fails rather than queue behind a
--   running season publication. Retry outside one.
--
-- Order: apply BEFORE the scoring worker and website release that write and
--   select roi_basis (both name the column). Before that release the column
--   stays NULL and nothing reads it. Requires 20261130114329 (rank_board) and
--   20261130224628 (pnl_currency).
-- Rollback: scripts/maintenance/rollbacks/20261204221302_leaderboard_ranks_roi_basis.rollback.sql
-- POSTDEPLOY order slot, but must precede the worker/website release above.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The 40 columns of the 20261130224628 view, then this column.
CREATE FUNCTION pg_temp.prl_20261204221302_columns(p_roi_basis boolean)
RETURNS pg_catalog.text[]
LANGUAGE sql IMMUTABLE AS $columns$
SELECT ARRAY[
  'id', 'season_id', 'source', 'source_type', 'source_trader_id', 'rank',
  'arena_score', 'arena_score_v3', 'arena_score_v4', 'roi', 'pnl', 'win_rate',
  'max_drawdown', 'followers', 'copiers', 'trades_count', 'handle', 'avatar_url',
  'computed_at', 'profitability_score', 'risk_control_score', 'execution_score',
  'score_completeness', 'trading_style', 'avg_holding_hours', 'style_confidence',
  'sharpe_ratio', 'sortino_ratio', 'profit_factor', 'calmar_ratio', 'trader_type',
  'is_outlier', 'metrics_estimated', 'rank_change', 'is_new', 'idle_window',
  'mdd_contradiction', 'win_rate_basis', 'rank_board', 'pnl_currency'
]::pg_catalog.text[]
  || CASE WHEN p_roi_basis THEN ARRAY['roi_basis']::pg_catalog.text[]
          ELSE ARRAY[]::pg_catalog.text[] END
$columns$;

DO $preflight$
DECLARE
  v_column record;
  v_has_roi_basis boolean;
  v_columns pg_catalog.text[];
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL THEN
    RAISE EXCEPTION 'public.leaderboard_ranks and public.public_ranked_leaderboard are required';
  END IF;

  IF (
    SELECT pg_catalog.count(*) FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname IN ('rank_board', 'pnl_currency')
       AND NOT attribute.attisdropped
  ) <> 2 THEN
    RAISE EXCEPTION 'roi_basis requires rank_board (20261130114329) and pnl_currency (20261130224628) on public.leaderboard_ranks';
  END IF;

  SELECT attribute.atttypid, attribute.atttypmod, attribute.attnotnull, attribute.atthasdef
    INTO v_column
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
     AND attribute.attname = 'roi_basis'
     AND NOT attribute.attisdropped;
  v_has_roi_basis := FOUND;
  IF v_has_roi_basis AND (
       v_column.atttypid <> 'text'::pg_catalog.regtype
       OR v_column.atttypmod <> -1
       OR v_column.attnotnull
       OR v_column.atthasdef
     ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.roi_basis exists with an unexpected shape; refusing';
  END IF;

  SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
    INTO v_columns
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
     AND attribute.attnum > 0
     AND NOT attribute.attisdropped;
  IF v_columns IS DISTINCT FROM pg_temp.prl_20261204221302_columns(false)
     AND v_columns IS DISTINCT FROM pg_temp.prl_20261204221302_columns(true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has neither the accepted 40 columns nor this migration''s 41';
  END IF;

  -- The accepted base: the 40-column view of 20261130224628.
  CREATE TEMPORARY VIEW expected_view_base_20261204221302 AS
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

  -- Without the column the view can only be the base view. With it (a
  -- replay), the view is compared after the column exists, below.
  IF NOT v_has_roi_basis
     AND pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
         IS DISTINCT FROM pg_catalog.pg_get_viewdef(
           'pg_temp.expected_view_base_20261204221302'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the accepted 40-column view; refusing to overwrite it';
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

ALTER TABLE public.leaderboard_ranks ADD COLUMN IF NOT EXISTS roi_basis text;

COMMENT ON COLUMN public.leaderboard_ranks.roi_basis IS
  'Basis of an ROI that Arena computed (lower-case identifier, e.g. peak_open_collateral_usd for gtrade), written by the scoring worker together with roi only when the source''s board contract has no ROI and its registered profile capture contract declares ROI as a registered derivation. NULL = the exchange''s own ROI, or no ROI (#1033).';

DO $install$
DECLARE
  v_definition text;
BEGIN
  CREATE TEMPORARY VIEW expected_view_20261204221302 AS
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
      rank_row.pnl_currency,
      rank_row.roi_basis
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

  -- Exactly the base view, or this migration's view (replay): anything else
  -- someone changed is refused instead of being overwritten.
  v_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_base_20261204221302'::pg_catalog.regclass)
     AND v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_20261204221302'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is neither the accepted base view nor this migration''s; refusing to overwrite it';
  END IF;

  -- The base view; only roi_basis is appended.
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
      rank_row.pnl_currency,
      rank_row.roi_basis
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
END
$install$;

DO $postflight$
BEGIN
  IF pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261204221302'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the reviewed view';
  END IF;
  IF (
       SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
     ) IS DISTINCT FROM pg_temp.prl_20261204221302_columns(true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard columns are not the reviewed ones';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'roi_basis'
       AND attribute.atttypid = 'text'::pg_catalog.regtype
       AND NOT attribute.attnotnull
       AND NOT attribute.atthasdef
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.roi_basis did not take the reviewed shape';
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
