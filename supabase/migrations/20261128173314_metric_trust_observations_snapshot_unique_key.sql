-- Migration: 20261128173314_metric_trust_observations_snapshot_unique_key.sql
-- Description: make (snapshot_id, trader_id, contract_id) the unique key of
--   arena.metric_trust_observations instead of (contract_id, trader_id,
--   snapshot_id). The set of columns, and so what is unique, is unchanged;
--   only the order of the index behind it changes.
--
-- Why: a Tier-A publication inserts one observation per trader and metric
--   (about 100,000 rows for bybit_mt5) inside its write deadline. The old
--   key's index (449 MB) starts with (contract_id, trader_id), so every
--   inserted row lands on a random leaf page: it is the largest source of
--   index block reads of a publication (396,805 reads, production
--   pg_statio_user_indexes 2026-11-28 10:51; again the largest in the next
--   publication, +9,182), each read also dirtied and, after a checkpoint,
--   written as a full page image. It is never read (idx_scan 0, statistics
--   never reset); it only enforces uniqueness. A publication inserts the
--   rows of one new snapshot, so with snapshot_id first every insert lands
--   at the right edge of the index, on pages already in memory, like the
--   primary key and the entry index.
--   Nothing refers to the old key: no ON CONFLICT names it or its columns,
--   the only foreign key into the table (metric_trust_artifacts.observation_id)
--   references the primary key, and neither the metric-trust readiness
--   function nor the worker startup gate pins it.
--
-- Two steps, because CREATE INDEX CONCURRENTLY cannot run in a transaction:
--   1. scripts/maintenance/prebuilds/20261128173314_metric_trust_observations_snapshot_unique_key.prebuild.sql,
--      run by hand in an owner-approved window, builds the new unique index
--      concurrently (no write is blocked; several minutes of reads).
--   2. this migration, in one short transaction, turns that index into the
--      unique constraint metric_trust_observations_snapshot_trader_contract_key
--      and drops the old constraint (and with it its index). Uniqueness is
--      enforced by at least one of the two indexes at every moment.
--
-- Replay note: 20261127201511's postflight lists the old key's index among
--   the ones it keeps, so 20261127201511 must not be re-applied after this
--   migration (it is applied in production; the launch runner applies one
--   file at a time and never re-runs an applied file).
--
-- Locking: both ALTER TABLE steps take ACCESS EXCLUSIVE on the table for a
--   catalog change of milliseconds (the index already exists). lock_timeout
--   is 3 s, so if a publication holds the table the migration fails without
--   waiting, changes nothing and can be re-run.
--
-- Safety: refuses unless the old key is exactly UNIQUE (contract_id,
--   trader_id, snapshot_id) and the prebuilt index exists, valid, unique,
--   with exactly its definition and no constraint; a replay (already
--   swapped) is a no-op. Afterwards the table's unique and primary
--   constraints must be exactly the primary key and the new key, and its five
--   indexes exactly the primary key, the new key, entry, source_run and run.
--   No column, trigger, policy or privilege changes.
--
-- Rollback: scripts/maintenance/rollbacks/20261128173314_metric_trust_observations_snapshot_unique_key.rollback.sql
--   (rebuilds the old index concurrently, then swaps back).
--
-- POSTDEPLOY, after its prebuild. No application or worker release depends
-- on it.
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $swap$
DECLARE
  v_table constant regclass := 'arena.metric_trust_observations'::regclass;
  v_new regclass := pg_catalog.to_regclass('arena.metric_trust_observations_snapshot_trader_contract_key');
  v_old_def text;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(c.oid)
    INTO v_old_def
    FROM pg_catalog.pg_constraint AS c
   WHERE c.conrelid = v_table
     AND c.conname = 'metric_trust_observations_contract_id_trader_id_snapshot_id_key';

  IF v_old_def IS NULL THEN
    -- Replay: the new key must already be the constraint.
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint AS c
       WHERE c.conrelid = v_table
         AND c.conname = 'metric_trust_observations_snapshot_trader_contract_key'
         AND c.contype = 'u'
         AND pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (snapshot_id, trader_id, contract_id)'
    ) THEN
      RAISE EXCEPTION 'neither the old nor the new unique key of arena.metric_trust_observations exists; refusing';
    END IF;
    RETURN;
  END IF;

  IF v_old_def IS DISTINCT FROM 'UNIQUE (contract_id, trader_id, snapshot_id)' THEN
    RAISE EXCEPTION 'the old unique key is not the expected definition (found: %); refusing', v_old_def;
  END IF;

  IF v_new IS NULL THEN
    RAISE EXCEPTION 'run scripts/maintenance/prebuilds/20261128173314_metric_trust_observations_snapshot_unique_key.prebuild.sql first: the new unique index does not exist';
  END IF;
  IF pg_catalog.pg_get_indexdef(v_new) IS DISTINCT FROM
     'CREATE UNIQUE INDEX metric_trust_observations_snapshot_trader_contract_key ON arena.metric_trust_observations USING btree (snapshot_id, trader_id, contract_id)'
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_index AS i
        WHERE i.indexrelid = v_new AND i.indrelid = v_table
          AND i.indisunique AND i.indisvalid AND i.indisready
          AND NOT i.indisprimary AND i.indpred IS NULL AND i.indexprs IS NULL
     )
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_constraint AS c WHERE c.conindid = v_new) THEN
    RAISE EXCEPTION 'metric_trust_observations_snapshot_trader_contract_key is not the valid prebuilt unique index (found: %); refusing',
      pg_catalog.pg_get_indexdef(v_new);
  END IF;

  EXECUTE 'ALTER TABLE arena.metric_trust_observations
             ADD CONSTRAINT metric_trust_observations_snapshot_trader_contract_key
             UNIQUE USING INDEX metric_trust_observations_snapshot_trader_contract_key';
  EXECUTE 'ALTER TABLE arena.metric_trust_observations
             DROP CONSTRAINT metric_trust_observations_contract_id_trader_id_snapshot_id_key';
END
$swap$;

DO $postflight$
DECLARE
  v_table constant regclass := 'arena.metric_trust_observations'::regclass;
  v_indexes constant jsonb := pg_catalog.jsonb_build_object(
    'metric_trust_observations_pkey',
    'CREATE UNIQUE INDEX metric_trust_observations_pkey ON arena.metric_trust_observations USING btree (id)',
    'metric_trust_observations_snapshot_trader_contract_key',
    'CREATE UNIQUE INDEX metric_trust_observations_snapshot_trader_contract_key ON arena.metric_trust_observations USING btree (snapshot_id, trader_id, contract_id)',
    'idx_arena_metric_trust_observations_entry',
    'CREATE INDEX idx_arena_metric_trust_observations_entry ON arena.metric_trust_observations USING btree (snapshot_id, trader_id, snapshot_scraped_at)',
    'idx_arena_metric_trust_observations_source_run',
    'CREATE INDEX idx_arena_metric_trust_observations_source_run ON arena.metric_trust_observations USING btree (source_run_id, id)',
    'idx_arena_metric_trust_observations_run',
    'CREATE INDEX idx_arena_metric_trust_observations_run ON arena.metric_trust_observations USING btree (source_id, source_run_id, snapshot_id)'
  );
  v_name text;
  v_index regclass;
BEGIN
  IF (SELECT pg_catalog.string_agg(c.conname || '=' || pg_catalog.pg_get_constraintdef(c.oid), ';' ORDER BY c.conname)
        FROM pg_catalog.pg_constraint AS c
       WHERE c.conrelid = v_table AND c.contype IN ('p', 'u', 'x'))
     IS DISTINCT FROM
     'metric_trust_observations_pkey=PRIMARY KEY (id);metric_trust_observations_snapshot_trader_contract_key=UNIQUE (snapshot_id, trader_id, contract_id)' THEN
    RAISE EXCEPTION 'arena.metric_trust_observations does not have exactly its primary key and the new unique key';
  END IF;

  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_index AS i WHERE i.indrelid = v_table) <> 5 THEN
    RAISE EXCEPTION 'arena.metric_trust_observations does not have exactly five indexes';
  END IF;
  FOR v_name IN SELECT pg_catalog.jsonb_object_keys(v_indexes) LOOP
    v_index := pg_catalog.to_regclass('arena.' || v_name);
    IF v_index IS NULL
       OR pg_catalog.pg_get_indexdef(v_index) IS DISTINCT FROM v_indexes->>v_name
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index AS i WHERE i.indexrelid = v_index AND i.indisvalid) THEN
      RAISE EXCEPTION 'index % is missing, invalid or changed', v_name;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
