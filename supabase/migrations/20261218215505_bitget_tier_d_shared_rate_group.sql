-- Migration: 20261218215505_bitget_tier_d_shared_rate_group.sql
-- Description: Put bitget_spot, bitget_cfd and bitget_futures Tier-D in one
--   shared rate-limit group (#1660):
--   arena.sources.meta.rate_limit_group = 'bitget_trace',
--   arena.sources.meta.rate_limit_group_lanes = ["tier-d"].
--
-- Why: the three sources' Tier-D jobs start at the same moment (BullMQ
--   `every` schedulers with equal cadence) and all POST the same bitget
--   traderPosition endpoint, each through its own PacedGate, so together they
--   send about three times one source's budget. Worker log 2026-12-18: 68
--   429s; two consecutive blocks open the 10-minute source circuit and the
--   rest of the pass is skipped (11:00 PST bitget_spot skipped 78/126, 13:00
--   bitget_cfd skipped 46/153). After 17:00 only bitget_futures ran: 0 errors.
--   #1665 (lib/ingest/fetch/fetcher.ts rateLimitGroupKey) makes sessions of
--   one group, in a listed lane, share one process-wide PacedGate.
--
-- What: only these three rows, only the two meta keys; every other meta key
--   is kept. Refuses if a row is missing or already carries a different
--   group, so a concurrent or conflicting change is not overwritten. Replay
--   with the same values is a no-op.
--
-- Safety: a data change on three rows; no catalog change, so the worker
--   startup gate is untouched, and no serving row changes. Without #1665
--   deployed the worker ignores these keys. The worker reads meta when it
--   opens a session, so it takes effect at the next Tier-D job.
--   Rollback: scripts/maintenance/rollbacks/
--   20261218215505_bitget_tier_d_shared_rate_group.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  found_rows integer;
  conflicting text;
BEGIN
  PERFORM 1
  FROM arena.sources
  WHERE slug IN ('bitget_spot', 'bitget_cfd', 'bitget_futures')
  FOR UPDATE;
  GET DIAGNOSTICS found_rows = ROW_COUNT;
  IF found_rows <> 3 THEN
    RAISE EXCEPTION 'expected 3 bitget source rows, found %', found_rows;
  END IF;

  SELECT string_agg(slug, ', ') INTO conflicting
  FROM arena.sources
  WHERE slug IN ('bitget_spot', 'bitget_cfd', 'bitget_futures')
    AND meta ? 'rate_limit_group'
    AND meta ->> 'rate_limit_group' IS DISTINCT FROM 'bitget_trace';
  IF conflicting IS NOT NULL THEN
    RAISE EXCEPTION 'rate_limit_group already set to another value on: %; refusing', conflicting;
  END IF;

  UPDATE arena.sources
  SET meta = meta || jsonb_build_object(
    'rate_limit_group', 'bitget_trace',
    'rate_limit_group_lanes', jsonb_build_array('tier-d')
  )
  WHERE slug IN ('bitget_spot', 'bitget_cfd', 'bitget_futures');
END
$$;

COMMIT;
