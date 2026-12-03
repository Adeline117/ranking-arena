-- Migration: 20261202212025_bingx_futures_rate_budget_step1.sql
-- Description: Shorten one bingx_futures Tier-A pass (#867, for #711):
--   arena.sources.rate_budget_ms for bingx_futures 2500 -> 1000.
--
-- Why: the bingx_futures "All Traders" board is about 92 pages of at most 12
--   rows. The board is recomputed from time to time; a pass that straddles a
--   recompute sees its reported total change and rows repeat, and the
--   exhaustion proof correctly refuses it (public-page probe 2026-12-03: of
--   five full passes, two were confirmed clean, one saw the total go
--   1100 -> 1090 with 31 repeated rows). A shorter pass straddles fewer
--   recomputes. One request takes about 0.5 s; the rest of a page's time is
--   the PacedGate budget (lib/ingest/fetch/fetcher.ts, rate_budget_ms plus
--   0..budget/2 jitter): about 5 minutes per pass at 2500, about 2.5 at 1000.
--   The trust rule stays as it is; the pass gets shorter instead.
--   The probe sent about 640 requests at 0.5-1 s spacing from the owner's
--   browser with no 403/429. That is not a rate-limit test of the worker's
--   own session; watch the first cycle for blocks.
--
-- What: only the bingx_futures row, only from the exact current value 2500
--   (production read-only 2026-12-03 04:58Z; refuses otherwise, so a replay
--   or a concurrent change is not overwritten).
--
-- Safety: a data change on one row; no catalog change, so the worker startup
--   gate and the 192134 guards are untouched, and no serving row changes
--   (bingx_futures is shadow). The worker reads rate_budget_ms when it builds
--   a source's fetcher, so it takes effect at the next bingx_futures job
--   without a deploy. Until the #711 capture ships, bingx_futures Tier-A
--   fails before any request, so this value is not yet exercised.
--   Rollback: scripts/maintenance/rollbacks/
--   20261202212025_bingx_futures_rate_budget_step1.rollback.sql
--
-- Generated only; not applied to any environment.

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
  IF current_budget IS DISTINCT FROM 2500 THEN
    RAISE EXCEPTION 'bingx_futures rate_budget_ms is %, expected 2500; refusing', current_budget;
  END IF;

  UPDATE arena.sources
  SET rate_budget_ms = 1000
  WHERE slug = 'bingx_futures';
END
$$;

COMMIT;
