-- Rollback for 20261202191203_bybit_mt5_rate_budget_step1.sql (#860):
-- restore bybit_mt5 rate_budget_ms 1000 -> 2500, only from the exact value
-- the migration set.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  current_budget integer;
BEGIN
  SELECT rate_budget_ms INTO current_budget
  FROM arena.sources
  WHERE slug = 'bybit_mt5'
  FOR UPDATE;
  IF current_budget IS DISTINCT FROM 1000 THEN
    RAISE EXCEPTION 'bybit_mt5 rate_budget_ms is %, expected 1000; refusing', current_budget;
  END IF;
  UPDATE arena.sources SET rate_budget_ms = 2500 WHERE slug = 'bybit_mt5';
END
$$;
COMMIT;
