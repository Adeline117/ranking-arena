-- Rollback for 20261218215505_bitget_tier_d_shared_rate_group.sql:
-- remove the two shared rate-limit keys from the three bitget sources.
-- Each session then paces through its own PacedGate again.

BEGIN;

SET LOCAL lock_timeout = '3s';

UPDATE arena.sources
SET meta = meta - 'rate_limit_group' - 'rate_limit_group_lanes'
WHERE slug IN ('bitget_spot', 'bitget_cfd', 'bitget_futures')
  AND meta ->> 'rate_limit_group' = 'bitget_trace';

COMMIT;
