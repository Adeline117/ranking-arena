-- Migration: 20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql
-- Description: The signed_boundary exhaustion proof (#715), mirrored from
--   lib/ingest/acquisition-exhaustion.ts (signedBoundaryHolds). No source is
--   registered with it here; bitget_futures registers in a later migration,
--   after the worker release that captures it.
--
-- Why: the bitget_futures board reports 9,433 traders but serves only about a
--   third of them; past its non-zero rows it lists ~8,000 zero-activity
--   traders in no stable order. A public probe on 2026-11-30 (three full
--   reads of 7/30/90 days in each direction, 470 paced requests) found the
--   board strictly sorted by ROI both ways (0 order breaks in 18 reads) and
--   the rows with ROI above zero (desc) and below zero (asc, sortFlag 1)
--   identical in set, order and value on every read: 7D 491 + 459, 30D
--   405 + 701, 90D 588 + 1,044. Rows with ROI exactly zero (including a few
--   with PnL) sit in one tie group that cannot be read in full, so the owner
--   accepted (#715, 2026-11-30) that bitget_futures publishes only traders
--   whose ROI is not zero.
--
-- What:
--   * arena.leaderboard_exhaustion_declaration_valid routes a declaration
--     whose end signal is signed_boundary or whose board version is
--     segment_reread to arena.leaderboard_exhaustion_signed_boundary_declaration_valid;
--     every other declaration takes the unchanged expression (both kinds were
--     invalid before, so no earlier result changes).
--       {"completeness_mode": "exhausted", "list_path": [...],
--        "row_key_path": [...], "row_key_fallback_path": [...] (optional),
--        "end_signal": {"kind": "signed_boundary", "value_column":
--          {"list_path": [...], "match_path": [...], "match_value": "...",
--           "value_path": [...]}},
--        "board_version": {"kind": "segment_reread"},
--        "max_duplicate_rows": 0,
--        "identity_merge": {"kind": "best_rank", "identity_path": [...]} (optional)}
--   * arena.leaderboard_exhaustion_completeness_holds hands a signed_boundary
--     declaration to arena.leaderboard_exhaustion_signed_boundary_holds; the
--     rest of its body is the 20261130120413 body, unchanged (so the gtrade
--     list_path [] and bitfinex ranked_snapshot branches stay). The proof holds
--     only when:
--       - the capture terminated cursor_exhausted (each segment's in-scope
--         run is exhausted at its boundary). An existing reason on purpose:
--         arena.leaderboard_acquisition_outcomes, pinned by the worker start
--         gate, already admits it, so no CHECK there changes (#569). The
--         reason only labels the stop; the scope is proven complete by the
--         declaration and the page facts below. No source is registered with
--         this declaration, so nothing can be complete under it before the
--         bitget_futures registration and its two-segment capture land;
--       - the pages are segment 1 (descending) then segment 2 (ascending),
--         both present, numbered from one within each segment, contiguous;
--       - no page has an order break; every page before a segment's last is
--         full and wholly in scope; each segment's last page holds its
--         boundary (an out-of-scope row) with no in-scope row after it;
--       - the in-scope rows were each read once, the outcome accepted
--         exactly them (or one per identity, the rest merged), rejected
--         none, and the rows past the boundaries are counted as excluded
--         (in scope + excluded = observed). The outcome's population
--         identity (observed = accepted + rejected + deduplicated, a CHECK
--         on the pinned outcomes table) carries them as deduplicated, so its
--         deduplicated rows must equal merged + excluded;
--       - each segment's first page and boundary page, read again after
--         both segments, answered 2xx with the same in-scope rows in the
--         same order and the boundary at the same place.
--
-- POSTDEPLOY, after 20261130120413 (#739, whose function bodies this replaces). No
-- table, column, constraint, trigger, caller or registration changes; the
-- replaced functions keep their owner and grants, the new ones are owned by
-- postgres and executable by no API role. Replaced bodies that are not the
-- reviewed 20261130120413 ones refuse the whole migration.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_declaration_valid(jsonb)'
     ) IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)'
     ) IS NULL THEN
    RAISE EXCEPTION 'signed_boundary proof requires exhaustion completeness (20261115141050)';
  END IF;

  -- Both replaced functions must be their exact 20261130120413 bodies.
  IF (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_exhaustion_declaration_valid(jsonb)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM 'f131003298c9e362d2a1c847e61bb12fa9477484cc00a8c5549179f15c612066'
     OR (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM '22978d6b18040aa5c183e411411e5e8ce4457d912777629839956fc121881250' THEN
    RAISE EXCEPTION 'signed_boundary proof requires the ranked_snapshot proof bodies (20261130120413)';
  END IF;

  IF pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_signed_boundary_declaration_valid(jsonb)'
     ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_signed_boundary_holds(jsonb,integer,jsonb,text,integer,text,integer,integer,integer,integer)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'signed_boundary proof already exists';
  END IF;
END
$preflight$;

CREATE FUNCTION arena.leaderboard_exhaustion_signed_boundary_declaration_valid(
  p_declaration jsonb
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT COALESCE(
    -- The six required keys, with identity_merge and row_key_fallback_path optional.
    pg_catalog.array_to_string(arena.leaderboard_exhaustion_keys(p_declaration), ',') IN (
      'board_version,completeness_mode,end_signal,list_path,max_duplicate_rows,row_key_path',
      'board_version,completeness_mode,end_signal,identity_merge,list_path,max_duplicate_rows,row_key_path',
      'board_version,completeness_mode,end_signal,list_path,max_duplicate_rows,row_key_fallback_path,row_key_path',
      'board_version,completeness_mode,end_signal,identity_merge,list_path,max_duplicate_rows,row_key_fallback_path,row_key_path'
    )
    AND p_declaration->>'completeness_mode' = 'exhausted'
    AND pg_catalog.jsonb_typeof(p_declaration->'completeness_mode') = 'string'
    AND arena.leaderboard_exhaustion_path_valid(p_declaration->'list_path')
    AND arena.leaderboard_exhaustion_path_valid(p_declaration->'row_key_path')
    AND (
      NOT p_declaration ? 'row_key_fallback_path'
      OR arena.leaderboard_exhaustion_path_valid(p_declaration->'row_key_fallback_path')
    )
    -- No row read twice is ever tolerated.
    AND p_declaration->'max_duplicate_rows' = '0'::jsonb
    AND arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') =
        ARRAY['kind', 'value_column']
    AND p_declaration->'end_signal'->'kind' = '"signed_boundary"'::jsonb
    AND arena.leaderboard_exhaustion_keys(p_declaration->'end_signal'->'value_column') =
        ARRAY['list_path', 'match_path', 'match_value', 'value_path']
    AND arena.leaderboard_exhaustion_path_valid(
      p_declaration->'end_signal'->'value_column'->'list_path'
    )
    AND arena.leaderboard_exhaustion_path_valid(
      p_declaration->'end_signal'->'value_column'->'match_path'
    )
    AND arena.leaderboard_exhaustion_path_valid(
      p_declaration->'end_signal'->'value_column'->'value_path'
    )
    AND pg_catalog.jsonb_typeof(p_declaration->'end_signal'->'value_column'->'match_value') =
        'string'
    AND pg_catalog.length(p_declaration->'end_signal'->'value_column'->>'match_value')
        BETWEEN 1 AND 128
    AND p_declaration->'board_version' = '{"kind": "segment_reread"}'::jsonb
    AND (
      NOT p_declaration ? 'identity_merge'
      OR (
        arena.leaderboard_exhaustion_keys(p_declaration->'identity_merge') =
          ARRAY['identity_path', 'kind']
        AND p_declaration->'identity_merge'->'kind' = '"best_rank"'::jsonb
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'identity_merge'->'identity_path'
        )
      )
    ),
    false
  )
$function$;

CREATE FUNCTION arena.leaderboard_exhaustion_signed_boundary_holds(
  p_declaration jsonb,
  p_page_size integer,
  p_completeness jsonb,
  p_termination_reason text,
  p_source_page_count integer,
  p_population_report_state text,
  p_observed_population integer,
  p_accepted_population integer,
  p_rejected_row_count integer,
  p_deduplicated_row_count integer
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_pages jsonb;
  v_page_count integer;
  v_rows jsonb;
  v_scope jsonb;
  v_merge jsonb;
  v_board_version jsonb;
  v_rereads jsonb;
  v_in_scope bigint;
BEGIN
  IF NOT arena.leaderboard_exhaustion_signed_boundary_declaration_valid(p_declaration)
     OR p_completeness->'declaration' IS DISTINCT FROM p_declaration THEN
    RETURN false;
  END IF;

  -- identity_merge evidence is present exactly when the declaration merges.
  IF p_declaration ? 'identity_merge' THEN
    v_merge := p_completeness->'identity_merge';
    IF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
         'board_version', 'data_contract', 'declaration', 'identity_merge', 'pages',
         'row_keys', 'scope'
       ]
       OR arena.leaderboard_exhaustion_keys(v_merge) IS DISTINCT FROM
          ARRAY['identities', 'merged_rows']
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'identities')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'merged_rows') THEN
      RETURN false;
    END IF;
  ELSIF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
          'board_version', 'data_contract', 'declaration', 'pages', 'row_keys', 'scope'
        ] THEN
    RETURN false;
  END IF;

  -- Outcome facts: every segment stopped at its boundary, no reported total,
  -- nothing rejected, a non-empty board.
  IF p_termination_reason IS DISTINCT FROM 'cursor_exhausted'
     OR p_page_size IS NULL
     OR p_page_size < 1
     OR p_population_report_state IS DISTINCT FROM 'unknown'
     OR p_rejected_row_count IS DISTINCT FROM 0
     OR p_accepted_population IS NULL
     OR p_accepted_population < 1
     OR p_observed_population IS NULL
     OR p_deduplicated_row_count IS NULL THEN
    RETURN false;
  END IF;

  -- One segmented entry per source page, contiguous from one.
  v_pages := p_completeness->'pages';
  IF pg_catalog.jsonb_typeof(v_pages) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  v_page_count := pg_catalog.jsonb_array_length(v_pages);
  IF v_page_count < 2 OR v_page_count IS DISTINCT FROM p_source_page_count THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
     WHERE arena.leaderboard_exhaustion_keys(page.value) IS DISTINCT FROM ARRAY[
             'end_signal_value', 'in_scope_keys_sha256', 'in_scope_rows',
             'leading_in_scope_rows', 'order_breaks', 'ordinal', 'request_sha256',
             'response_sha256', 'row_count', 'row_keys_sha256', 'segment',
             'segment_page_index', 'version_token_sha256'
           ]
        OR pg_catalog.jsonb_typeof(page.value->'ordinal') IS DISTINCT FROM 'number'
        OR page.value->>'ordinal' IS DISTINCT FROM page.ordinal::text
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'request_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'response_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'row_keys_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'in_scope_keys_sha256')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'row_count')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'in_scope_rows')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'leading_in_scope_rows')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'order_breaks')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'segment_page_index')
        OR page.value->'segment' NOT IN ('1'::jsonb, '2'::jsonb)
        OR page.value->'end_signal_value' IS DISTINCT FROM 'null'::jsonb
        OR page.value->'version_token_sha256' IS DISTINCT FROM 'null'::jsonb
  ) THEN
    RETURN false;
  END IF;
  IF (
    SELECT pg_catalog.sum((page.value->>'row_count')::bigint)
      FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
  ) IS DISTINCT FROM p_observed_population::numeric THEN
    RETURN false;
  END IF;

  -- Segment 1 (descending) is read first, then segment 2 (ascending); both
  -- are present, and each segment's pages are numbered from one.
  IF (v_pages->0->>'segment')::integer IS DISTINCT FROM 1
     OR (v_pages->(v_page_count - 1)->>'segment')::integer IS DISTINCT FROM 2
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
         JOIN pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS later(value, ordinal)
           ON later.ordinal = page.ordinal + 1
        WHERE (later.value->>'segment')::integer < (page.value->>'segment')::integer
     )
     OR EXISTS (
       SELECT 1
         FROM (
           SELECT (page.value->>'segment_page_index')::integer AS segment_page_index,
                  pg_catalog.row_number() OVER (
                    PARTITION BY page.value->>'segment' ORDER BY page.ordinal
                  ) AS expected_index
             FROM pg_catalog.jsonb_array_elements(v_pages)
                  WITH ORDINALITY AS page(value, ordinal)
         ) AS numbered
        WHERE numbered.segment_page_index IS DISTINCT FROM numbered.expected_index::integer
     ) THEN
    RETURN false;
  END IF;

  -- Every page in order; every page before its segment's last full and
  -- wholly in scope; each segment's last page holds its boundary with no
  -- in-scope row after it.
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT page.value,
               page.ordinal = pg_catalog.max(page.ordinal) OVER (
                 PARTITION BY page.value->>'segment'
               ) AS is_last
          FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
      ) AS segment_page
     WHERE (segment_page.value->>'order_breaks')::integer <> 0
        OR (segment_page.value->>'leading_in_scope_rows')::integer >
           (segment_page.value->>'in_scope_rows')::integer
        OR (segment_page.value->>'in_scope_rows')::integer >
           (segment_page.value->>'row_count')::integer
        OR (segment_page.value->>'row_count')::integer > p_page_size
        OR (
          NOT segment_page.is_last
          AND (
            (segment_page.value->>'row_count')::integer IS DISTINCT FROM p_page_size
            OR (segment_page.value->>'in_scope_rows')::integer IS DISTINCT FROM
               (segment_page.value->>'row_count')::integer
            OR (segment_page.value->>'leading_in_scope_rows')::integer IS DISTINCT FROM
               (segment_page.value->>'row_count')::integer
          )
        )
        OR (
          segment_page.is_last
          AND (
            (segment_page.value->>'leading_in_scope_rows')::integer IS DISTINCT FROM
              (segment_page.value->>'in_scope_rows')::integer
            OR (segment_page.value->>'leading_in_scope_rows')::integer >=
               (segment_page.value->>'row_count')::integer
          )
        )
  ) THEN
    RETURN false;
  END IF;

  -- The in-scope rows and the rows past the boundaries make up the observed rows.
  v_in_scope := (
    SELECT pg_catalog.sum((page.value->>'in_scope_rows')::bigint)
      FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
  );
  v_scope := p_completeness->'scope';
  IF arena.leaderboard_exhaustion_keys(v_scope) IS DISTINCT FROM
       ARRAY['excluded_rows', 'in_scope_rows']
     OR NOT arena.leaderboard_exhaustion_count_valid(v_scope->'in_scope_rows')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_scope->'excluded_rows')
     OR (v_scope->>'in_scope_rows')::bigint IS DISTINCT FROM v_in_scope
     OR (v_scope->>'in_scope_rows')::bigint + (v_scope->>'excluded_rows')::bigint
        IS DISTINCT FROM p_observed_population::bigint THEN
    RETURN false;
  END IF;

  -- The in-scope rows were each read once; the outcome accepted exactly them
  -- (or one per identity, the rest merged and deduplicated).
  v_rows := p_completeness->'row_keys';
  IF arena.leaderboard_exhaustion_keys(v_rows) IS DISTINCT FROM
       ARRAY['distinct', 'duplicate', 'observed']
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'observed')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'distinct')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'duplicate')
     OR (v_rows->>'observed')::bigint IS DISTINCT FROM v_in_scope
     OR (v_rows->>'duplicate')::integer IS DISTINCT FROM 0
     OR (v_rows->>'distinct')::integer IS DISTINCT FROM (v_rows->>'observed')::integer THEN
    RETURN false;
  END IF;
  -- The outcome's population identity (observed = accepted + rejected +
  -- deduplicated, a CHECK on the worker-gate-pinned outcomes table) carries
  -- the rows past the boundaries as deduplicated: its count must equal the
  -- excluded rows plus the merged rows the block records.
  IF v_merge IS NULL THEN
    IF (v_rows->>'distinct')::integer IS DISTINCT FROM p_accepted_population
       OR p_deduplicated_row_count::bigint IS DISTINCT FROM
          (v_scope->>'excluded_rows')::bigint THEN
      RETURN false;
    END IF;
  ELSIF (v_merge->>'identities')::integer IS DISTINCT FROM p_accepted_population
     OR (v_merge->>'identities')::integer > (v_rows->>'distinct')::integer
     OR (v_merge->>'merged_rows')::integer IS DISTINCT FROM
        (v_rows->>'distinct')::integer - (v_merge->>'identities')::integer
     OR p_deduplicated_row_count::bigint IS DISTINCT FROM
        (v_merge->>'merged_rows')::bigint + (v_scope->>'excluded_rows')::bigint THEN
    RETURN false;
  END IF;

  -- Each segment's first page and, when it is another page, its boundary
  -- page, read again after both segments: 2xx, the same in-scope rows in the
  -- same order, the boundary at the same place, in segment then page order.
  v_board_version := p_completeness->'board_version';
  v_rereads := v_board_version->'rereads';
  IF arena.leaderboard_exhaustion_keys(v_board_version) IS DISTINCT FROM ARRAY['kind', 'rereads']
     OR v_board_version->'kind' IS DISTINCT FROM '"segment_reread"'::jsonb
     OR pg_catalog.jsonb_typeof(v_rereads) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF EXISTS (
    WITH expected AS (
      SELECT page.value,
             pg_catalog.row_number() OVER (ORDER BY page.ordinal) AS position
        FROM (
          SELECT page.value,
                 page.ordinal,
                 pg_catalog.min(page.ordinal) OVER segment_window AS first_ordinal,
                 pg_catalog.max(page.ordinal) OVER segment_window AS last_ordinal
            FROM pg_catalog.jsonb_array_elements(v_pages)
                 WITH ORDINALITY AS page(value, ordinal)
          WINDOW segment_window AS (PARTITION BY page.value->>'segment')
        ) AS page
       WHERE page.ordinal = page.first_ordinal OR page.ordinal = page.last_ordinal
    ), actual AS (
      SELECT reread.value, reread.position
        FROM pg_catalog.jsonb_array_elements(v_rereads)
             WITH ORDINALITY AS reread(value, position)
    )
    SELECT 1
      FROM expected
      FULL JOIN actual ON actual.position = expected.position
     WHERE expected.value IS NULL
        OR actual.value IS NULL
        OR arena.leaderboard_exhaustion_keys(actual.value) IS DISTINCT FROM ARRAY[
             'http_status', 'in_scope_keys_sha256', 'leading_in_scope_rows',
             'request_sha256', 'response_sha256', 'segment', 'segment_page_index'
           ]
        OR NOT arena.leaderboard_exhaustion_sha256_valid(actual.value->'request_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(actual.value->'response_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(actual.value->'in_scope_keys_sha256')
        OR NOT arena.leaderboard_exhaustion_count_valid(actual.value->'http_status')
        OR NOT arena.leaderboard_exhaustion_count_valid(actual.value->'leading_in_scope_rows')
        OR (actual.value->>'http_status')::integer NOT BETWEEN 200 AND 299
        OR actual.value->'segment' IS DISTINCT FROM expected.value->'segment'
        OR actual.value->'segment_page_index' IS DISTINCT FROM
           expected.value->'segment_page_index'
        OR actual.value->'leading_in_scope_rows' IS DISTINCT FROM
           expected.value->'leading_in_scope_rows'
        OR actual.value->'in_scope_keys_sha256' IS DISTINCT FROM
           expected.value->'in_scope_keys_sha256'
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END
$function$;

CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT CASE
    -- signed_boundary goes only with segment_reread (20261130132622).
    WHEN p_declaration->'end_signal'->>'kind' = 'signed_boundary'
      OR p_declaration->'board_version'->>'kind' = 'segment_reread' THEN
      arena.leaderboard_exhaustion_signed_boundary_declaration_valid(p_declaration)
    ELSE COALESCE(
    (
      arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
        'board_version', 'completeness_mode', 'end_signal', 'list_path',
        'max_duplicate_rows', 'row_key_path'
      ]
      OR (
        -- One ranked row per identity: only with a reported total that the
        -- rows must equal, and no duplicate row tolerated.
        arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
          'board_version', 'completeness_mode', 'end_signal', 'identity_merge',
          'list_path', 'max_duplicate_rows', 'row_key_path'
        ]
        AND arena.leaderboard_exhaustion_keys(p_declaration->'identity_merge') =
            ARRAY['identity_path', 'kind']
        AND p_declaration->'identity_merge'->'kind' = '"best_rank"'::jsonb
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'identity_merge'->'identity_path'
        )
        AND p_declaration->'board_version'->>'kind' = 'reported_total_drift'
        AND p_declaration->'max_duplicate_rows' = '0'::jsonb
      )
      OR (
        -- A ranked snapshot with anonymous placeholder rows (bitfinex): only
        -- with a short_page end, a first-page re-read and no duplicate row.
        arena.leaderboard_exhaustion_keys(p_declaration) = ARRAY[
          'board_version', 'completeness_mode', 'end_signal', 'list_path',
          'max_duplicate_rows', 'ranked_snapshot', 'row_key_path'
        ]
        AND arena.leaderboard_exhaustion_keys(p_declaration->'ranked_snapshot') =
            ARRAY['kind', 'placeholder_keys', 'rank_path', 'timestamp_path']
        AND p_declaration->'ranked_snapshot'->'kind' = '"contiguous_rank"'::jsonb
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'ranked_snapshot'->'timestamp_path'
        )
        AND arena.leaderboard_exhaustion_path_valid(
          p_declaration->'ranked_snapshot'->'rank_path'
        )
        AND pg_catalog.jsonb_typeof(p_declaration->'ranked_snapshot'->'placeholder_keys') = 'array'
        AND pg_catalog.jsonb_array_length(p_declaration->'ranked_snapshot'->'placeholder_keys')
            BETWEEN 1 AND 8
        AND NOT EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              p_declaration->'ranked_snapshot'->'placeholder_keys'
            ) AS placeholder(value)
           WHERE pg_catalog.jsonb_typeof(placeholder.value) IS DISTINCT FROM 'string'
              OR pg_catalog.length(placeholder.value #>> '{}') NOT BETWEEN 1 AND 256
        )
        AND p_declaration->'end_signal' = '{"kind": "short_page"}'::jsonb
        AND p_declaration->'board_version' = '{"kind": "first_page_reread"}'::jsonb
        AND p_declaration->'max_duplicate_rows' = '0'::jsonb
      )
    )
    AND p_declaration->>'completeness_mode' = 'exhausted'
    AND pg_catalog.jsonb_typeof(p_declaration->'completeness_mode') = 'string'
    -- The row array may be the payload itself (gtrade): [] names the root.
    AND (
      p_declaration->'list_path' = '[]'::jsonb
      OR arena.leaderboard_exhaustion_path_valid(p_declaration->'list_path')
    )
    AND arena.leaderboard_exhaustion_path_valid(p_declaration->'row_key_path')
    AND arena.leaderboard_exhaustion_count_valid(p_declaration->'max_duplicate_rows')
    AND CASE p_declaration->'end_signal'->>'kind'
      WHEN 'flag' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') =
          ARRAY['end_values', 'kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'end_signal'->'path')
        AND pg_catalog.jsonb_typeof(p_declaration->'end_signal'->'end_values') = 'array'
        AND pg_catalog.jsonb_array_length(p_declaration->'end_signal'->'end_values')
            BETWEEN 1 AND 8
        AND NOT EXISTS (
          SELECT 1
            FROM pg_catalog.jsonb_array_elements(
              p_declaration->'end_signal'->'end_values'
            ) AS end_value(value)
           WHERE NOT arena.leaderboard_exhaustion_scalar_valid(end_value.value)
        )
      WHEN 'page_count' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') = ARRAY['kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'end_signal'->'path')
      WHEN 'short_page' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'end_signal') = ARRAY['kind']
      ELSE false
    END
    AND CASE p_declaration->'board_version'->>'kind'
      WHEN 'token' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') = ARRAY['kind', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'board_version'->'path')
      WHEN 'first_page_reread' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') = ARRAY['kind']
      WHEN 'reported_total_drift' THEN
        arena.leaderboard_exhaustion_keys(p_declaration->'board_version') =
          ARRAY['kind', 'max_drift_bps', 'path']
        AND arena.leaderboard_exhaustion_path_valid(p_declaration->'board_version'->'path')
        AND arena.leaderboard_exhaustion_count_valid(
          p_declaration->'board_version'->'max_drift_bps'
        )
        -- At most 1% of the board.
        AND (p_declaration->'board_version'->>'max_drift_bps')::integer <= 100
      ELSE false
    END,
    false
  )
  END
$function$;

CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_completeness_holds(
  p_source_id smallint,
  p_completeness jsonb,
  p_termination_reason text,
  p_source_page_count integer,
  p_population_report_state text,
  p_observed_population integer,
  p_accepted_population integer,
  p_rejected_row_count integer,
  p_deduplicated_row_count integer
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_declaration jsonb;
  v_page_size integer;
  v_pages jsonb;
  v_page_count integer;
  v_last jsonb;
  v_rows jsonb;
  v_board_version jsonb;
  v_reread jsonb;
  v_end_values jsonb;
  v_totals jsonb;
  v_allowance bigint;
  v_merge jsonb;
  v_snapshot jsonb;
BEGIN
  IF p_completeness->>'data_contract' IS DISTINCT FROM
       'arena.ingest.leaderboard-exhaustion-completeness@1' THEN
    RETURN false;
  END IF;

  SELECT contract.declaration, source_row.page_size
    INTO v_declaration, v_page_size
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE contract.source_id = p_source_id;
  IF NOT FOUND OR p_completeness->'declaration' IS DISTINCT FROM v_declaration THEN
    RETURN false;
  END IF;

  -- signed_boundary: the non-zero population of a two-segment board (20261130132622).
  IF v_declaration->'end_signal'->>'kind' = 'signed_boundary' THEN
    RETURN arena.leaderboard_exhaustion_signed_boundary_holds(
      v_declaration,
      v_page_size,
      p_completeness,
      p_termination_reason,
      p_source_page_count,
      p_population_report_state,
      p_observed_population,
      p_accepted_population,
      p_rejected_row_count,
      p_deduplicated_row_count
    );
  END IF;

  -- identity_merge evidence is present exactly when the declaration merges
  -- identities; every other declaration keeps the five-key block.
  IF v_declaration ? 'identity_merge' THEN
    v_merge := p_completeness->'identity_merge';
    IF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
         'board_version', 'data_contract', 'declaration', 'identity_merge', 'pages', 'row_keys'
       ]
       OR arena.leaderboard_exhaustion_keys(v_merge) IS DISTINCT FROM
          ARRAY['identities', 'merged_rows']
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'identities')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_merge->'merged_rows') THEN
      RETURN false;
    END IF;
  ELSIF v_declaration ? 'ranked_snapshot' THEN
    -- ranked_snapshot evidence is present exactly when the declaration ranks
    -- a snapshot: placeholder rows, timestamps and ranks over every row.
    v_snapshot := p_completeness->'ranked_snapshot';
    IF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
         'board_version', 'data_contract', 'declaration', 'pages', 'ranked_snapshot', 'row_keys'
       ]
       OR arena.leaderboard_exhaustion_keys(v_snapshot) IS DISTINCT FROM ARRAY[
         'distinct_ranks', 'latest_timestamp', 'placeholder_rows', 'rank_max', 'rank_min',
         'snapshot_timestamps'
       ]
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'placeholder_rows')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'snapshot_timestamps')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'rank_min')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'rank_max')
       OR NOT arena.leaderboard_exhaustion_count_valid(v_snapshot->'distinct_ranks')
       -- A millisecond timestamp exceeds the nine-digit counts.
       OR pg_catalog.jsonb_typeof(v_snapshot->'latest_timestamp') IS DISTINCT FROM 'number'
       OR (v_snapshot->'latest_timestamp' #>> '{}') !~ '^[1-9][0-9]{0,15}$' THEN
      RETURN false;
    END IF;
  ELSIF arena.leaderboard_exhaustion_keys(p_completeness) IS DISTINCT FROM ARRAY[
          'board_version', 'data_contract', 'declaration', 'pages', 'row_keys'
        ] THEN
    RETURN false;
  END IF;

  -- Outcome facts: no reported total, nothing rejected, a non-empty board.
  IF p_population_report_state IS DISTINCT FROM 'unknown'
     OR p_rejected_row_count IS DISTINCT FROM 0
     OR p_accepted_population IS NULL
     OR p_accepted_population < 1
     OR p_observed_population IS NULL
     OR p_deduplicated_row_count IS NULL THEN
    RETURN false;
  END IF;

  -- One entry per source page, contiguous from one.
  v_pages := p_completeness->'pages';
  IF pg_catalog.jsonb_typeof(v_pages) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  v_page_count := pg_catalog.jsonb_array_length(v_pages);
  IF v_page_count < 1 OR v_page_count IS DISTINCT FROM p_source_page_count THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
     WHERE arena.leaderboard_exhaustion_keys(page.value) IS DISTINCT FROM ARRAY[
             'end_signal_value', 'ordinal', 'request_sha256', 'response_sha256',
             'row_count', 'row_keys_sha256', 'version_token_sha256'
           ]
        OR pg_catalog.jsonb_typeof(page.value->'ordinal') IS DISTINCT FROM 'number'
        OR page.value->>'ordinal' IS DISTINCT FROM page.ordinal::text
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'request_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'response_sha256')
        OR NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'row_keys_sha256')
        OR NOT arena.leaderboard_exhaustion_count_valid(page.value->'row_count')
        OR NOT arena.leaderboard_exhaustion_scalar_valid(page.value->'end_signal_value')
  ) THEN
    RETURN false;
  END IF;
  IF (
    SELECT pg_catalog.sum((page.value->>'row_count')::bigint)
      FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
  ) IS DISTINCT FROM p_observed_population::numeric THEN
    RETURN false;
  END IF;
  v_last := v_pages->(v_page_count - 1);

  -- Cross-page row identity.
  v_rows := p_completeness->'row_keys';
  IF arena.leaderboard_exhaustion_keys(v_rows) IS DISTINCT FROM
       ARRAY['distinct', 'duplicate', 'observed']
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'observed')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'distinct')
     OR NOT arena.leaderboard_exhaustion_count_valid(v_rows->'duplicate')
     -- ranked_snapshot: row_keys counts the identity rows; with the
     -- placeholder rows they make up every observed row.
     OR (v_rows->>'observed')::integer
        + COALESCE((v_snapshot->>'placeholder_rows')::integer, 0)
        IS DISTINCT FROM p_observed_population
     OR (v_rows->>'duplicate')::integer IS DISTINCT FROM
        (v_rows->>'observed')::integer - (v_rows->>'distinct')::integer
     OR (v_rows->>'duplicate')::integer > (v_declaration->>'max_duplicate_rows')::integer THEN
    RETURN false;
  END IF;
  IF v_snapshot IS NOT NULL THEN
    -- One snapshot ranked exactly 1..N over every row (placeholders included),
    -- no identity read twice, and the only rows not accepted are the
    -- placeholders: counted apart, never rejected.
    IF (v_rows->>'duplicate')::integer IS DISTINCT FROM 0
       OR (v_rows->>'distinct')::integer IS DISTINCT FROM p_accepted_population
       OR (v_snapshot->>'placeholder_rows')::integer IS DISTINCT FROM p_deduplicated_row_count
       OR (v_snapshot->>'snapshot_timestamps')::integer IS DISTINCT FROM 1
       OR (v_snapshot->>'rank_min')::integer IS DISTINCT FROM 1
       OR (v_snapshot->>'rank_max')::integer IS DISTINCT FROM p_observed_population
       OR (v_snapshot->>'distinct_ranks')::integer IS DISTINCT FROM p_observed_population
       OR v_declaration->'max_duplicate_rows' IS DISTINCT FROM '0'::jsonb
       OR v_declaration->'end_signal'->>'kind' IS DISTINCT FROM 'short_page'
       OR v_declaration->'board_version'->>'kind' IS DISTINCT FROM 'first_page_reread' THEN
      RETURN false;
    END IF;
  ELSIF v_merge IS NULL THEN
    -- One ranked row per row key (every declaration without identity_merge).
    IF (v_rows->>'distinct')::integer IS DISTINCT FROM p_accepted_population
       OR (v_rows->>'duplicate')::integer IS DISTINCT FROM p_deduplicated_row_count THEN
      RETURN false;
    END IF;
  ELSIF (v_rows->>'duplicate')::integer IS DISTINCT FROM 0
     OR v_declaration->'board_version'->>'kind' IS DISTINCT FROM 'reported_total_drift'
     OR (v_merge->>'identities')::integer < 1
     OR (v_merge->>'identities')::integer > (v_rows->>'distinct')::integer
     OR (v_merge->>'identities')::integer IS DISTINCT FROM p_accepted_population
     OR (v_merge->>'merged_rows')::integer IS DISTINCT FROM
        (v_rows->>'distinct')::integer - (v_merge->>'identities')::integer
     OR (v_merge->>'merged_rows')::integer IS DISTINCT FROM p_deduplicated_row_count THEN
    -- One ranked row per identity: every row read once, and the only rows the
    -- capture drops are those merged into their identity's best-ranked row.
    RETURN false;
  END IF;

  -- The declared end signal: "more" on every page but the last, "end" on the last.
  CASE v_declaration->'end_signal'->>'kind'
    WHEN 'flag' THEN
      v_end_values := v_declaration->'end_signal'->'end_values';
      IF NOT (v_end_values @> pg_catalog.jsonb_build_array(v_last->'end_signal_value'))
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
            WHERE page.ordinal < v_page_count
              AND v_end_values @> pg_catalog.jsonb_build_array(page.value->'end_signal_value')
         )
         OR NOT (
           (p_termination_reason = 'cursor_exhausted' AND (v_last->>'row_count')::integer > 0)
           OR (p_termination_reason = 'empty_page' AND (v_last->>'row_count')::integer = 0)
         ) THEN
        RETURN false;
      END IF;
    WHEN 'page_count' THEN
      IF p_termination_reason IS DISTINCT FROM 'reported_page_count_reached'
         OR (v_last->>'row_count')::integer < 1
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'end_signal_value' IS DISTINCT FROM pg_catalog.to_jsonb(v_page_count)
         ) THEN
        RETURN false;
      END IF;
    WHEN 'short_page' THEN
      IF v_page_size IS NULL
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) WITH ORDINALITY AS page(value, ordinal)
            WHERE page.value->'end_signal_value' IS DISTINCT FROM 'null'::jsonb
               OR (
                 page.ordinal < v_page_count
                 AND (page.value->>'row_count')::integer IS DISTINCT FROM v_page_size
               )
         )
         OR NOT (
           (
             p_termination_reason = 'short_page'
             AND (v_last->>'row_count')::integer BETWEEN 1 AND v_page_size - 1
           )
           OR (p_termination_reason = 'empty_page' AND (v_last->>'row_count')::integer = 0)
         ) THEN
        RETURN false;
      END IF;
    ELSE
      RETURN false;
  END CASE;

  -- Board stability.
  v_board_version := p_completeness->'board_version';
  CASE v_declaration->'board_version'->>'kind'
    WHEN 'token' THEN
      IF v_board_version IS DISTINCT FROM '{"kind": "token"}'::jsonb
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE NOT arena.leaderboard_exhaustion_sha256_valid(page.value->'version_token_sha256')
         )
         OR (
           SELECT pg_catalog.count(DISTINCT page.value->>'version_token_sha256')
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
         ) IS DISTINCT FROM 1 THEN
        RETURN false;
      END IF;
    WHEN 'first_page_reread' THEN
      v_reread := v_board_version->'reread';
      IF arena.leaderboard_exhaustion_keys(v_board_version) IS DISTINCT FROM ARRAY['kind', 'reread']
         OR v_board_version->>'kind' IS DISTINCT FROM 'first_page_reread'
         OR arena.leaderboard_exhaustion_keys(v_reread) IS DISTINCT FROM ARRAY[
              'http_status', 'request_sha256', 'response_sha256', 'row_keys_sha256'
            ]
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'request_sha256')
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'response_sha256')
         OR NOT arena.leaderboard_exhaustion_sha256_valid(v_reread->'row_keys_sha256')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_reread->'http_status')
         OR (v_reread->>'http_status')::integer NOT BETWEEN 200 AND 299
         OR v_reread->'row_keys_sha256' IS DISTINCT FROM v_pages->0->'row_keys_sha256'
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'version_token_sha256' IS DISTINCT FROM 'null'::jsonb
         ) THEN
        RETURN false;
      END IF;
    WHEN 'reported_total_drift' THEN
      -- A live board: the total every page reports, the distinct rows against
      -- the last total, and the duplicate rows each stay within the declared
      -- share of the last total, never above max_duplicate_rows.
      v_totals := v_board_version->'reported_totals';
      IF arena.leaderboard_exhaustion_keys(v_board_version) IS DISTINCT FROM
           ARRAY['kind', 'reported_totals']
         OR v_board_version->>'kind' IS DISTINCT FROM 'reported_total_drift'
         OR arena.leaderboard_exhaustion_keys(v_totals) IS DISTINCT FROM
            ARRAY['last', 'max', 'min']
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'min')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'max')
         OR NOT arena.leaderboard_exhaustion_count_valid(v_totals->'last')
         OR (v_totals->>'last')::integer NOT BETWEEN
            (v_totals->>'min')::integer AND (v_totals->>'max')::integer THEN
        RETURN false;
      END IF;
      -- identity_merge declares max_duplicate_rows 0 and forbids any duplicate
      -- and any distinct-vs-total gap on its own (below); the drift share then
      -- bounds only how far the reported total may move between pages.
      v_allowance := CASE WHEN v_merge IS NULL THEN LEAST(
        (v_totals->>'last')::bigint
          * (v_declaration->'board_version'->>'max_drift_bps')::bigint / 10000,
        (v_declaration->>'max_duplicate_rows')::bigint
      ) ELSE
        (v_totals->>'last')::bigint
          * (v_declaration->'board_version'->>'max_drift_bps')::bigint / 10000
      END;
      -- A NULL allowance must refuse, never fall through to true.
      IF v_allowance IS NULL
         OR (v_totals->>'max')::bigint - (v_totals->>'min')::bigint > v_allowance
         OR pg_catalog.abs((v_totals->>'last')::bigint - (v_rows->>'distinct')::bigint) >
            v_allowance
         OR (v_rows->>'duplicate')::bigint > v_allowance
         -- identity_merge: the rows equal the last reported total exactly.
         OR (
           v_merge IS NOT NULL
           AND (v_rows->>'distinct')::bigint IS DISTINCT FROM (v_totals->>'last')::bigint
         )
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
            WHERE page.value->'version_token_sha256' IS DISTINCT FROM 'null'::jsonb
         ) THEN
        RETURN false;
      END IF;
    ELSE
      RETURN false;
  END CASE;

  RETURN true;
END
$function$;

ALTER FUNCTION arena.leaderboard_exhaustion_signed_boundary_declaration_valid(jsonb)
  OWNER TO postgres;
ALTER FUNCTION arena.leaderboard_exhaustion_signed_boundary_holds(
  jsonb, integer, jsonb, text, integer, text, integer, integer, integer, integer
) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.leaderboard_exhaustion_signed_boundary_declaration_valid(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION arena.leaderboard_exhaustion_signed_boundary_holds(
  jsonb, integer, jsonb, text, integer, text, integer, integer, integer, integer
) FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  -- Every contract registered before stays valid, and none is signed_boundary.
  IF EXISTS (
    SELECT 1
      FROM arena.leaderboard_exhaustion_contracts AS contract
     WHERE NOT arena.leaderboard_exhaustion_declaration_valid(contract.declaration)
        OR contract.declaration->'end_signal'->>'kind' = 'signed_boundary'
  ) THEN
    RAISE EXCEPTION 'signed_boundary proof postflight failed';
  END IF;
END
$postflight$;

COMMIT;
