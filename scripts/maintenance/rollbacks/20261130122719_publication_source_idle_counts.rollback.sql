-- Rollback for 20261130122719_publication_source_idle_counts.sql (#727).
--
-- Drops the reader, the recorder and the record table. The website falls back
-- to counting the public view when the reader is missing; the worker skips
-- recording when the recorder is missing. Run it between two season
-- publications (lock_timeout 3 s). A second run is a no-op.
-- PostgreSQL 17 proof: supabase/migrations/__tests__/publication-source-idle-counts.pg17.sh

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DROP FUNCTION IF EXISTS public.arena_published_source_rank_counts(text);
DROP FUNCTION IF EXISTS arena.record_publication_source_idle_counts(text, uuid);
DROP TABLE IF EXISTS arena.leaderboard_publication_source_idle_counts;

NOTIFY pgrst, 'reload schema';

COMMIT;
