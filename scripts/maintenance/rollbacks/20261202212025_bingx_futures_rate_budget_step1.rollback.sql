-- Rollback for 20261202212025_bingx_futures_rate_budget_step1.sql (#867):
-- restore bingx_futures rate_budget_ms 1000 -> 2500, only from the exact
-- value the migration set.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  current_budget integer;
BEGIN
  SELECT rate_budget_ms INTO current_budget
  FROM arena.sources
  WHERE slug = 'bingx_futures'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bingx_futures source row is missing';
  END IF;
  IF current_budget IS DISTINCT FROM 1000 THEN
    RAISE EXCEPTION 'bingx_futures rate_budget_ms is %, expected 1000; refusing', current_budget;
  END IF;
  UPDATE arena.sources SET rate_budget_ms = 2500 WHERE slug = 'bingx_futures';
END
$$;
COMMIT;
