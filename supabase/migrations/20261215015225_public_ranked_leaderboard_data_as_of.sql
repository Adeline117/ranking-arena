-- Migration: 20261215015225_public_ranked_leaderboard_data_as_of.sql
-- Description: public.public_ranked_leaderboard exposes each row's own data
--   time as its last column, data_as_of timestamptz, read from
--   leaderboard_ranks.score_factors ->> 'data_as_of' (#1199, step 2a).
--
-- Why: a public row carries only the board watermark of its source. Rows of a
--   derived board, and profile-backed metrics, come from per-trader captures
--   that can be up to 48 hours older. The scoring worker records the row's own
--   time (the oldest of board, profile and derived evidence) in the existing
--   jsonb column score_factors as data_as_of (PR #1221). The website reads only
--   this view, so the value needs a view column to reach a page.
--
-- What the column means:
--   The instant the row's figures were captured, or NULL when the scoring
--   worker has not recorded one (every row a worker without #1221 wrote).
--   The writer produces new Date(ms).toISOString() (YYYY-MM-DDTHH:MM:SS.sssZ).
--
-- The expression cannot fail the view: every leaderboard page reads this view,
--   so no content of score_factors may raise. The value is cast only when
--   (1) the key holds a JSON string, (2) the text has the strict ISO-8601 UTC
--   shape (ASCII digits, T, optional 1-6 fractional digits, Z; this excludes
--   'infinity', 'now', zone names and every other input timestamptz accepts),
--   and (3) pg_input_is_valid() says the text converts (PostgreSQL 16+; soft
--   error path, so 2026-02-30T..., month 13 and year 0000 give false instead of
--   raising). CASE evaluates the cast only when all three hold. A NULL
--   score_factors, a missing key, a non-string and any other text give NULL.
--   pg_input_is_valid and the text-to-timestamptz cast are STABLE, like the
--   statement_timestamp() the view already calls; the fixed pattern ends in Z,
--   so the result does not depend on the session time zone. The expression is
--   in the select list only: no predicate, join or row policy changes, and
--   security_barrier is unaffected (it restricts qual pushdown, not outputs).
--
-- What changes:
--   * public.public_ranked_leaderboard: the current 41-column view
--     (20261204221302) with data_as_of appended as column 42. CREATE OR REPLACE
--     VIEW keeps the existing columns, their order, the options
--     (security_barrier, security_invoker = false), owner, grants, comment and
--     dependents (public.search_published_identities of 20261214214314 reads
--     this view; it is not touched and keeps refreshing).
--   No table column, function, trigger, constraint, index or policy changes;
--   no row is written, so no fence advances and the serving heads keep serving.
--   No table the ingest worker startup gate pins is touched.
--
-- Static SQL only: the accepted and the installed view texts are written out
--   below so migration-sql-safety-check can review them.
--
-- Safety: refuses unless the view is exactly one of
--     (a) the 41-column 20261204221302 view,
--     (b) this migration's 42-column view (replay), or
--     (c) the 42-column view the rollback file leaves when the view has
--         dependents (data_as_of a constant NULL; see Rollback),
--   compared as deparsed by the same server, with the expected columns,
--   options and owner. Nothing is read from or written to a table.
--   lock_timeout 3 s: CREATE OR REPLACE VIEW takes a brief ACCESS EXCLUSIVE
--   lock on the view and fails rather than queue behind a long reader. Retry.
--
-- Order: apply BEFORE any website release that selects data_as_of from the
--   view (PostgREST rejects an unknown column, which would fail every
--   leaderboard request). Independent of the scoring worker of PR #1221:
--   before it writes the key the column is NULL on every row. Requires
--   20261204221302 (roi_basis) and PostgreSQL 16 or later.
-- Rollback: scripts/maintenance/rollbacks/20261215015225_public_ranked_leaderboard_data_as_of.rollback.sql
--   PostgreSQL cannot remove a view column in place. With no dependent object
--   the rollback recreates the 41-column view. With dependents (production:
--   the search materialized view) it does NOT remove the column: it keeps
--   column 42 and makes it a constant NULL, which takes the expression out of
--   every read without dropping anything. This migration re-applies from
--   either state.
-- POSTDEPLOY order slot, but must precede the website release above.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The 41 columns of the 20261204221302 view, then this column.
CREATE FUNCTION pg_temp.prl_20261215015225_columns(p_data_as_of boolean)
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
  'mdd_contradiction', 'win_rate_basis', 'rank_board', 'pnl_currency',
  'roi_basis'
]::pg_catalog.text[]
  || CASE WHEN p_data_as_of THEN ARRAY['data_as_of']::pg_catalog.text[]
          ELSE ARRAY[]::pg_catalog.text[] END
$columns$;

DO $preflight$
DECLARE
  v_columns pg_catalog.text[];
  v_definition text;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'data_as_of needs pg_input_is_valid (PostgreSQL 16 or later)';
  END IF;
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL THEN
    RAISE EXCEPTION 'public.leaderboard_ranks and public.public_ranked_leaderboard are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'score_factors'
       AND attribute.atttypid = 'jsonb'::pg_catalog.regtype
       AND NOT attribute.attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'roi_basis'
       AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'data_as_of requires leaderboard_ranks.score_factors (jsonb) and roi_basis (20261204221302)';
  END IF;

  SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
    INTO v_columns
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
     AND attribute.attnum > 0
     AND NOT attribute.attisdropped;
  IF v_columns IS DISTINCT FROM pg_temp.prl_20261215015225_columns(false)
     AND v_columns IS DISTINCT FROM pg_temp.prl_20261215015225_columns(true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has neither the accepted 41 columns nor this migration''s 42';
  END IF;

  -- (a) The accepted base: the 41-column view of 20261204221302.
  CREATE TEMPORARY VIEW expected_view_base_20261215015225 AS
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

  -- (c) What the rollback file leaves when the view has dependents: the same
  -- 42 columns with data_as_of a constant NULL.
  CREATE TEMPORARY VIEW expected_view_neutral_20261215015225 AS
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
      rank_row.roi_basis,
      NULL::pg_catalog.timestamptz AS data_as_of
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

  -- (b) This migration's view.
  CREATE TEMPORARY VIEW expected_view_20261215015225 AS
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
      rank_row.roi_basis,
      CASE
        WHEN pg_catalog.jsonb_typeof(rank_row.score_factors -> 'data_as_of') = 'string'
         AND (rank_row.score_factors ->> 'data_as_of')
             ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
         AND pg_catalog.pg_input_is_valid(
               rank_row.score_factors ->> 'data_as_of',
               'timestamp with time zone'
             )
        THEN (rank_row.score_factors ->> 'data_as_of')::pg_catalog.timestamptz
      END AS data_as_of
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

  -- Exactly one of the three: anything else someone changed is refused
  -- instead of being overwritten.
  v_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_base_20261215015225'::pg_catalog.regclass)
     AND v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_neutral_20261215015225'::pg_catalog.regclass)
     AND v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_20261215015225'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the accepted 41-column view (20261204221302) nor this migration''s; refusing to overwrite it';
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

-- The base view; only data_as_of is appended.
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
      rank_row.roi_basis,
      CASE
        WHEN pg_catalog.jsonb_typeof(rank_row.score_factors -> 'data_as_of') = 'string'
         AND (rank_row.score_factors ->> 'data_as_of')
             ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
         AND pg_catalog.pg_input_is_valid(
               rank_row.score_factors ->> 'data_as_of',
               'timestamp with time zone'
             )
        THEN (rank_row.score_factors ->> 'data_as_of')::pg_catalog.timestamptz
      END AS data_as_of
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
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261215015225'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the reviewed view';
  END IF;
  IF (
       SELECT pg_catalog.array_agg(attribute.attname::text ORDER BY attribute.attnum)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
     ) IS DISTINCT FROM pg_temp.prl_20261215015225_columns(true) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard columns are not the reviewed ones';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
       AND attribute.attname = 'data_as_of'
       AND attribute.attnum = 42
       AND attribute.atttypid = 'timestamptz'::pg_catalog.regtype
  ) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard.data_as_of is not column 42 of type timestamptz';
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
