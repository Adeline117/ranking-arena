-- Rollback of 20261217211808_hide_declined_positions_in_records_page.sql.
-- Restores, verbatim, the body it replaced:
--   public.arena_records_page (20260804042000, ccac4055: legacy position
--   history fail-closed, current positions always shown).
-- After the rollback a trader whose positions the source declined as not
-- public shows the stored snapshot again (#843); the worker's
-- arena.traders.meta.positions_declined_at keys stay and are read by nothing.
-- No table, grant, owner or caller changes; same OID. Refuses when the
-- current body is neither this migration's nor the restored one. A second
-- run, after the rollback, is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
  v_sha256 text;
  v_named_count integer;
BEGIN
  SELECT pg_catalog.count(*)::integer
    INTO STRICT v_named_count
    FROM pg_catalog.pg_proc AS function_row
    JOIN pg_catalog.pg_namespace AS namespace_row
      ON namespace_row.oid = function_row.pronamespace
   WHERE namespace_row.nspname = 'public'
     AND function_row.proname = 'arena_records_page';
  IF v_named_count <> 1 THEN
    RAISE EXCEPTION 'public.arena_records_page overload set drifted';
  END IF;

  SELECT function_row.* INTO STRICT v_row
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'public.arena_records_page(text,text,text,integer,text,integer)');
  -- The postflight proves the replacement kept this OID.
  PERFORM pg_catalog.set_config('arena.records_page_oid', v_row.oid::text, true);
  v_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_sha256 NOT IN (
    -- 20261217211808
    '47564b0238466bfbef3936620dcaf89757dcef1d9003fc78c50df0ff2c289e19',
    -- 20260804042000 (already rolled back)
    'ccac40558ee03e98967fe74dd8380484d124fac06ccc18c0ddee14fef3730e7d'
  )
     OR v_row.prokind <> 'f'
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proretset
     OR v_row.prorettype <> 'pg_catalog.jsonb'::pg_catalog.regtype
     OR v_row.proargnames IS DISTINCT FROM
          ARRAY['p_source','p_trader','p_kind','p_tf','p_cursor','p_limit']::pg_catalog.text[]
     OR v_row.pronargdefaults <> 3
     OR v_row.proconfig IS DISTINCT FROM
          ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[] THEN
    RAISE EXCEPTION
      'public.arena_records_page is neither the 20261217211808 body nor the restored one: %', v_sha256;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.arena_records_page(
  p_source text,
  p_trader text,
  p_kind text,
  p_tf int DEFAULT NULL,
  p_cursor text DEFAULT NULL,
  p_limit int DEFAULT 50
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_trader_id bigint;
  v_currency text;
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_cursor_ts timestamptz;
  v_cursor_hash text;
  v_rows jsonb;
  v_count int;
  v_last_ts timestamptz;
  v_last_hash text;
  v_as_of timestamptz;
  v_source_as_of timestamptz;
  v_published_at timestamptz;
  v_source_meta jsonb;
  v_positions_delay_hours numeric;
BEGIN
  IF p_kind = 'copiers' THEN
    RAISE EXCEPTION 'copier records are aggregate-only; use arena_copier_aggregate';
  END IF;
  IF p_kind NOT IN ('positions', 'position_history', 'orders', 'transfers') THEN
    RAISE EXCEPTION 'unknown record kind: %', p_kind;
  END IF;

  SELECT t.id, s.currency, s.meta
    INTO v_trader_id, v_currency, v_source_meta
    FROM arena.traders t
    JOIN arena.sources s ON s.id = t.source_id
   WHERE s.slug = p_source AND t.exchange_trader_id = p_trader;
  IF v_trader_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_kind = 'position_history' THEN
    RETURN pg_catalog.jsonb_build_object(
      'rows', '[]'::pg_catalog.jsonb,
      'nextCursor', NULL::pg_catalog.text,
      'asOf', NULL::pg_catalog.timestamptz,
      'sourceAsOf', NULL::pg_catalog.timestamptz,
      'observedAt', NULL::pg_catalog.timestamptz,
      'publishedAt', NULL::pg_catalog.timestamptz,
      'currency', v_currency,
      'completeness', pg_catalog.jsonb_build_object(
        'state', 'unknown',
        'reason', 'history_evidence_not_bound'
      )
    );
  END IF;

  -- Only an explicit numeric, non-negative source contract makes the stored
  -- effective time safe to expose as source time. Older Tier-D writers used
  -- observation time as the fallback `as_of` when this key was absent.
  IF pg_catalog.jsonb_typeof(v_source_meta->'positions_delay_hours') = 'number' THEN
    v_positions_delay_hours :=
      (v_source_meta->>'positions_delay_hours')::pg_catalog.numeric;
  END IF;

  IF p_cursor IS NOT NULL AND p_cursor <> '' THEN
    v_cursor_ts := split_part(p_cursor, '|', 1)::timestamptz;
    v_cursor_hash := split_part(p_cursor, '|', 2);
  END IF;

  IF p_kind = 'positions' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'symbol', symbol, 'side', side, 'leverage', leverage,
             'size', size, 'entry_price', entry_price,
             'mark_price', mark_price, 'unrealized_pnl', unrealized_pnl,
             -- 逐图核对: margin / mode / notional (raw), roe% derived
             'margin', COALESCE(arena.jnum(raw->>'collateral'),
                                arena.jnum(raw->>'isolatedWallet'),
                                arena.jnum(raw->>'marginBalance'),
                                arena.jnum(raw->>'margin')),
             'margin_mode', arena.jmargin_mode(raw),
             'notional', COALESCE(arena.jnum(raw->>'notionalValue'),
                                  arena.jnum(raw->>'notional')),
             'roe', CASE WHEN COALESCE(arena.jnum(raw->>'collateral'),
                                       arena.jnum(raw->>'isolatedWallet'),
                                       arena.jnum(raw->>'marginBalance')) > 0
                         THEN round(unrealized_pnl / COALESCE(arena.jnum(raw->>'collateral'),
                                       arena.jnum(raw->>'isolatedWallet'),
                                       arena.jnum(raw->>'marginBalance')) * 100, 2) END,
             'currency', currency, 'as_of', as_of
           ) ORDER BY abs(COALESCE(unrealized_pnl, 0)) DESC),
           '[]'::jsonb),
           count(*), max(as_of), max(snapshot_at)
      INTO v_rows, v_count, v_as_of, v_published_at
      FROM (SELECT * FROM arena.positions_current
             WHERE trader_id = v_trader_id
             LIMIT v_limit) pc;
    v_source_as_of := CASE
      WHEN v_positions_delay_hours >= 0 THEN v_as_of
      ELSE NULL
    END;
    RETURN jsonb_build_object(
      'rows', v_rows,
      'nextCursor', NULL,
      -- Deprecated compatibility alias. It is nullable and never a request clock.
      'asOf', v_source_as_of,
      'sourceAsOf', v_source_as_of,
      'observedAt', NULL::pg_catalog.timestamptz,
      'publishedAt', v_published_at,
      'currency', v_currency);

  ELSIF p_kind = 'orders' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'ts', ts, 'kind', kind, 'symbol', symbol, 'side', side,
             'price', price, 'qty', qty, 'currency', currency,
             -- 逐图核对: realized pnl + notional value (raw, per-source spellings)
             'realized_pnl', COALESCE(arena.jnum(raw->>'totalPnl'),
                                      arena.jnum(raw->>'realizedPnl'),
                                      arena.jnum(raw->>'pnl'),
                                      arena.jnum(raw->>'pnl_net')),
             'notional', COALESCE(arena.jnum(raw->>'totalAmount'),
                                  arena.jnum(raw->>'notionalValue'),
                                  arena.jnum(raw->>'indexValue'))
           ) ORDER BY ts DESC, dedupe_hash DESC), '[]'::jsonb),
           count(*),
           (array_agg(ts ORDER BY ts ASC, dedupe_hash ASC))[1],
           (array_agg(dedupe_hash ORDER BY ts ASC, dedupe_hash ASC))[1]
      INTO v_rows, v_count, v_last_ts, v_last_hash
      FROM (SELECT * FROM arena.order_records
             WHERE trader_id = v_trader_id
               AND (v_cursor_ts IS NULL
                    OR (ts, dedupe_hash) < (v_cursor_ts, v_cursor_hash))
             ORDER BY ts DESC, dedupe_hash DESC
             LIMIT v_limit) o;

  ELSE -- transfers
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'ts', ts, 'direction', direction, 'asset', asset,
             'amount', amount, 'currency', currency
           ) ORDER BY ts DESC, dedupe_hash DESC), '[]'::jsonb),
           count(*),
           (array_agg(ts ORDER BY ts ASC, dedupe_hash ASC))[1],
           (array_agg(dedupe_hash ORDER BY ts ASC, dedupe_hash ASC))[1]
      INTO v_rows, v_count, v_last_ts, v_last_hash
      FROM (SELECT * FROM arena.transfer_history
             WHERE trader_id = v_trader_id
               AND (v_cursor_ts IS NULL
                    OR (ts, dedupe_hash) < (v_cursor_ts, v_cursor_hash))
             ORDER BY ts DESC, dedupe_hash DESC
             LIMIT v_limit) tr;
  END IF;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'nextCursor', CASE WHEN v_count = v_limit
                       THEN v_last_ts::text || '|' || v_last_hash
                       ELSE NULL END,
    -- Event time is row identity, not evidence of capture/publication time.
    'asOf', NULL::pg_catalog.timestamptz,
    'sourceAsOf', NULL::pg_catalog.timestamptz,
    'observedAt', NULL::pg_catalog.timestamptz,
    'publishedAt', NULL::pg_catalog.timestamptz,
    'currency', v_currency);
END;
$function$;

ALTER FUNCTION public.arena_records_page(text, text, text, int, text, int)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_records_page(text, text, text, int, text, int)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_records_page(text, text, text, int, text, int)
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.arena_records_page(text, text, text, int, text, int) IS
  'Record page reader with legacy position history fail-closed as empty/unknown. Reopening requires a parser-conservation receipt-bound projection.';

DO $postflight$
DECLARE
  v_row pg_catalog.pg_proc%ROWTYPE;
  v_sha256 text;
BEGIN
  SELECT function_row.* INTO STRICT v_row
    FROM pg_catalog.pg_proc AS function_row
   WHERE function_row.oid = pg_catalog.to_regprocedure(
           'public.arena_records_page(text,text,text,integer,text,integer)');
  v_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex');
  IF v_sha256 <> 'ccac40558ee03e98967fe74dd8380484d124fac06ccc18c0ddee14fef3730e7d'
     OR v_row.oid::text IS DISTINCT FROM pg_catalog.current_setting('arena.records_page_oid', true)
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR NOT v_row.prosecdef
     OR v_row.provolatile <> 's'
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
     OR NOT pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE')
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.aclexplode(
                COALESCE(v_row.proacl, pg_catalog.acldefault('f', v_row.proowner))) AS privilege
        WHERE privilege.privilege_type = 'EXECUTE'
          AND (privilege.is_grantable
               OR privilege.grantee <> ALL (ARRAY[
                    v_row.proowner,
                    'anon'::pg_catalog.regrole::oid,
                    'authenticated'::pg_catalog.regrole::oid,
                    'service_role'::pg_catalog.regrole::oid]::oid[]))
     ) THEN
    RAISE EXCEPTION
      'public.arena_records_page was not restored as reviewed: %', v_sha256;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
