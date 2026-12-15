-- Migration: 20261214210352_source_capabilities_refresh_six_hourly.sql
--
-- WHY (#1122): the pg_cron job refresh-mv-source-capabilities runs hourly at
-- :17 (20261117204557). Since 12-09 it has averaged 48 s and about 605 MiB of
-- physical reads per run; on 12-14 10:13–10:22Z it was the largest physical
-- reader of the instance (617 MiB, 62 s). The view itself is 32 kB: it only
-- answers "does this source have any non-null value for each metric / any row
-- on each record surface", which changes when a source is added or a parser
-- changes, not hour to hour. Its only reader, arena_source_capabilities
-- (lib/data/serving/capabilities.ts), is allowed to be empty or incomplete
-- (ServingProfilePanel.tsx), so a few hours of staleness is harmless while a
-- 600 MiB scan every hour competes with the scoring reads on a 512 MB
-- shared_buffers instance.
--
-- FIX: same job name, same command, refreshed every 6 hours at :37 of the odd
-- hours 01/07/13/19 UTC. That stays clear of the even-hour scoring rounds
-- (:00–:12) and the old :15–:18 slot. Nothing else changes: no view, function,
-- index or grant is touched.
--
-- Preflight: the job must exist exactly as 20261117204557 left it; otherwise
-- the migration refuses instead of guessing.
-- Rollback: scripts/maintenance/rollbacks/20261214210352_source_capabilities_refresh_six_hourly.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*)
  INTO v_count
  FROM cron.job
  WHERE jobname = 'refresh-mv-source-capabilities'
    AND schedule = '17 * * * *'
    AND command = 'SELECT public.refresh_source_capabilities_mv()';

  IF v_count <> 1 THEN
    RAISE EXCEPTION
      'source-capabilities-six-hourly preflight: expected the hourly :17 job from 20261117204557, found % matching rows',
      v_count;
  END IF;

  PERFORM cron.unschedule('refresh-mv-source-capabilities');
END $$;

SELECT cron.schedule(
  'refresh-mv-source-capabilities',
  '37 1,7,13,19 * * *',
  $$SELECT public.refresh_source_capabilities_mv()$$
);

DO $$
BEGIN
  IF (
    SELECT count(*)
    FROM cron.job
    WHERE jobname = 'refresh-mv-source-capabilities'
      AND schedule = '37 1,7,13,19 * * *'
      AND command = 'SELECT public.refresh_source_capabilities_mv()'
  ) <> 1 THEN
    RAISE EXCEPTION 'source-capabilities-six-hourly postcondition: job not rescheduled';
  END IF;
END $$;

COMMIT;
