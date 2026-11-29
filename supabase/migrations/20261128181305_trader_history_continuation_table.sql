-- Migration: 20261128181305_trader_history_continuation_table.sql
-- Description: move the Tier-B history-continuation markers (#440) out of
--   arena.traders.meta.history_truncated into a dedicated table,
--   arena.trader_history_continuation, one row per (trader, kind) (#621).
--
-- Why: the markers are bookkeeping of the Tier-B history processor
--   (worker/src/ingest/processors/tier-b-history-continuation.ts), but they
--   lived inside the traders row, the hottest row of every board publication.
--   A publication upserts the whole board's arena.traders rows early in its
--   transaction and then spends 20+ s inserting metric_trust_observations and
--   artifacts (bybit_mt5's whole transaction is about 67 s); the row locks are
--   held until it commits. In production on 2026-11-29 02:07Z, during the
--   binance_futures 7D publication, one single-row
--     UPDATE arena.traders SET meta = meta || jsonb_build_object('history_truncated', ...)
--   waited 0.6 -> 26.5 s on a transactionid lock held by that publication.
--   In its own table a marker write no longer touches the traders row: the
--   compare-and-set UPDATE and the clearing DELETE take no lock on it, and
--   the first INSERT of a marker only takes the FOR KEY SHARE lock of the
--   foreign key, which does not conflict with the FOR SHARE / FOR NO KEY
--   UPDATE locks a publication holds (its upsert sets no key column).
--
-- Contents:
--   * arena.trader_history_continuation (trader_id, kind, marker, updated_at),
--     primary key (trader_id, kind), kind in ('orders', 'transfers'),
--     trader_id -> arena.traders(id) ON DELETE CASCADE. marker is the former
--     traders.meta.history_truncated[kind] object, byte-for-byte.
--   * Secured like the other worker-only arena tables (ingest_cursors,
--     tier_a_execution_window_republishes): owner postgres (the ingest worker
--     role), RLS enabled, every privilege revoked from PUBLIC, anon,
--     authenticated and service_role, then SELECT only for service_role with a
--     service_role-only read policy. No anon/authenticated policy: nothing
--     public reads the markers (no view, RPC or page reads history_truncated).
--   * Backfill: one INSERT ... SELECT copies every existing
--     traders.meta.history_truncated[kind] entry.
--
-- The old meta key is NOT removed here. A later cleanup migration, applied
--   after the worker release that reads this table, removes it; that cleanup
--   must first copy (ON CONFLICT DO NOTHING) the markers whose detected_at is
--   later than this migration's apply time, which the previous worker wrote
--   into traders.meta between this migration and the worker release. Until
--   then the previous worker keeps working unchanged on traders.meta, and the
--   new worker falls back to traders.meta (logged) while this table is absent,
--   so either deploy order works. Intended order: this migration, then the
--   worker.
--
-- Cost: the backfill and the two checks around it each read arena.traders
--   once (about 270k rows in production; meta is detoasted for the
--   `meta ? 'history_truncated'` filter). On a local PG17 table of 270,000
--   traders with about 1 kB of meta each and 1,802 markers (supabase/
--   migrations/__tests__/trader-history-continuation-table.pg17.sh) the whole
--   migration takes about 0.2 s. Production meta and cache state differ, so
--   allow a few seconds; statement_timeout is 120 s. It has not been timed in
--   production.
--   These reads take ACCESS SHARE on arena.traders only and do not wait for
--   any row lock.
--
-- Locking: the foreign key is added last, after the backfill and its check,
--   so the SHARE ROW EXCLUSIVE lock it takes on arena.traders is held only for
--   the validation of the few copied rows and the commit. That lock conflicts
--   with a running publication (ROW EXCLUSIVE), so lock_timeout is 3 s: during
--   a publication the migration fails without waiting longer and changes
--   nothing; re-run it between publication windows.
--
-- Safety: refuses unless arena.traders has id bigint and meta jsonb NOT NULL,
--   and unless every history_truncated present is a JSON object whose keys are
--   'orders' or 'transfers' (the only continuable kinds). Postflight: the
--   number of copied rows equals the number of source entries, every copied
--   marker equals its source, and the table, key, check, foreign key, RLS,
--   privileges and policy are exactly as created. A replay (table already
--   present) copies nothing and only re-runs the shape checks. Adds no
--   trigger, column or constraint to arena.traders (the foreign key's
--   internal RI triggers aside) and nothing the worker startup gate
--   (worker/src/ingest/attempt-bound-capture-readiness.ts) reads.
--
-- Rollback: scripts/maintenance/rollbacks/20261128181305_trader_history_continuation_table.rollback.sql
--   (only before the worker release that reads this table).
--
-- POSTDEPLOY, before the worker release that reads it. No website release
--   depends on it. Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_bad_layout bigint;
  v_bad_kind bigint;
BEGIN
  IF pg_catalog.to_regclass('arena.traders') IS NULL THEN
    RAISE EXCEPTION 'arena.traders is missing';
  END IF;
  IF (SELECT pg_catalog.format_type(a.atttypid, a.atttypmod)
        FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = 'arena.traders'::pg_catalog.regclass
         AND a.attname = 'id' AND NOT a.attisdropped) IS DISTINCT FROM 'bigint'
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = 'arena.traders'::pg_catalog.regclass
          AND a.attname = 'meta' AND NOT a.attisdropped
          AND a.atttypid = 'jsonb'::pg_catalog.regtype AND a.attnotnull
     ) THEN
    RAISE EXCEPTION 'arena.traders must have id bigint and meta jsonb NOT NULL';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'arena.traders'::pg_catalog.regclass
       AND c.contype = 'p'
       AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_catalog.pg_attribute AS a
                              WHERE a.attrelid = 'arena.traders'::pg_catalog.regclass
                                AND a.attname = 'id')]::smallint[]
  ) THEN
    RAISE EXCEPTION 'arena.traders primary key is not (id)';
  END IF;

  IF pg_catalog.to_regclass('arena.trader_history_continuation') IS NOT NULL THEN
    -- Replay: copy nothing; the postflight re-checks the shape.
    PERFORM pg_catalog.set_config('arena.trader_history_continuation_replay', 'on', true);
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('arena.trader_history_continuation_replay', 'off', true);

  SELECT pg_catalog.count(*) INTO v_bad_layout
    FROM arena.traders AS t
   WHERE t.meta ? 'history_truncated'
     AND pg_catalog.jsonb_typeof(t.meta->'history_truncated') IS DISTINCT FROM 'object';
  IF v_bad_layout > 0 THEN
    RAISE EXCEPTION '% traders have a history_truncated that is not a JSON object; refusing', v_bad_layout;
  END IF;

  SELECT pg_catalog.count(*) INTO v_bad_kind
    FROM arena.traders AS t
   CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(t.meta->'history_truncated') AS k(kind)
   WHERE t.meta ? 'history_truncated'
     AND k.kind NOT IN ('orders', 'transfers');
  IF v_bad_kind > 0 THEN
    RAISE EXCEPTION '% history_truncated entries have a kind other than orders/transfers; refusing', v_bad_kind;
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS arena.trader_history_continuation (
  trader_id bigint NOT NULL,
  kind text NOT NULL,
  marker jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trader_history_continuation_pkey PRIMARY KEY (trader_id, kind),
  CONSTRAINT trader_history_continuation_kind_check CHECK (kind IN ('orders', 'transfers'))
);

ALTER TABLE arena.trader_history_continuation OWNER TO postgres;
ALTER TABLE arena.trader_history_continuation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE arena.trader_history_continuation
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE arena.trader_history_continuation TO service_role;
DO $policy$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy
     WHERE polrelid = 'arena.trader_history_continuation'::pg_catalog.regclass
       AND polname = 'trader_history_continuation_service_read'
  ) THEN
    CREATE POLICY trader_history_continuation_service_read
      ON arena.trader_history_continuation
      FOR SELECT TO service_role USING (true);
  END IF;
END
$policy$;

DO $backfill$
DECLARE
  v_copied bigint;
  v_source bigint;
  v_mismatch bigint;
BEGIN
  IF pg_catalog.current_setting('arena.trader_history_continuation_replay') = 'on' THEN
    RETURN;
  END IF;

  -- The one backfill statement: every traders.meta.history_truncated[kind].
  INSERT INTO arena.trader_history_continuation (trader_id, kind, marker)
  SELECT t.id, e.key, e.value
    FROM arena.traders AS t
   CROSS JOIN LATERAL pg_catalog.jsonb_each(t.meta->'history_truncated') AS e(key, value)
   WHERE t.meta ? 'history_truncated';
  GET DIAGNOSTICS v_copied = ROW_COUNT;

  SELECT pg_catalog.count(*) INTO v_source
    FROM arena.traders AS t
   CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(t.meta->'history_truncated') AS k(kind)
   WHERE t.meta ? 'history_truncated';
  IF v_copied <> v_source
     OR (SELECT pg_catalog.count(*) FROM arena.trader_history_continuation) <> v_source THEN
    RAISE EXCEPTION 'backfill copied % markers, arena.traders has %', v_copied, v_source;
  END IF;

  SELECT pg_catalog.count(*) INTO v_mismatch
    FROM arena.trader_history_continuation AS c
    LEFT JOIN arena.traders AS t ON t.id = c.trader_id
   WHERE t.meta->'history_truncated'->c.kind IS DISTINCT FROM c.marker;
  IF v_mismatch > 0 THEN
    RAISE EXCEPTION '% copied markers differ from traders.meta.history_truncated', v_mismatch;
  END IF;

  RAISE NOTICE 'trader_history_continuation: copied % markers', v_copied;
END
$backfill$;

-- Last, so its SHARE ROW EXCLUSIVE lock on arena.traders is short.
DO $foreign_key$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'arena.trader_history_continuation'::pg_catalog.regclass
       AND conname = 'trader_history_continuation_trader_fkey'
  ) THEN
    ALTER TABLE arena.trader_history_continuation
      ADD CONSTRAINT trader_history_continuation_trader_fkey
      FOREIGN KEY (trader_id) REFERENCES arena.traders(id) ON DELETE CASCADE;
  END IF;
END
$foreign_key$;

DO $postflight$
DECLARE
  v_table constant pg_catalog.regclass := 'arena.trader_history_continuation'::pg_catalog.regclass;
  v_columns text;
BEGIN
  SELECT pg_catalog.string_agg(
           a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
             || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
             || COALESCE(' default ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid), ''),
           ', ' ORDER BY a.attnum)
    INTO v_columns
    FROM pg_catalog.pg_attribute AS a
    LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = v_table AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_columns IS DISTINCT FROM
     'trader_id bigint not null, kind text not null, marker jsonb not null, '
     'updated_at timestamp with time zone not null default now()' THEN
    RAISE EXCEPTION 'arena.trader_history_continuation has unexpected columns: %', v_columns;
  END IF;

  IF (SELECT pg_catalog.string_agg(c.conname || ': ' || pg_catalog.pg_get_constraintdef(c.oid), '; ' ORDER BY c.conname)
        FROM pg_catalog.pg_constraint AS c WHERE c.conrelid = v_table)
     IS DISTINCT FROM
       'trader_history_continuation_kind_check: CHECK ((kind = ANY (ARRAY[''orders''::text, ''transfers''::text]))); '
       'trader_history_continuation_pkey: PRIMARY KEY (trader_id, kind); '
       'trader_history_continuation_trader_fkey: FOREIGN KEY (trader_id) REFERENCES arena.traders(id) ON DELETE CASCADE' THEN
    RAISE EXCEPTION 'arena.trader_history_continuation constraints are not the expected ones';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_index WHERE indrelid = v_table) <> 1 THEN
    RAISE EXCEPTION 'arena.trader_history_continuation has indexes other than its primary key';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = v_table AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'arena.trader_history_continuation has a trigger';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class AS c
     WHERE c.oid = v_table
       AND c.relkind = 'r'
       AND c.relowner = 'postgres'::pg_catalog.regrole
       AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'arena.trader_history_continuation must be a plain table owned by postgres with RLS enabled';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class AS c
     CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) AS acl
     WHERE c.oid = v_table
       AND acl.grantee <> c.relowner
       AND NOT (acl.grantee = 'service_role'::pg_catalog.regrole AND acl.privilege_type = 'SELECT')
  ) THEN
    RAISE EXCEPTION 'arena.trader_history_continuation grants more than SELECT to service_role';
  END IF;
  IF (SELECT pg_catalog.string_agg(
             p.polname || ' ' || p.polcmd::text || ' ' || p.polroles::text
               || ' ' || COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '<none>'), '; ')
        FROM pg_catalog.pg_policy AS p WHERE p.polrelid = v_table)
     IS DISTINCT FROM
       'trader_history_continuation_service_read r {'
         || ('service_role'::pg_catalog.regrole)::oid::text || '} true' THEN
    RAISE EXCEPTION 'arena.trader_history_continuation policies are not the expected service_role read policy';
  END IF;
END
$postflight$;

COMMIT;
