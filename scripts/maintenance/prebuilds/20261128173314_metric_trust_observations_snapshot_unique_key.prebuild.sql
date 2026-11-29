-- Prebuild for 20261128173314_metric_trust_observations_snapshot_unique_key.sql.
-- Builds the unique index the migration turns into the table's unique key,
-- without blocking writes. Not a migration: run by hand inside an
-- owner-approved window, BEFORE the migration; the migration refuses to run
-- until this index exists, valid, with exactly this definition.
--
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction: run this file
-- with psql in autocommit mode (no -1 / --single-transaction). It reads the
-- whole table (about 4.4 GB of heap, 7 GB with indexes) twice; expect
-- several minutes of extra read I/O, and run it outside Tier-A publication
-- peaks. Uniqueness cannot fail: the current key (contract_id, trader_id,
-- snapshot_id) already guarantees it for the same three columns. A build
-- that is interrupted leaves an INVALID index; the check below then fails,
-- and that index must be dropped (DROP INDEX CONCURRENTLY) before this file
-- is re-run.

SET lock_timeout = '3s';
SET statement_timeout = 0;
SET search_path = pg_catalog, pg_temp;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS metric_trust_observations_snapshot_trader_contract_key
  ON arena.metric_trust_observations (snapshot_id, trader_id, contract_id);

DO $postflight$
DECLARE
  v_index regclass := pg_catalog.to_regclass('arena.metric_trust_observations_snapshot_trader_contract_key');
BEGIN
  IF v_index IS NULL
     OR pg_catalog.pg_get_indexdef(v_index) IS DISTINCT FROM
        'CREATE UNIQUE INDEX metric_trust_observations_snapshot_trader_contract_key ON arena.metric_trust_observations USING btree (snapshot_id, trader_id, contract_id)'
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index AS i WHERE i.indexrelid = v_index AND i.indisvalid AND i.indisunique) THEN
    RAISE EXCEPTION 'metric_trust_observations_snapshot_trader_contract_key was not built as a valid unique index with the expected definition';
  END IF;
END
$postflight$;
