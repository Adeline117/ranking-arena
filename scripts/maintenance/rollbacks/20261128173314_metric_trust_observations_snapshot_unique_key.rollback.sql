-- Rollback of 20261128173314_metric_trust_observations_snapshot_unique_key.sql.
-- Restores UNIQUE (contract_id, trader_id, snapshot_id) under its original
-- name and removes the new key. Not a migration: applied by hand only inside
-- an owner-approved window.
--
-- Run with psql in autocommit mode (no -1 / --single-transaction): the
-- first statement is CREATE INDEX CONCURRENTLY (several minutes of reads, no
-- write blocked); the swap afterwards is one short transaction. A build that
-- is interrupted leaves an INVALID index; the swap then refuses, and that
-- index must be dropped (DROP INDEX CONCURRENTLY) before this file is re-run.

SET lock_timeout = '3s';
SET statement_timeout = 0;
SET search_path = pg_catalog, pg_temp;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS metric_trust_observations_contract_id_trader_id_snapshot_id_key
  ON arena.metric_trust_observations (contract_id, trader_id, snapshot_id);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $swap_back$
DECLARE
  v_table constant regclass := 'arena.metric_trust_observations'::regclass;
  v_old regclass := pg_catalog.to_regclass('arena.metric_trust_observations_contract_id_trader_id_snapshot_id_key');
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = v_table
       AND c.conname = 'metric_trust_observations_contract_id_trader_id_snapshot_id_key'
       AND pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (contract_id, trader_id, snapshot_id)'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = v_table AND c.conname = 'metric_trust_observations_snapshot_trader_contract_key'
  ) THEN
    RETURN;  -- already rolled back
  END IF;

  IF v_old IS NULL
     OR pg_catalog.pg_get_indexdef(v_old) IS DISTINCT FROM
        'CREATE UNIQUE INDEX metric_trust_observations_contract_id_trader_id_snapshot_id_key ON arena.metric_trust_observations USING btree (contract_id, trader_id, snapshot_id)'
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index AS i WHERE i.indexrelid = v_old AND i.indisvalid AND i.indisunique) THEN
    RAISE EXCEPTION 'the rebuilt old unique index is missing or invalid; refusing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = v_table
       AND c.conname = 'metric_trust_observations_snapshot_trader_contract_key'
       AND pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (snapshot_id, trader_id, contract_id)'
  ) THEN
    RAISE EXCEPTION 'arena.metric_trust_observations is not in the 20261128173314 state; refusing';
  END IF;

  EXECUTE 'ALTER TABLE arena.metric_trust_observations
             ADD CONSTRAINT metric_trust_observations_contract_id_trader_id_snapshot_id_key
             UNIQUE USING INDEX metric_trust_observations_contract_id_trader_id_snapshot_id_key';
  EXECUTE 'ALTER TABLE arena.metric_trust_observations
             DROP CONSTRAINT metric_trust_observations_snapshot_trader_contract_key';
END
$swap_back$;

DO $postflight$
BEGIN
  IF (SELECT pg_catalog.string_agg(c.conname || '=' || pg_catalog.pg_get_constraintdef(c.oid), ';' ORDER BY c.conname)
        FROM pg_catalog.pg_constraint AS c
       WHERE c.conrelid = 'arena.metric_trust_observations'::regclass AND c.contype IN ('p', 'u', 'x'))
     IS DISTINCT FROM
     'metric_trust_observations_contract_id_trader_id_snapshot_id_key=UNIQUE (contract_id, trader_id, snapshot_id);metric_trust_observations_pkey=PRIMARY KEY (id)' THEN
    RAISE EXCEPTION 'rollback did not restore exactly the primary key and the old unique key';
  END IF;
END
$postflight$;

COMMIT;
