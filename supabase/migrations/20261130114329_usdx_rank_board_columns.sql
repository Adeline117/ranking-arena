-- Migration: 20261130114329_usdx_rank_board_columns.sql
-- Description: USDx rank board, step 1 of 2 (#728, owner decision D4).
--   Rank and Arena Score become per (season, rank board): 'usd' for USDT /
--   USDC / USD sources, 'usdx' for USDx sources (bybit_mt5, gate_cfd). This
--   migration installs the machinery with the split OFF; ranks stay exactly
--   season-global until 20261130114330_usdx_rank_board_split_on turns it on. Design:
--   docs/USDX_RANK_BOARD_DESIGN_2026-11-30.md.
--
-- What changes:
--   * public.leaderboard_ranks: ADD COLUMN rank_board text, NULL, no default,
--     no constraint. Catalog-only on PostgreSQL 17 (no rewrite, no scan, no
--     DML, so no fence trigger fires and no serving head is invalidated).
--     NULL = not split (season-global order).
--   * arena.leaderboard_rank_board_for_currency / _split_enabled (false) /
--     _for_source, and public.arena_rank_board_state(season) for the scoring
--     worker (service_role).
--   * public.rerank_leaderboard_publication: row_number() is partitioned by
--     the source's rank board, and the same UPDATE stamps rank_board (NULL for
--     a row without a rank). With the split off every board is NULL: one
--     partition, the previous order row for row, and no extra row is updated.
--   * public.seal_leaderboard_rank_publication (both rank-order checks) and
--     public.arena_leaderboard_publication_proofs: the same partitioned order,
--     and the stored rank_board must equal the source's board.
--   * public.public_ranked_leaderboard: the 20261129122802 view with
--     rank_row.rank_board appended as column 39 (CREATE OR REPLACE VIEW keeps
--     owner, options, grants and dependents).
--   Unchanged: arena.sources (the ingest worker startup gate pins its
--   catalog), the expected-source set, isolations, serving heads/sources,
--   serving_seasons, fences, claim, cleanup, the write path.
--
-- Serving continuity: nothing here writes leaderboard_ranks or changes the
--   expected set, so every current serving head keeps serving the same rows
--   (PG17 proof: serving_seasons and per-season visible rows are identical
--   before and after). Any scoring worker version keeps publishing: the board
--   is stamped by the rerank, not by the writer.
--
-- Safety: refuses unless each replaced function body is the reviewed
--   production body (sha256 of prosrc; md5 matched production read-only on
--   2026-11-30) or this migration's (replay), the view is the 38-column
--   20261129122802 view or this migration's, and rank_board is absent or the
--   reviewed column. lock_timeout 3 s: ADD COLUMN needs a brief ACCESS
--   EXCLUSIVE lock on leaderboard_ranks; apply outside a publication (not at
--   :00-:12 of an even UTC hour).
--
-- Order: apply BEFORE the website release that filters on rank_board and
--   before the scoring worker that reads arena_rank_board_state (the worker
--   falls back to the old path when this is absent; the website does not).
-- Rollback: scripts/maintenance/rollbacks/20261130114329_usdx_rank_board_columns.rollback.sql
-- Proof: supabase/migrations/__tests__/usdx-rank-board.pg17.sh
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog, pg_temp;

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

DO $preflight$
DECLARE
  v_column record;
  v_has_column boolean;
  v_columns pg_catalog.text[];
BEGIN
  IF pg_catalog.to_regclass('public.leaderboard_ranks') IS NULL
     OR pg_catalog.to_regclass('public.public_ranked_leaderboard') IS NULL
     OR pg_catalog.to_regclass('arena.sources') IS NULL
     OR pg_catalog.to_regprocedure('public.arena_freshness_expected_sources()') IS NULL THEN
    RAISE EXCEPTION 'leaderboard_ranks, the public view, arena.sources and the expected-source set are required';
  END IF;

  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.rerank_leaderboard_publication(text,uuid)')
     ), 'absent') <> ALL (ARRAY['b2954675cac6c15267fdbe8cc99b35d1a5c8280c2fc28f749039ab974b71cabe', '7101f51b0be8ada3347f0a456b90ca3efeed8187a6227ddb1eb461188c893d45']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.rerank_leaderboard_publication(text,uuid) is not the reviewed body; refusing to replace it';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.seal_leaderboard_rank_publication(text,uuid,jsonb)')
     ), 'absent') <> ALL (ARRAY['3c92f0540d4f58fd8a99ac373615fdc990e3299b042ab907d8fda027fd72e005', '4b3831efff8ae6e6703dc09d17ce54bed329b60ad1973de8cffc630154e1260b']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.seal_leaderboard_rank_publication(text,uuid,jsonb) is not the reviewed body; refusing to replace it';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.arena_leaderboard_publication_proofs(text,text[])')
     ), 'absent') <> ALL (ARRAY['876dbaf08d07a0c0a8de3f08dae7999c00bb15f212ca6b58e78872fca7dbea44', 'c443826658f12c91cb67fd6112c15423a95019dbbeca88f5514fa038372abc40']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.arena_leaderboard_publication_proofs(text,text[]) is not the reviewed body; refusing to replace it';
  END IF;

  SELECT attribute.atttypid, attribute.atttypmod, attribute.attnotnull, attribute.atthasdef
    INTO v_column
    FROM pg_catalog.pg_attribute AS attribute
   WHERE attribute.attrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
     AND attribute.attname = 'rank_board'
     AND NOT attribute.attisdropped;
  v_has_column := FOUND;
  IF v_has_column AND (
       v_column.atttypid <> 'text'::pg_catalog.regtype
       OR v_column.atttypmod <> -1
       OR v_column.attnotnull
       OR v_column.atthasdef
     ) THEN
    RAISE EXCEPTION 'public.leaderboard_ranks.rank_board exists with an unexpected shape; refusing';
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
      'mdd_contradiction',
      'win_rate_basis'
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
      'win_rate_basis',
      'rank_board'
    ]::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard has neither the 38-column 20261129122802 shape nor this migration''s';
  END IF;
  IF NOT v_has_column
     AND pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
       IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261129122802'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is not the 20261129122802 view; refusing to overwrite it';
  END IF;
  IF (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard options changed';
  END IF;
END
$preflight$;

ALTER TABLE public.leaderboard_ranks ADD COLUMN IF NOT EXISTS rank_board text;

COMMENT ON COLUMN public.leaderboard_ranks.rank_board IS
  'Rank board of the row (usd = USDT/USDC/USD sources, usdx = USDx sources), stamped by rerank_leaderboard_publication from arena.sources.currency; rank is numbered within (season_id, rank_board). NULL = not split: season-global rank (split off), or a row without a rank (#728).';

-- leaderboard-rank-board@1: the reviewed currency -> rank board list.
-- USDx (bybit_mt5, gate_cfd) is its own board; USDT, USDC and USD share the
-- dollar board (11-26 ruling, pending the owner's signature on USDC/USD).
-- Any other value has no board.
CREATE OR REPLACE FUNCTION arena.leaderboard_rank_board_for_currency(p_currency text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT CASE p_currency
    WHEN 'USDx' THEN 'usdx'
    WHEN 'USDT' THEN 'usd'
    WHEN 'USDC' THEN 'usd'
    WHEN 'USD' THEN 'usd'
  END
$function$;

CREATE OR REPLACE FUNCTION arena.leaderboard_rank_board_split_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  -- leaderboard-rank-board-split@1
  SELECT false
$function$;

-- The rank board of one public filter source: NULL while the split is off
-- (one season-global order). With the split on, the board of the active
-- serving registry rows behind the filter source; none, an unmapped currency
-- or two boards raise 23514 (the publication rolls back and the previous head
-- keeps serving) rather than silently forming a third board.
CREATE OR REPLACE FUNCTION arena.leaderboard_rank_board_for_source(p_filter_source text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_boards text[];
BEGIN
  IF NOT arena.leaderboard_rank_board_split_enabled() THEN
    RETURN NULL;
  END IF;
  SELECT pg_catalog.array_agg(DISTINCT COALESCE(
           arena.leaderboard_rank_board_for_currency(source_row.currency), '?'))
    INTO v_boards
    FROM arena.sources AS source_row
   WHERE source_row.status = 'active'
     AND source_row.serving_mode = 'serving'
     AND COALESCE(
           NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
           source_row.slug
         ) = p_filter_source;
  IF v_boards IS NULL
     OR pg_catalog.cardinality(v_boards) <> 1
     OR v_boards[1] = '?' THEN
    RAISE EXCEPTION 'rank board of source % is undefined or ambiguous (%)',
      p_filter_source, COALESCE(v_boards::text, 'no registry row')
      USING ERRCODE = '23514';
  END IF;
  RETURN v_boards[1];
END;
$function$;

-- What the scoring worker reads inside the publication transaction: the
-- switch and the board of every source the season currently expects, from
-- the same function rerank and seal use.
CREATE OR REPLACE FUNCTION public.arena_rank_board_state(p_season_id text)
RETURNS TABLE (split_enabled boolean, filter_source text, rank_board text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT
    arena.leaderboard_rank_board_split_enabled(),
    authority.source,
    arena.leaderboard_rank_board_for_source(authority.source)
  FROM (
    SELECT DISTINCT expected.filter_source AS source
    FROM public.arena_freshness_expected_sources() AS expected
    WHERE expected.season_id = p_season_id
  ) AS authority
  ORDER BY authority.source
$function$;

ALTER FUNCTION arena.leaderboard_rank_board_for_currency(text) OWNER TO postgres;
ALTER FUNCTION arena.leaderboard_rank_board_split_enabled() OWNER TO postgres;
ALTER FUNCTION arena.leaderboard_rank_board_for_source(text) OWNER TO postgres;
ALTER FUNCTION public.arena_rank_board_state(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.leaderboard_rank_board_for_currency(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION arena.leaderboard_rank_board_split_enabled() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION arena.leaderboard_rank_board_for_source(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.arena_rank_board_state(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_rank_board_state(text) TO service_role;

-- The 20260724235000 rerank; only the final ranking statement changes.
CREATE OR REPLACE FUNCTION public.rerank_leaderboard_publication(
  p_season_id text,
  p_score_cohort_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '10s'
AS $function$
DECLARE
  v_eligible_count integer;
  v_updated_count integer;
BEGIN
  IF p_season_id IS NULL OR p_season_id NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid leaderboard rerank season: %', p_season_id
      USING ERRCODE = '22023';
  END IF;
  IF p_score_cohort_id IS NULL THEN
    RAISE EXCEPTION 'score cohort id is required'
      USING ERRCODE = '22023';
  END IF;

  -- Match seal's registry -> rank lock order. SHARE ROW EXCLUSIVE serializes
  -- this terminal rank assignment with every parent INSERT/UPDATE/DELETE.
  LOCK TABLE arena.sources, arena.exchanges IN SHARE MODE;
  LOCK TABLE public.leaderboard_ranks IN SHARE ROW EXCLUSIVE MODE;

  WITH rank_authority AS MATERIALIZED (
    SELECT DISTINCT authority.filter_source AS source
    FROM public.arena_freshness_expected_sources() AS authority
    WHERE authority.season_id = p_season_id
  ),
  eligible AS MATERIALIZED (
    SELECT ranks.id, ranks.rank_publication_id
    FROM public.leaderboard_ranks AS ranks
    JOIN rank_authority ON rank_authority.source = ranks.source
    WHERE ranks.season_id = p_season_id
      AND arena.leaderboard_rank_row_is_public_eligible(
        ranks,
        pg_catalog.statement_timestamp()
      )
  )
  SELECT pg_catalog.count(*)::integer
  INTO STRICT v_eligible_count
  FROM eligible;

  IF v_eligible_count > 250000 THEN
    RAISE EXCEPTION 'leaderboard rerank exceeds 250000 eligible rows'
      USING ERRCODE = '54000';
  END IF;

  IF EXISTS (
    WITH rank_authority AS MATERIALIZED (
      SELECT DISTINCT authority.filter_source AS source
      FROM public.arena_freshness_expected_sources() AS authority
      WHERE authority.season_id = p_season_id
    )
    SELECT 1
    FROM public.leaderboard_ranks AS ranks
    JOIN rank_authority ON rank_authority.source = ranks.source
    WHERE ranks.season_id = p_season_id
      AND arena.leaderboard_rank_row_is_public_eligible(
        ranks,
        pg_catalog.statement_timestamp()
      )
      AND ranks.rank_publication_id IS DISTINCT FROM p_score_cohort_id
  ) THEN
    RAISE EXCEPTION 'eligible leaderboard rows were not fully written by the score cohort'
      USING ERRCODE = '23514';
  END IF;

  -- leaderboard-rank-board@1: rank is numbered within the source's rank board
  -- (NULL for every source while the split is off, i.e. one season-global
  -- partition, exactly the previous order). The board is stamped here, in the
  -- same UPDATE as the rank, so the writer never has to know the column.
  WITH rank_authority AS MATERIALIZED (
    SELECT DISTINCT
      authority.filter_source AS source,
      arena.leaderboard_rank_board_for_source(authority.filter_source) AS rank_board
    FROM public.arena_freshness_expected_sources() AS authority
    WHERE authority.season_id = p_season_id
  ),
  classified AS MATERIALIZED (
    SELECT
      ranks.id,
      ranks.arena_score,
      rank_authority.rank_board,
      rank_authority.source IS NOT NULL
        AND arena.leaderboard_rank_row_is_public_eligible(
          ranks,
          pg_catalog.statement_timestamp()
        ) AS is_eligible
    FROM public.leaderboard_ranks AS ranks
    LEFT JOIN rank_authority ON rank_authority.source = ranks.source
    WHERE ranks.season_id = p_season_id
  ),
  ordered AS MATERIALIZED (
    SELECT
      classified.id,
      classified.rank_board,
      pg_catalog.row_number() OVER (
        PARTITION BY classified.rank_board
        ORDER BY classified.arena_score DESC NULLS LAST, classified.id
      )::integer AS expected_rank
    FROM classified
    WHERE classified.is_eligible
  ),
  desired AS MATERIALIZED (
    SELECT classified.id, ordered.expected_rank, ordered.rank_board AS expected_rank_board
    FROM classified
    LEFT JOIN ordered ON ordered.id = classified.id
  )
  UPDATE public.leaderboard_ranks AS ranks
  SET rank = desired.expected_rank,
      rank_board = desired.expected_rank_board
  FROM desired
  WHERE ranks.season_id = p_season_id
    AND ranks.id = desired.id
    AND (
      ranks.rank IS DISTINCT FROM desired.expected_rank
      OR ranks.rank_board IS DISTINCT FROM desired.expected_rank_board
    );

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'leaderboard-public-rerank@1',
    'season_id', p_season_id,
    'score_cohort_id', p_score_cohort_id,
    'eligible_rank_count', v_eligible_count,
    'updated_rank_count', v_updated_count
  );
END;
$function$;


ALTER FUNCTION public.rerank_leaderboard_publication(text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rerank_leaderboard_publication(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rerank_leaderboard_publication(text, uuid) TO service_role;

-- The 20260724235000 seal; only its two rank-order checks change.
CREATE OR REPLACE FUNCTION public.seal_leaderboard_rank_publication(
  p_season_id text,
  p_score_cohort_id uuid,
  p_source_publications jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '10s'
AS $function$
DECLARE
  v_existing arena.leaderboard_rank_publications%ROWTYPE;
  v_publication record;
  v_source_as_of timestamptz;
  v_source_count integer;
  v_trader_count integer := 0;
  v_written_count integer;
  v_request_sha256 text;
  v_canonical_sources jsonb;
  v_proofs jsonb;
  v_published_at timestamptz;
BEGIN
  IF p_season_id IS NULL OR p_season_id NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid leaderboard publication season: %', p_season_id
      USING ERRCODE = '22023';
  END IF;
  IF p_score_cohort_id IS NULL THEN
    RAISE EXCEPTION 'score cohort id is required'
      USING ERRCODE = '22023';
  END IF;
  IF p_source_publications IS NULL
     OR pg_catalog.jsonb_typeof(p_source_publications) <> 'array'
     OR pg_catalog.jsonb_array_length(p_source_publications) = 0
     OR pg_catalog.jsonb_array_length(p_source_publications) > 256 THEN
    RAISE EXCEPTION 'source publications must be an array with 1..256 members'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.octet_length(
       pg_catalog.convert_to(p_source_publications::text, 'UTF8')
     ) > 67108864 THEN
    RAISE EXCEPTION 'source publication request exceeds 64 MiB'
      USING ERRCODE = '54000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    WHERE pg_catalog.jsonb_typeof(item.value) <> 'object'
      OR NOT item.value ?& ARRAY['source', 'source_as_of', 'trader_ids']
      OR (
        SELECT pg_catalog.count(*)
        FROM pg_catalog.jsonb_object_keys(item.value)
      ) <> 3
      OR pg_catalog.jsonb_typeof(item.value->'source') <> 'string'
      OR pg_catalog.jsonb_typeof(item.value->'source_as_of') <> 'string'
      OR pg_catalog.jsonb_typeof(item.value->'trader_ids') <> 'array'
  ) THEN
    RAISE EXCEPTION 'source publication members have an invalid shape'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    WHERE item.value->>'source' !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
       OR item.value->>'source' IS DISTINCT FROM
            pg_catalog.lower(pg_catalog.btrim(item.value->>'source'))
  ) OR EXISTS (
    SELECT item.value->>'source'
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    GROUP BY item.value->>'source'
    HAVING pg_catalog.count(*) <> 1
  ) THEN
    RAISE EXCEPTION 'source publications contain invalid or duplicate sources'
      USING ERRCODE = '22023';
  END IF;

  FOR v_publication IN
    SELECT
      item.value->>'source' AS source,
      item.value->>'source_as_of' AS source_as_of,
      item.value->'trader_ids' AS trader_ids
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    ORDER BY item.value->>'source'
  LOOP
    BEGIN
      IF v_publication.source_as_of !~
           '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$' THEN
        RAISE EXCEPTION 'invalid timestamp';
      END IF;
      v_source_as_of := v_publication.source_as_of::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'invalid source_as_of for %', v_publication.source
        USING ERRCODE = '22023';
    END;
    IF NOT pg_catalog.isfinite(v_source_as_of)
       OR v_source_as_of > pg_catalog.statement_timestamp() + interval '5 minutes' THEN
      RAISE EXCEPTION 'unsafe source_as_of for %', v_publication.source
        USING ERRCODE = '22023';
    END IF;
    IF pg_catalog.jsonb_array_length(v_publication.trader_ids) > 250000 THEN
      RAISE EXCEPTION 'source % exceeds the trader identity bound', v_publication.source
        USING ERRCODE = '54000';
    END IF;
    v_trader_count := v_trader_count
      + pg_catalog.jsonb_array_length(v_publication.trader_ids);
  END LOOP;
  IF v_trader_count > 250000 THEN
    RAISE EXCEPTION 'publication exceeds 250000 trader identities'
      USING ERRCODE = '54000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    CROSS JOIN LATERAL
      pg_catalog.jsonb_array_elements(item.value->'trader_ids') AS trader(value)
    WHERE pg_catalog.jsonb_typeof(trader.value) <> 'string'
       OR pg_catalog.btrim(trader.value #>> '{}') = ''
       OR trader.value #>> '{}' IS DISTINCT FROM
            pg_catalog.btrim(trader.value #>> '{}')
  ) OR EXISTS (
    SELECT item.value->>'source', trader.value #>> '{}'
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    CROSS JOIN LATERAL
      pg_catalog.jsonb_array_elements(item.value->'trader_ids') AS trader(value)
    GROUP BY item.value->>'source', trader.value #>> '{}'
    HAVING pg_catalog.count(*) <> 1
  ) THEN
    RAISE EXCEPTION 'publication contains invalid or duplicate trader identities'
      USING ERRCODE = '22023';
  END IF;

  -- Freeze the independent source registry before authority validation, then
  -- acquire the rank table lock later. Registry quarantine flows update
  -- sources before deleting ranks, so this common order also avoids deadlock.
  LOCK TABLE arena.sources, arena.exchanges IN SHARE MODE;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.arena_freshness_expected_sources() AS authority
      WHERE authority.season_id = p_season_id
        AND authority.filter_source = item.value->>'source'
    )
  ) THEN
    RAISE EXCEPTION 'publication contains a source outside season authority'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'source', item.value->>'source',
      'source_as_of', pg_catalog.to_char(
        (item.value->>'source_as_of')::timestamptz AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ),
      'trader_ids', COALESCE((
        SELECT pg_catalog.jsonb_agg(identity.value ORDER BY identity.value COLLATE "C")
        FROM pg_catalog.jsonb_array_elements_text(
          item.value->'trader_ids'
        ) AS identity(value)
      ), '[]'::jsonb)
    )
    ORDER BY item.value->>'source'
  )
  INTO STRICT v_canonical_sources
  FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value);

  v_source_count := pg_catalog.jsonb_array_length(v_canonical_sources);
  v_request_sha256 := pg_catalog.encode(
    extensions.digest(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'contract', 'leaderboard-rank-publication@1',
          'season_id', p_season_id,
          'sources', v_canonical_sources
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );

  -- Serialize response-loss retries for the same caller-generated cohort.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_score_cohort_id::text, 0)
  );

  -- Take the table lock before any source-fence lock. Rank is season-global:
  -- freezing all parent/partition DML makes the validation and receipt one
  -- atomic observation. This ordering also prevents a deadlock with a writer
  -- that already holds RowExclusiveLock and is entering its AFTER trigger.
  LOCK TABLE public.leaderboard_ranks IN SHARE MODE;

  SELECT publication.*
  INTO v_existing
  FROM arena.leaderboard_rank_publications AS publication
  WHERE publication.id = p_score_cohort_id;
  IF FOUND THEN
    IF v_existing.season_id IS DISTINCT FROM p_season_id
       OR v_existing.request_sha256 IS DISTINCT FROM v_request_sha256 THEN
      RAISE EXCEPTION 'score cohort id was reused with different publication input'
        USING ERRCODE = '23505';
    END IF;

    -- Linearize response-loss replay against the expand-phase legacy writer.
    -- A plain MVCC read can still see the old sealed tuple while a concurrent
    -- UPDATE has already locked it and is about to clear the proof in the
    -- guard. Wait for every receipt source in deterministic order, then let
    -- the checks below take a new READ COMMITTED snapshot.
    PERFORM freshness.source
    FROM public.leaderboard_source_freshness AS freshness
    JOIN pg_catalog.jsonb_array_elements(v_existing.proofs) AS audit(proof)
      ON audit.proof->>'source' = freshness.source
    WHERE freshness.season_id = v_existing.season_id
    ORDER BY freshness.source
    FOR UPDATE OF freshness;

    IF v_existing.source_count IS DISTINCT FROM
         pg_catalog.jsonb_array_length(v_existing.proofs)
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.jsonb_array_elements(v_existing.proofs) AS audit(proof)
         LEFT JOIN public.leaderboard_source_freshness AS freshness
           ON freshness.season_id = v_existing.season_id
          AND freshness.source = audit.proof->>'source'
         LEFT JOIN arena.leaderboard_rank_mutation_fences AS fence
           ON fence.season_id = v_existing.season_id
          AND fence.source = audit.proof->>'source'
         WHERE audit.proof IS DISTINCT FROM pg_catalog.jsonb_build_object(
             'source', freshness.source,
             'source_as_of', pg_catalog.to_char(
               freshness.source_as_of AT TIME ZONE 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
             ),
             'recorded_at', pg_catalog.to_char(
               freshness.recorded_at AT TIME ZONE 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
             ),
             'score_cohort_id', freshness.score_cohort_id,
             'rank_mutation_seq', freshness.rank_mutation_seq,
             'published_rank_count', freshness.published_rank_count,
             'published_identity_sha256', freshness.published_identity_sha256
           )
            OR freshness.rank_mutation_seq IS DISTINCT FROM
                 COALESCE(fence.mutation_seq, 0)
            OR freshness.published_rank_count IS DISTINCT FROM (
                 SELECT pg_catalog.count(*)::integer
                 FROM public.leaderboard_ranks AS ranks
                 WHERE ranks.season_id = v_existing.season_id
                   AND ranks.source = audit.proof->>'source'
               )
            OR EXISTS (
                 SELECT 1
                 FROM public.leaderboard_ranks AS ranks
                 WHERE ranks.season_id = v_existing.season_id
                   AND ranks.source = audit.proof->>'source'
                   AND (
                     ranks.rank_publication_id IS DISTINCT FROM v_existing.id
                     OR NOT arena.leaderboard_rank_row_is_public_eligible(
                       ranks,
                       pg_catalog.statement_timestamp()
                     )
                   )
               )
       ) THEN
      RAISE EXCEPTION 'score cohort receipt is no longer the current sealed publication'
        USING ERRCODE = '55000';
    END IF;

    -- `rank` is a season-global order, not a per-source order. Recompute it
    -- from the same deterministic contract as rerank_leaderboard so a retry
    -- cannot bless a receipt after another source changed the global order.
    -- leaderboard-rank-board@1: the order is per rank board, and the stamped
    -- board must still be the registry's board for the source.
    IF EXISTS (
      WITH ordered AS MATERIALIZED (
        SELECT
          ranks.id,
          rank_authority.rank_board AS expected_rank_board,
          pg_catalog.row_number() OVER (
            PARTITION BY rank_authority.rank_board
            ORDER BY ranks.arena_score DESC NULLS LAST, ranks.id
          ) AS expected_rank
        FROM public.leaderboard_ranks AS ranks
        JOIN (
          SELECT DISTINCT
            authority.filter_source AS source,
            arena.leaderboard_rank_board_for_source(authority.filter_source) AS rank_board
          FROM public.arena_freshness_expected_sources() AS authority
          WHERE authority.season_id = v_existing.season_id
        ) AS rank_authority ON rank_authority.source = ranks.source
        WHERE ranks.season_id = v_existing.season_id
          AND arena.leaderboard_rank_row_is_public_eligible(
            ranks,
            pg_catalog.statement_timestamp()
          )
      ),
      corrupt_rank AS MATERIALIZED (
        SELECT 1
        FROM public.leaderboard_ranks AS ranks
        JOIN ordered ON ordered.id = ranks.id
        WHERE ranks.season_id = v_existing.season_id
          AND (
            ranks.rank::bigint IS DISTINCT FROM ordered.expected_rank
            OR ranks.rank_board IS DISTINCT FROM ordered.expected_rank_board
          )
      )
      SELECT 1
      FROM corrupt_rank
    ) THEN
      RAISE EXCEPTION 'score cohort receipt is no longer the current sealed publication'
        USING ERRCODE = '55000';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'contract', 'leaderboard-rank-publication@1',
      'season_id', v_existing.season_id,
      'score_cohort_id', v_existing.id,
      'source_count', v_existing.source_count,
      'trader_count', v_existing.trader_count,
      'published_at', v_existing.published_at,
      'is_sealed', true,
      'proofs', v_existing.proofs
    );
  END IF;

  INSERT INTO arena.leaderboard_rank_mutation_fences (
    season_id,
    source,
    mutation_seq,
    mutated_at
  )
  SELECT
    p_season_id,
    item.value->>'source',
    0,
    pg_catalog.statement_timestamp()
  FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
  ORDER BY item.value->>'source'
  ON CONFLICT (season_id, source) DO NOTHING;

  -- Lock all requested sources before reading any mutable rank/freshness state.
  -- A writer that raced before the lock is visible to the checks below; one
  -- that races afterwards advances the fence immediately after this seal.
  PERFORM fence.source
  FROM arena.leaderboard_rank_mutation_fences AS fence
  JOIN (
    SELECT item.value->>'source' AS source
    FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
  ) AS requested ON requested.source = fence.source
  WHERE fence.season_id = p_season_id
  ORDER BY fence.source
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM public.leaderboard_source_freshness AS current_proof
    JOIN pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
      ON item.value->>'source' = current_proof.source
    WHERE current_proof.season_id = p_season_id
      AND (item.value->>'source_as_of')::timestamptz
          < current_proof.source_as_of
  ) THEN
    RAISE EXCEPTION 'publication cannot regress a source watermark'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.leaderboard_ranks AS ranks
    JOIN (
      SELECT item.value->>'source' AS source
      FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
    ) AS requested ON requested.source = ranks.source
    WHERE ranks.season_id = p_season_id
      AND ranks.rank_publication_id IS DISTINCT FROM p_score_cohort_id
  ) THEN
    RAISE EXCEPTION 'leaderboard rows were not fully written by the score cohort'
      USING ERRCODE = '23514';
  END IF;

  -- A seal is only for the exact public-ranking population. Partial,
  -- estimated, outlier, non-positive, or malformed metric rows remain valid
  -- upstream/profile observations but cannot live in a sealed rank source.
  IF EXISTS (
    SELECT 1
    FROM public.leaderboard_ranks AS ranks
    JOIN (
      SELECT item.value->>'source' AS source
      FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
    ) AS requested ON requested.source = ranks.source
    WHERE ranks.season_id = p_season_id
      AND NOT arena.leaderboard_rank_row_is_public_eligible(
        ranks,
        pg_catalog.statement_timestamp()
      )
  ) THEN
    RAISE EXCEPTION 'leaderboard publication contains a non-rank-eligible row'
      USING ERRCODE = '23514';
  END IF;

  -- Ranking is global across the season's public-eligible population. Validate
  -- every eligible stored row so an ineligible high score consumes no rank and
  -- one bad source cannot leave another looking individually sealed.
  -- The writer must perform all cleanup first and a final fatal rerank last.
  -- leaderboard-rank-board@1: the order is per rank board (one NULL board
  -- while the split is off), and every eligible row carries its source's
  -- registry board, as the rerank stamped it.
  IF EXISTS (
    WITH ordered AS MATERIALIZED (
      SELECT
        ranks.id,
        rank_authority.rank_board AS expected_rank_board,
        pg_catalog.row_number() OVER (
          PARTITION BY rank_authority.rank_board
          ORDER BY ranks.arena_score DESC NULLS LAST, ranks.id
        ) AS expected_rank
      FROM public.leaderboard_ranks AS ranks
      JOIN (
        SELECT DISTINCT
          authority.filter_source AS source,
          arena.leaderboard_rank_board_for_source(authority.filter_source) AS rank_board
        FROM public.arena_freshness_expected_sources() AS authority
        WHERE authority.season_id = p_season_id
      ) AS rank_authority ON rank_authority.source = ranks.source
      WHERE ranks.season_id = p_season_id
        AND arena.leaderboard_rank_row_is_public_eligible(
          ranks,
          pg_catalog.statement_timestamp()
        )
    )
    SELECT 1
    FROM public.leaderboard_ranks AS ranks
    JOIN ordered ON ordered.id = ranks.id
    WHERE ranks.season_id = p_season_id
      AND (
        ranks.rank::bigint IS DISTINCT FROM ordered.expected_rank
        OR ranks.rank_board IS DISTINCT FROM ordered.expected_rank_board
      )
  ) THEN
    RAISE EXCEPTION 'leaderboard publication rank order is not current'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH expected AS MATERIALIZED (
      SELECT
        item.value->>'source' AS source,
        trader.value #>> '{}' AS source_trader_id
      FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
      CROSS JOIN LATERAL
        pg_catalog.jsonb_array_elements(item.value->'trader_ids') AS trader(value)
    ),
    requested_sources AS MATERIALIZED (
      SELECT item.value->>'source' AS source
      FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
    ),
    actual AS MATERIALIZED (
      SELECT ranks.source, ranks.source_trader_id
      FROM public.leaderboard_ranks AS ranks
      JOIN requested_sources AS requested ON requested.source = ranks.source
      WHERE ranks.season_id = p_season_id
    ),
    differences AS (
      (SELECT expected.source, expected.source_trader_id FROM expected
       EXCEPT
       SELECT actual.source, actual.source_trader_id FROM actual)
      UNION ALL
      (SELECT actual.source, actual.source_trader_id FROM actual
       EXCEPT
       SELECT expected.source, expected.source_trader_id FROM expected)
    )
    SELECT 1 FROM differences
  ) THEN
    RAISE EXCEPTION 'published trader identities do not match leaderboard rows'
      USING ERRCODE = '23514';
  END IF;

  v_published_at := pg_catalog.statement_timestamp();
  WITH publications AS MATERIALIZED (
    SELECT
      item.value->>'source' AS source,
      (item.value->>'source_as_of')::timestamptz AS source_as_of,
      item.value->'trader_ids' AS trader_ids
    FROM pg_catalog.jsonb_array_elements(v_canonical_sources) AS item(value)
  ),
  proof_rows AS MATERIALIZED (
    SELECT
      publication.source,
      publication.source_as_of,
      fence.mutation_seq,
      pg_catalog.jsonb_array_length(publication.trader_ids) AS published_rank_count,
      pg_catalog.encode(
        extensions.digest(
          pg_catalog.convert_to(publication.trader_ids::text, 'UTF8'),
          'sha256'
        ),
        'hex'
      ) AS identity_sha256
    FROM publications AS publication
    JOIN arena.leaderboard_rank_mutation_fences AS fence
      ON fence.season_id = p_season_id
     AND fence.source = publication.source
  )
  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'source', proof.source,
      'source_as_of', pg_catalog.to_char(
        proof.source_as_of AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ),
      'recorded_at', pg_catalog.to_char(
        v_published_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ),
      'score_cohort_id', p_score_cohort_id,
      'rank_mutation_seq', proof.mutation_seq,
      'published_rank_count', proof.published_rank_count,
      'published_identity_sha256', proof.identity_sha256
    )
    ORDER BY proof.source
  )
  INTO STRICT v_proofs
  FROM proof_rows AS proof;

  INSERT INTO arena.leaderboard_rank_publications (
    id,
    season_id,
    request_sha256,
    source_count,
    trader_count,
    proofs,
    published_at
  ) VALUES (
    p_score_cohort_id,
    p_season_id,
    v_request_sha256,
    v_source_count,
    v_trader_count,
    v_proofs,
    v_published_at
  );

  PERFORM pg_catalog.set_config(
    'arena.leaderboard_seal_cohort',
    p_score_cohort_id::text,
    true
  );

  INSERT INTO public.leaderboard_source_freshness (
    season_id,
    source,
    source_as_of,
    recorded_at,
    score_cohort_id,
    rank_mutation_seq,
    published_rank_count,
    published_identity_sha256
  )
  SELECT
    p_season_id,
    proof.value->>'source',
    (proof.value->>'source_as_of')::timestamptz,
    v_published_at,
    p_score_cohort_id,
    (proof.value->>'rank_mutation_seq')::bigint,
    (proof.value->>'published_rank_count')::integer,
    proof.value->>'published_identity_sha256'
  FROM pg_catalog.jsonb_array_elements(v_proofs) AS proof(value)
  ON CONFLICT (season_id, source) DO UPDATE
  SET
    source_as_of = EXCLUDED.source_as_of,
    recorded_at = EXCLUDED.recorded_at,
    score_cohort_id = EXCLUDED.score_cohort_id,
    rank_mutation_seq = EXCLUDED.rank_mutation_seq,
    published_rank_count = EXCLUDED.published_rank_count,
    published_identity_sha256 = EXCLUDED.published_identity_sha256
  WHERE EXCLUDED.source_as_of
        >= public.leaderboard_source_freshness.source_as_of;

  GET DIAGNOSTICS v_written_count = ROW_COUNT;
  IF v_written_count IS DISTINCT FROM v_source_count THEN
    RAISE EXCEPTION 'freshness seal wrote % of % source proofs',
      v_written_count, v_source_count
      USING ERRCODE = '55000';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'leaderboard-rank-publication@1',
    'season_id', p_season_id,
    'score_cohort_id', p_score_cohort_id,
    'source_count', v_source_count,
    'trader_count', v_trader_count,
    'published_at', v_published_at,
    'is_sealed', true,
    'proofs', v_proofs
  );
END;
$function$;


ALTER FUNCTION public.seal_leaderboard_rank_publication(text, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.seal_leaderboard_rank_publication(text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seal_leaderboard_rank_publication(text, uuid, jsonb) TO service_role;

-- The 20260725014000 proof read; only its rank-order check changes.
CREATE OR REPLACE FUNCTION public.arena_leaderboard_publication_proofs(
  p_season_id text,
  p_sources text[]
)
RETURNS TABLE (
  season_id text,
  source text,
  source_as_of timestamptz,
  recorded_at timestamptz,
  score_cohort_id uuid,
  rank_mutation_seq bigint,
  current_mutation_seq bigint,
  published_rank_count integer,
  published_identity_sha256 text,
  is_sealed boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_authority_sources text[];
  v_authority_count integer;
BEGIN
  IF p_season_id IS NULL OR p_season_id NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid leaderboard proof season: %', p_season_id
      USING ERRCODE = '22023';
  END IF;

  IF p_sources IS NULL
     OR pg_catalog.array_ndims(p_sources) IS DISTINCT FROM 1
     OR pg_catalog.array_lower(p_sources, 1) IS DISTINCT FROM 1
     OR pg_catalog.cardinality(p_sources) < 1
     OR pg_catalog.cardinality(p_sources) > 256
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_sources) AS requested(value)
       WHERE requested.value IS NULL
          OR pg_catalog.char_length(requested.value) > 128
          OR requested.value COLLATE "C"
               !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
     )
     OR (
       SELECT pg_catalog.count(DISTINCT requested.value COLLATE "C")
       FROM pg_catalog.unnest(p_sources) AS requested(value)
     ) <> pg_catalog.cardinality(p_sources)
     OR (
       SELECT COALESCE(
         pg_catalog.sum(
           pg_catalog.octet_length(
             pg_catalog.convert_to(requested.value, 'UTF8')
           )
         ),
         0
       )
       FROM pg_catalog.unnest(p_sources) AS requested(value)
     ) > 65536 THEN
    RAISE EXCEPTION
      'proof sources are invalid, duplicated, or exceed the request bound'
      USING ERRCODE = '22023';
  END IF;

  -- This is the only authority read in the RPC. Because the function is
  -- STABLE, this materialization and every later proof read share the caller
  -- statement snapshot even while the registry changes concurrently.
  SELECT COALESCE(
    pg_catalog.array_agg(
      authority_source.source
      ORDER BY authority_source.source COLLATE "C"
    ),
    ARRAY[]::pg_catalog.text[]
  )
  INTO v_authority_sources
  FROM (
    SELECT DISTINCT authority.filter_source COLLATE "C" AS source
    FROM public.arena_freshness_expected_sources() AS authority
    WHERE authority.season_id = p_season_id
  ) AS authority_source;

  v_authority_count := pg_catalog.cardinality(v_authority_sources);

  IF v_authority_count < 1
     OR v_authority_count > 256
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(v_authority_sources) AS authority(source)
       WHERE authority.source IS NULL
          OR pg_catalog.char_length(authority.source) > 128
          OR authority.source COLLATE "C"
               !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
     ) THEN
    RAISE EXCEPTION
      'leaderboard proof authority is empty, invalid, or exceeds the bound'
      USING ERRCODE = '22023';
  END IF;

  -- Both EXCEPT directions are deliberate: neither a trusted-looking subset
  -- nor an invented superset may reach the proof rows.
  IF EXISTS (
    SELECT authority.source COLLATE "C"
    FROM pg_catalog.unnest(v_authority_sources) AS authority(source)
    EXCEPT
    SELECT requested.value COLLATE "C"
    FROM pg_catalog.unnest(p_sources) AS requested(value)
  ) OR EXISTS (
    SELECT requested.value COLLATE "C"
    FROM pg_catalog.unnest(p_sources) AS requested(value)
    EXCEPT
    SELECT authority.source COLLATE "C"
    FROM pg_catalog.unnest(v_authority_sources) AS authority(source)
  ) THEN
    RAISE EXCEPTION
      'proof sources do not exactly match the season authority'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  -- leaderboard-rank-board@1: rank order is per rank board, as in seal.
  WITH rank_authority AS MATERIALIZED (
    SELECT
      authority.source,
      arena.leaderboard_rank_board_for_source(authority.source) AS rank_board
    FROM pg_catalog.unnest(v_authority_sources) AS authority(source)
  ),
  ordered AS MATERIALIZED (
    SELECT
      ranks.id,
      rank_authority.rank_board AS expected_rank_board,
      pg_catalog.row_number() OVER (
        PARTITION BY rank_authority.rank_board
        ORDER BY ranks.arena_score DESC NULLS LAST, ranks.id
      ) AS expected_rank
    FROM public.leaderboard_ranks AS ranks
    JOIN rank_authority ON rank_authority.source = ranks.source
    WHERE ranks.season_id = p_season_id
      AND arena.leaderboard_rank_row_is_public_eligible(
        ranks,
        pg_catalog.statement_timestamp()
      )
  )
  SELECT
    p_season_id,
    requested.source,
    freshness.source_as_of,
    freshness.recorded_at,
    freshness.score_cohort_id,
    freshness.rank_mutation_seq,
    COALESCE(fence.mutation_seq, 0),
    freshness.published_rank_count,
    freshness.published_identity_sha256,
    COALESCE((
      publication.id IS NOT NULL
      AND publication.season_id = p_season_id
      AND publication.published_at IS NOT DISTINCT FROM freshness.recorded_at
      AND publication.source_count =
            pg_catalog.jsonb_array_length(publication.proofs)
      AND publication.source_count = v_authority_count
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(publication.proofs) AS audit(proof)
        WHERE NOT EXISTS (
          SELECT 1
          FROM rank_authority
          WHERE rank_authority.source = audit.proof->>'source'
        )
      )
      AND freshness.score_cohort_id IS NOT NULL
      AND freshness.rank_mutation_seq IS NOT NULL
      AND freshness.rank_mutation_seq = COALESCE(fence.mutation_seq, 0)
      AND freshness.published_rank_count IS NOT NULL
      AND freshness.published_identity_sha256 ~ '^[0-9a-f]{64}$'
      AND EXISTS (
        SELECT 1
        FROM rank_authority
        WHERE rank_authority.source = freshness.source
      )
      AND 1 = (
        SELECT pg_catalog.count(*)
        FROM pg_catalog.jsonb_array_elements(publication.proofs) AS audit(proof)
        WHERE audit.proof->>'source' = freshness.source
      )
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.jsonb_array_elements(publication.proofs) AS audit(proof)
        WHERE audit.proof = pg_catalog.jsonb_build_object(
          'source', freshness.source,
          'source_as_of', pg_catalog.to_char(
            freshness.source_as_of AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          ),
          'recorded_at', pg_catalog.to_char(
            freshness.recorded_at AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          ),
          'score_cohort_id', freshness.score_cohort_id,
          'rank_mutation_seq', freshness.rank_mutation_seq,
          'published_rank_count', freshness.published_rank_count,
          'published_identity_sha256', freshness.published_identity_sha256
        )
      )
      AND freshness.published_rank_count = (
        SELECT pg_catalog.count(*)::integer
        FROM public.leaderboard_ranks AS ranks
        WHERE ranks.season_id = p_season_id
          AND ranks.source = freshness.source
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.leaderboard_ranks AS ranks
        WHERE ranks.season_id = p_season_id
          AND ranks.source = freshness.source
          AND (
            ranks.rank_publication_id IS DISTINCT FROM freshness.score_cohort_id
            OR NOT arena.leaderboard_rank_row_is_public_eligible(
              ranks,
              pg_catalog.statement_timestamp()
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.leaderboard_ranks AS ranks
        JOIN ordered ON ordered.id = ranks.id
        WHERE ranks.season_id = p_season_id
          AND (
            ranks.rank::bigint IS DISTINCT FROM ordered.expected_rank
            OR ranks.rank_board IS DISTINCT FROM ordered.expected_rank_board
          )
      )
    ), false) AS is_sealed
  FROM rank_authority AS requested
  LEFT JOIN public.leaderboard_source_freshness AS freshness
    ON freshness.season_id = p_season_id
   AND freshness.source = requested.source
  LEFT JOIN arena.leaderboard_rank_mutation_fences AS fence
    ON fence.season_id = p_season_id
   AND fence.source = requested.source
  LEFT JOIN arena.leaderboard_rank_publications AS publication
    ON publication.id = freshness.score_cohort_id
   AND publication.season_id = p_season_id
  ORDER BY requested.source COLLATE "C";
END;
$function$;


ALTER FUNCTION public.arena_leaderboard_publication_proofs(text, text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_leaderboard_publication_proofs(text, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_leaderboard_publication_proofs(text, text[]) TO service_role;

CREATE TEMPORARY VIEW expected_view_20261130114329 AS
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

DO $view_preflight$
DECLARE
  v_view_definition text;
BEGIN
  v_view_definition := pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass);
  IF v_view_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261129122802'::pg_catalog.regclass)
     AND v_view_definition IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261130114329'::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard is neither the 20261129122802 view nor this migration''s; refusing to overwrite it';
  END IF;
END
$view_preflight$;

-- The 20261129122802 view; only rank_board is appended.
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

ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;

DO $postflight$
BEGIN
  IF pg_catalog.pg_get_viewdef('public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM pg_catalog.pg_get_viewdef('pg_temp.expected_view_20261130114329'::pg_catalog.regclass) THEN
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
      'win_rate_basis',
      'rank_board'
    ]::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard columns are not the reviewed 39';
  END IF;
  IF (SELECT relation.reloptions FROM pg_catalog.pg_class AS relation
       WHERE relation.oid = 'public.public_ranked_leaderboard'::pg_catalog.regclass)
     IS DISTINCT FROM ARRAY['security_barrier=true', 'security_invoker=false']::pg_catalog.text[] THEN
    RAISE EXCEPTION 'public.public_ranked_leaderboard options changed';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.rerank_leaderboard_publication(text,uuid)')
     ), 'absent') <> ALL (ARRAY['7101f51b0be8ada3347f0a456b90ca3efeed8187a6227ddb1eb461188c893d45']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.rerank_leaderboard_publication(text,uuid) did not take the reviewed body';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.seal_leaderboard_rank_publication(text,uuid,jsonb)')
     ), 'absent') <> ALL (ARRAY['4b3831efff8ae6e6703dc09d17ce54bed329b60ad1973de8cffc630154e1260b']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.seal_leaderboard_rank_publication(text,uuid,jsonb) did not take the reviewed body';
  END IF;
  IF COALESCE((
       SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(proc.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS proc
        WHERE proc.oid = pg_catalog.to_regprocedure('public.arena_leaderboard_publication_proofs(text,text[])')
     ), 'absent') <> ALL (ARRAY['c443826658f12c91cb67fd6112c15423a95019dbbeca88f5514fa038372abc40']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'public.arena_leaderboard_publication_proofs(text,text[]) did not take the reviewed body';
  END IF;
  IF arena.leaderboard_rank_board_split_enabled() THEN
    RAISE EXCEPTION 'the rank board split must be off after step 1';
  END IF;
  IF pg_catalog.has_function_privilege('anon', 'public.arena_rank_board_state(text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.arena_rank_board_state(text)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.arena_rank_board_state(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'arena_rank_board_state must be service_role only';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
