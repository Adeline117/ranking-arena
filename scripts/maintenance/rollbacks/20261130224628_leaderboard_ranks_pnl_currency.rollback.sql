-- Rollback of 20261130224628_leaderboard_ranks_pnl_currency.sql.
-- Restores public.public_ranked_leaderboard to the view it replaced (the
-- 38-column 20261129122802 view, or the 39-column 20261130114329 view when
-- leaderboard_ranks has #728's rank_board) and removes
-- public.leaderboard_ranks.pnl_currency.
--
-- A view column cannot be removed in place, so the view is recreated: the
-- previous definition, the same options, owner, ACL (captured before and
-- compared after; any difference aborts) and comment. It refuses when the view
-- has a dependent view or function (no CASCADE), when the view is not this
-- migration's view, or when the column has another shape. The stored
-- currencies are discarded with the column; a re-apply and the next
-- publication write them again.
--
-- Order: first roll back the scoring worker and website release that write
-- and select the column (both name it and would fail without it). A second
-- run, after the rollback, is a no-op.
-- Takes a brief ACCESS EXCLUSIVE lock on leaderboard_ranks (lock_timeout 3 s).
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The same body text as the migration (one source for both states).
CREATE FUNCTION pg_temp.prl_20261130224628_body(
  p_rank_board boolean,
  p_pnl_currency boolean
) RETURNS text
LANGUAGE sql IMMUTABLE AS $body$
SELECT $view$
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
  rank_row.win_rate_basis$view$
  || CASE WHEN p_rank_board THEN ',
  rank_row.rank_board' ELSE '' END
  || CASE WHEN p_pnl_currency THEN ',
  rank_row.pnl_currency' ELSE '' END
  || $view$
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
  )
$view$
$body$;

CREATE TEMPORARY TABLE rollback_view_state ON COMMIT DROP AS
SELECT relation.relacl, pg_catalog.obj_description(relation.oid, 'pg_class') AS view_comment
FROM pg_catalog.pg_class AS relation
WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass;

CREATE TEMPORARY TABLE rollback_20261130224628_state (
  has_rank_board boolean NOT NULL
) ON COMMIT DROP;

DO $guard$
DECLARE
  v_has_rank_board boolean;
  v_has_column boolean;
  v_definition text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'rank_board'
       AND NOT attribute.attisdropped
  ) INTO v_has_rank_board;
  INSERT INTO rollback_20261130224628_state VALUES (v_has_rank_board);
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'pnl_currency'
       AND NOT attribute.attisdropped
  ) INTO v_has_column;
  v_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);

  EXECUTE 'CREATE TEMPORARY VIEW expected_view_base_20261130224628 AS '
    || pg_temp.prl_20261130224628_body(v_has_rank_board, false);

  IF NOT v_has_column THEN
    -- A second run: nothing to do once the base view is in place.
    IF v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
         'pg_temp.expected_view_base_20261130224628'::pg_catalog.regclass) THEN
      RAISE EXCEPTION 'pnl_currency is absent but the view is not the base view; refusing';
    END IF;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute AS attribute
     WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND attribute.attname = 'pnl_currency'
       AND attribute.atttypid = 'text'::pg_catalog.regtype
       AND NOT attribute.attnotnull
       AND NOT attribute.atthasdef
  ) THEN
    RAISE EXCEPTION 'leaderboard_ranks.pnl_currency is not the 20261130224628 column; refusing';
  END IF;

  -- The migrated view, parsed only now that the column is known to exist.
  EXECUTE 'CREATE TEMPORARY VIEW expected_view_20261130224628 AS '
    || pg_temp.prl_20261130224628_body(v_has_rank_board, true);
  IF v_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef(
       'pg_temp.expected_view_20261130224628'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the 20261130224628 view; refusing';
  END IF;
  -- It reads the column, so it goes before the column does.
  EXECUTE 'DROP VIEW pg_temp.expected_view_20261130224628';
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend AS dependency
      JOIN pg_catalog.pg_rewrite AS rule_row ON rule_row.oid = dependency.objid
     WHERE dependency.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
       AND dependency.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
       AND dependency.refobjid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
       AND rule_row.ev_class <> 'public.public_ranked_leaderboard'::pg_catalog.regclass
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend AS dependency
     WHERE dependency.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
       AND dependency.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
       AND dependency.refobjid = 'public.public_ranked_leaderboard'::pg_catalog.regclass
  ) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has dependent objects; refusing to recreate it';
  END IF;

  EXECUTE 'DROP VIEW public.public_ranked_leaderboard';
  EXECUTE 'CREATE VIEW public.public_ranked_leaderboard '
    || 'WITH (security_barrier = true, security_invoker = false) AS '
    || pg_temp.prl_20261130224628_body(v_has_rank_board, false);
  EXECUTE 'ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres';
  EXECUTE 'GRANT SELECT ON public.public_ranked_leaderboard TO anon, authenticated, service_role';
  IF (SELECT state.view_comment FROM rollback_view_state AS state) IS NOT NULL THEN
    EXECUTE pg_catalog.format('COMMENT ON VIEW public.public_ranked_leaderboard IS %L',
      (SELECT state.view_comment FROM rollback_view_state AS state));
  END IF;
  IF (SELECT relation.relacl FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM (SELECT state.relacl FROM rollback_view_state AS state) THEN
    RAISE EXCEPTION 'the recreated view does not have the previous ACL; aborting';
  END IF;

  EXECUTE 'ALTER TABLE public.leaderboard_ranks DROP COLUMN pnl_currency';
END
$guard$;

DO $postflight$
BEGIN
  IF pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_base_20261130224628'::pg_catalog.regclass)
     OR (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation
          WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
        IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[]
     OR (SELECT pg_catalog.pg_get_userbyid(relation.relowner) FROM pg_catalog.pg_class AS relation
          WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
        IS DISTINCT FROM 'postgres'
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
          AND attribute.attname = 'pnl_currency'
          AND NOT attribute.attisdropped
     ) THEN
    RAISE EXCEPTION 'the base view and the leaderboard_ranks layout were not restored';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
