-- Rollback for 20261217235440_publication_exclusion_details.sql (#1638).
--
-- Drops the exclusion detail table. The publisher probes the table before
-- every write and skips (one log line) while it is missing, so no worker
-- release is needed first. A second run is a no-op.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP TABLE IF EXISTS arena.rank_publication_exclusions;

COMMIT;
