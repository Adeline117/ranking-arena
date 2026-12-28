-- Rollback of 20261219210636_public_ranked_leaderboard_style_categories.sql (#1621, PR-C).
--
-- What it can and cannot do. PostgreSQL cannot remove a view column in place
-- (CREATE OR REPLACE VIEW only appends), and removing column 43 means DROP VIEW
-- plus CREATE VIEW, which is impossible without CASCADE while anything depends
-- on the view. Production has such a dependent: the materialized view
-- public.search_published_identities (20261214214314) that both search RPCs
-- read. This file never uses CASCADE and never drops a dependent. So:
--
--   * The view has a dependent view, materialized view or function
--     (production): column 43 STAYS. The view is replaced in place with the
--     same 43 columns and style_categories as a constant NULL::jsonb. That
--     removes the expression from every read (the point of a rollback) and
--     leaves owner, options, ACL, comment and dependents as they are. The
--     view does NOT return to 42 columns. NOTICE: 'neutralized in place'.
--   * The view has no dependent: it is recreated as the 42-column
--     20261215015225 view with the same options, owner, ACL (captured before
--     and compared after; any difference aborts) and comment.
--     NOTICE: 'restored the 42-column view'.
--
-- To get back to 42 columns in production, the dependents would have to be
-- dropped and rebuilt in the same window (search is down meanwhile); that is a
-- separate reviewed plan, not this file. The extra NULL column is harmless: no
-- reader that does not name it sees a difference.
--
-- It refuses when the view is none of: this migration's view, the neutralized
-- view, the 42-column base view. A second run is a no-op. The migration
-- re-applies from either rolled-back state.
--
-- Order: first roll back any website release that selects style_categories
-- only if you are in the no-dependent case (the column disappears). In the
-- neutralized case readers keep working and get NULL (a SQL filter on the
-- column then matches no row).
-- No table is read or written. Brief ACCESS EXCLUSIVE lock on the view
-- (lock_timeout 3 s).
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

-- The same body text as the migration (one source for the three states):
-- 'base' = the 42-column 20261215015225 view, 'neutral' = style_categories
-- constant NULL, 'live' = the migration's expression.
CREATE FUNCTION pg_temp.prl_20261219210636_body(p_state text) RETURNS text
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
  END AS data_as_of$view$
  || CASE p_state
       WHEN 'base' THEN ''
       WHEN 'neutral' THEN $column$,
  NULL::pg_catalog.jsonb AS style_categories$column$
       WHEN 'live' THEN $column$,
  rank_row.score_factors -> 'style_categories' AS style_categories$column$
     END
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

DO $rollback$
DECLARE
  v_view pg_catalog.regclass := 'public.public_ranked_leaderboard'::pg_catalog.regclass;
  v_definition text;
  v_base text;
  v_neutral text;
  v_live text;
  v_has_dependents boolean;
  v_acl pg_catalog.aclitem[];
  v_comment text;
BEGIN
  EXECUTE 'CREATE TEMPORARY VIEW expected_view_base_20261219210636 AS '
    || pg_temp.prl_20261219210636_body('base');
  EXECUTE 'CREATE TEMPORARY VIEW expected_view_neutral_20261219210636 AS '
    || pg_temp.prl_20261219210636_body('neutral');
  EXECUTE 'CREATE TEMPORARY VIEW expected_view_20261219210636 AS '
    || pg_temp.prl_20261219210636_body('live');
  v_base := pg_catalog.pg_get_viewdef('pg_temp.expected_view_base_20261219210636'::pg_catalog.regclass);
  v_neutral := pg_catalog.pg_get_viewdef('pg_temp.expected_view_neutral_20261219210636'::pg_catalog.regclass);
  v_live := pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261219210636'::pg_catalog.regclass);
  v_definition := pg_catalog.pg_get_viewdef(v_view);

  IF v_definition IS NOT DISTINCT FROM v_base THEN
    RAISE NOTICE 'public.public_ranked_leaderboard is already the 42-column view; nothing to do';
    RETURN;
  END IF;
  IF v_definition IS DISTINCT FROM v_live AND v_definition IS DISTINCT FROM v_neutral THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the 20261219210636 view; refusing';
  END IF;
  IF (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view)
       IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[]
     OR (SELECT pg_catalog.pg_get_userbyid(relation.relowner)
           FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view)
       IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard options or owner changed; refusing';
  END IF;

  -- Dependent views and materialized views (through their rewrite rules) and
  -- functions with a parsed body.
  v_has_dependents := EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend AS dependency
      JOIN pg_catalog.pg_rewrite AS rule_row ON rule_row.oid = dependency.objid
     WHERE dependency.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
       AND dependency.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
       AND dependency.refobjid = v_view
       AND rule_row.ev_class <> v_view
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend AS dependency
     WHERE dependency.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
       AND dependency.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
       AND dependency.refobjid = v_view
  );

  SELECT relation.relacl, pg_catalog.obj_description(relation.oid, 'pg_class')
    INTO v_acl, v_comment
    FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view;

  IF v_has_dependents THEN
    -- Column 43 cannot go while something depends on the view. Keep it, make
    -- it a constant NULL; nothing is dropped.
    IF v_definition IS NOT DISTINCT FROM v_neutral THEN
      RAISE NOTICE 'public.public_ranked_leaderboard is already neutralized (style_categories constant NULL) and has dependents; nothing to do';
      RETURN;
    END IF;
    EXECUTE 'CREATE OR REPLACE VIEW public.public_ranked_leaderboard '
      || 'WITH (security_barrier = true, security_invoker = false) AS '
      || pg_temp.prl_20261219210636_body('neutral');
    EXECUTE 'ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres';
    IF pg_catalog.pg_get_viewdef(v_view) IS DISTINCT FROM v_neutral THEN
      RAISE EXCEPTION 'the neutralized view was not installed';
    END IF;
    RAISE NOTICE 'public.public_ranked_leaderboard has dependents: neutralized in place (43 columns kept, style_categories constant NULL)';
  ELSE
    EXECUTE 'DROP VIEW public.public_ranked_leaderboard';
    EXECUTE 'CREATE VIEW public.public_ranked_leaderboard '
      || 'WITH (security_barrier = true, security_invoker = false) AS '
      || pg_temp.prl_20261219210636_body('base');
    v_view := 'public.public_ranked_leaderboard'::pg_catalog.regclass;
    EXECUTE 'ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres';
    EXECUTE 'GRANT SELECT ON public.public_ranked_leaderboard TO anon, authenticated, service_role';
    IF v_comment IS NOT NULL THEN
      EXECUTE pg_catalog.format('COMMENT ON VIEW public.public_ranked_leaderboard IS %L', v_comment);
    END IF;
    IF pg_catalog.pg_get_viewdef(v_view) IS DISTINCT FROM v_base THEN
      RAISE EXCEPTION 'the 42-column view was not restored';
    END IF;
    RAISE NOTICE 'public.public_ranked_leaderboard had no dependents: restored the 42-column view';
  END IF;

  IF (SELECT relation.relacl FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view)
       IS DISTINCT FROM v_acl
     OR (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view)
       IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[]
     OR (SELECT pg_catalog.pg_get_userbyid(relation.relowner)
           FROM pg_catalog.pg_class AS relation WHERE relation.oid = v_view)
       IS DISTINCT FROM 'postgres'
     OR pg_catalog.obj_description(v_view, 'pg_class') IS DISTINCT FROM v_comment THEN
    RAISE EXCEPTION 'the view does not have the previous ACL, options, owner and comment; aborting';
  END IF;
END
$rollback$;

NOTIFY pgrst, 'reload schema';

COMMIT;
