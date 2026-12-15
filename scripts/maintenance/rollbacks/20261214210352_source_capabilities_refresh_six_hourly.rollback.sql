-- Rollback of 20261214210352_source_capabilities_refresh_six_hourly.sql.
-- Puts refresh-mv-source-capabilities back on the hourly :17 schedule that
-- 20261117204557 set. Same job name and command; no view, function, index or
-- grant changes. Refuses when the job is in neither state. A second run, after
-- the rollback, is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  v_six_hourly integer;
  v_hourly integer;
BEGIN
  SELECT
    count(*) FILTER (WHERE schedule = '37 1,7,13,19 * * *'),
    count(*) FILTER (WHERE schedule = '17 * * * *')
  INTO v_six_hourly, v_hourly
  FROM cron.job
  WHERE jobname = 'refresh-mv-source-capabilities'
    AND command = 'SELECT public.refresh_source_capabilities_mv()';

  IF v_hourly = 1 AND v_six_hourly = 0 THEN
    RAISE NOTICE 'refresh-mv-source-capabilities already hourly at :17; nothing to do';
    RETURN;
  END IF;

  IF v_six_hourly <> 1 THEN
    RAISE EXCEPTION
      'source-capabilities-six-hourly rollback: job is in neither the six-hourly nor the hourly state';
  END IF;

  PERFORM cron.unschedule('refresh-mv-source-capabilities');
  PERFORM cron.schedule(
    'refresh-mv-source-capabilities',
    '17 * * * *',
    'SELECT public.refresh_source_capabilities_mv()'
  );
END $$;

COMMIT;
