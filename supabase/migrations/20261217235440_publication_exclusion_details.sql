-- Migration: 20261217235440_publication_exclusion_details.sql
-- Description: a record of WHICH scored traders each rank publication left
--   out, and why (#1638; data gap analysis section 3 step 1, appendix D A5).
--
-- Why: the publisher excludes rows by reason (outlier, roi_out_of_range,
--   filtered_by_scorer, ...) and reports only per-reason and per-source counts
--   in the job log. Nobody can look up which trader was excluded from which
--   generation, or the values the rule looked at.
--
-- What changes:
--   + arena.rank_publication_exclusions: one row per excluded trader of one
--     publication attempt (score cohort): season, cohort, generation, rank
--     board, source, source trader id, reason code, ROI, PnL, and a small
--     jsonb of the other values the rule read. Append-only for the writer;
--     the only delete is the publisher's bounded 14-day retention delete.
--     RLS on, no policy; no access for PUBLIC, anon or authenticated;
--     service_role may only SELECT. The worker writes on its owner connection.
--   Touches no existing table, view, function, trigger or grant. No trigger
--   and no foreign key on the new table, so it is outside everything the
--   ingest worker startup gate pins (the gate enumerates its tables; see the
--   pull request for the walk-through).
--
-- Rollout: POSTDEPLOY or PREDEPLOY, any order. The worker probes the table
--   before every write; while it is missing the publisher logs once and skips.
-- Rollback: scripts/maintenance/rollbacks/20261217235440_publication_exclusion_details.rollback.sql
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE TABLE IF NOT EXISTS arena.rank_publication_exclusions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  season_id text NOT NULL CHECK (season_id IN ('7D', '30D', '90D')),
  -- The publication attempt. Equals leaderboard_ranks.score_cohort_id when
  -- published is true; an attempt that was refused never reaches that table.
  score_cohort_id uuid NOT NULL,
  -- The fenced generation; NULL when the attempt was refused before its claim.
  generation_seq bigint,
  published boolean NOT NULL,
  rank_board text CHECK (rank_board IS NULL OR pg_catalog.char_length(rank_board) <= 64),
  source text NOT NULL CHECK (pg_catalog.char_length(source) BETWEEN 1 AND 128),
  source_trader_id text NOT NULL
    CHECK (pg_catalog.char_length(source_trader_id) BETWEEN 1 AND 256),
  -- RankRowExclusionReason (lib/rankings/publication/publish-season.ts), or
  -- 'details_truncated' for the one marker row of a capped generation.
  reason text NOT NULL CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 64),
  roi numeric,
  pnl numeric,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_catalog.jsonb_typeof(details) = 'object')
);

-- Retention delete and the per-season write budget.
CREATE INDEX IF NOT EXISTS rank_publication_exclusions_created_at
  ON arena.rank_publication_exclusions (created_at);
CREATE INDEX IF NOT EXISTS rank_publication_exclusions_season_created_at
  ON arena.rank_publication_exclusions (season_id, created_at);
-- "Why is this trader not on the board?"
CREATE INDEX IF NOT EXISTS rank_publication_exclusions_trader
  ON arena.rank_publication_exclusions (source, source_trader_id, created_at DESC);
-- "What did this generation leave out?"
CREATE INDEX IF NOT EXISTS rank_publication_exclusions_cohort
  ON arena.rank_publication_exclusions (score_cohort_id);

ALTER TABLE arena.rank_publication_exclusions OWNER TO postgres;
ALTER TABLE arena.rank_publication_exclusions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON arena.rank_publication_exclusions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON arena.rank_publication_exclusions TO service_role;

COMMENT ON TABLE arena.rank_publication_exclusions IS
  'Scored traders a rank publication attempt left out, with the reason code and the values the rule read. Written by the publisher after its transaction ends (lib/rankings/publication/publication-exclusion-details.ts), at most 20,000 rows per attempt; rows older than 14 days are deleted by the same job. Diagnostic only: no reader on the website depends on it.';

COMMIT;
