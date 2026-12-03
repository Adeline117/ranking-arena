-- Migration: 20261202191203_bybit_mt5_rate_budget_step1.sql
-- Description: Step 1 of shortening the bybit_mt5 Tier-A crawl (#860):
--   arena.sources.rate_budget_ms for bybit_mt5 2500 -> 1000.
--
-- Why: one bybit_mt5 7D capture reads 2,052 pages of 16 rows (the server
--   ignores pageSize) and took 1h50 on 2026-12-03 (source_run d53f07fc).
--   Ranks move during that time, so 96 rows were read twice and 96 others
--   were pushed past the pages already read; |last - distinct| = 96 exceeds
--   the exhaustion contract allowance (max_drift_bps 10, about 32 rows), and
--   the trust gate correctly refused the capture (complete + unknown). No 7D
--   capture has been adopted since 2026-12-01 17:53Z.
--   The request itself takes 240-570 ms; about 3 s of the 3.3 s per page is
--   the PacedGate budget (lib/ingest/fetch/fetcher.ts, rate_budget_ms plus
--   0..budget/2 jitter). The trust rule stays as it is; the crawl gets
--   shorter instead.
--
-- What: only the bybit_mt5 row, only from the exact current value 2500
--   (refuses otherwise, so a replay or a concurrent change is not
--   overwritten). Expected per page 1.0 s + 0..0.5 s jitter + request, about
--   50 minutes per board. Later steps (600, 400) follow only if a full cycle
--   at this value shows no 403/429/Akamai block.
--
-- Safety: a data change on one row; no catalog change, so the worker startup
--   gate and the 192134 guards are untouched, and no serving row changes.
--   The worker reads rate_budget_ms when it builds a source's fetcher, so it
--   takes effect at the next bybit_mt5 job without a deploy.
--   Rollback: UPDATE arena.sources SET rate_budget_ms = 2500
--   WHERE slug = 'bybit_mt5' AND rate_budget_ms = 1000.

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

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bybit_mt5 source row is missing';
  END IF;
  IF current_budget IS DISTINCT FROM 2500 THEN
    RAISE EXCEPTION 'bybit_mt5 rate_budget_ms is %, expected 2500; refusing', current_budget;
  END IF;

  UPDATE arena.sources
  SET rate_budget_ms = 1000
  WHERE slug = 'bybit_mt5';
END
$$;

COMMIT;
