-- Migration: 20261202182549_rank_publication_trust_accepts_v4_attempt_bound.sql
-- Description: The native rank-publication trust rule grades a V4
--   (partitioned, manifest@4) board trust_bound on the attempt evidence its
--   snapshot was bound to, instead of on a metric-trust run it never has
--   (#856).
--
-- Why: bitget_futures is captured in V4 (#715, registered by 20261201005542).
--   A V4 publication grants snapshot authority, never metric authority
--   (worker/src/ingest/fenced-tier-a-publication.ts
--   publishClaimedAttemptBoundLeaderboardSnapshot): it writes no
--   arena.metric_trust_runs row. The native rule (requires-run@1,
--   20261118144144, kept verbatim by 20261128214042) grades a board
--   trust_bound only with such a run, so every PASSED V4 board is graded
--   untrusted and the source is isolated from every season it is expected
--   in: bitget_futures 90D passed its count check twice on 2026-12-02 (1,566
--   and 1,561 rows) and was isolated as "untrusted" by each publication.
--   20261130140429 checked that this rule admits manifest@4 attempts; it
--   does, but the run requirement after it never holds for one.
--
-- What: arena.rank_publication_native_trust_evidence keeps every condition
--   of its current body for every attempt that is not manifest@4, and for a
--   manifest@4 attempt replaces "its metric-trust run exists" with "the
--   snapshot is bound to this very attempt":
--     - snapshot.meta carries the source_run_id, manifest_raw_object_id and
--       acquisition_contract of the bound outcome. The worker writes these
--       three keys in the transaction that publishes the snapshot and fences
--       the attempt (bindSnapshotToAttemptEvidence), so they are the V4
--       counterpart of the run row;
--     - the manifest RAW still exists and is still this attempt's manifest:
--       not quarantined, role population_manifest, its source_run_id and
--       content_hash the outcome's run id, its data_contract the attempt's
--       (the checks arena.leaderboard_outcome_exhaustion_holds makes, here
--       for a complete outcome too). A V3 run pins its manifest through a
--       RESTRICT foreign key; nothing pins a V4 manifest, so RAW retention
--       (30 days) retires the board's trust with it, long after a serving
--       source has published newer boards;
--     - no other PASSED board of the source and timeframe is bound to the
--       same attempt (a V3 run is unique per source run; meta is not).
--   Unchanged for both: the outcome is complete or its exhaustion proof
--   holds (arena.leaderboard_outcome_exhaustion_bound, which accepts a V4
--   attempt only with a signed_boundary proof, 20261130140429), the outcome's
--   source payload is the board's RAW, and the board is not inside trust
--   evidence retention. A manifest@4 attempt with a metric-trust run but no
--   snapshot binding is graded untrusted: V4 has one rule, not two.
--
--   No V3 result changes: the V3 branch is the current body. No table,
--   column, constraint, trigger, grant or caller changes.
--   The callers are untouched: public.rank_publication_trust_evidence, and
--   the derived-board evidence (arena.record_derived_leaderboard_evidence,
--   20261128211446, and the cohort check of 20261128214042), which grade a
--   derived board's native cohort through this function. A V4 native cohort
--   therefore becomes eligible as a derived board's cohort; no V4 source has
--   a derived timeframe today (bitget_futures 7/30/90 are all native).
--
-- Score rows: arena.publication_score_rows_json reads a board's values as
--   evidence when an attempt-bound board write of the board's RAW and run
--   attested them; the V4 publication passes that pair as statsEvidence, so
--   the rows need no change. This migration only stops the board itself
--   from being isolated.
--
-- Guards: the current body must be the reviewed 20261128214042 one (prosrc
--   sha256 a2ab3a86..., byte-identical to 20261118144144) or this migration's
--   own (replay). POSTDEPLOY, after 20261128214042 and 20261130140429.
--
-- Rollback: scripts/maintenance/rollbacks/20261202182549_rank_publication_trust_accepts_v4_attempt_bound.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  IF pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regprocedure('arena.leaderboard_outcome_exhaustion_bound(bigint)') IS NULL
     OR pg_catalog.to_regclass('arena.metric_trust_runs') IS NULL
     OR pg_catalog.to_regclass('arena.trust_evidence_retention_purges') IS NULL
     OR pg_catalog.to_regclass('arena.raw_objects') IS NULL
     OR (
       SELECT pg_catalog.count(*)
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = pg_catalog.to_regclass('arena.raw_objects')
          AND attribute.attname IN (
            'quarantined', 'trust_artifact_role', 'source_run_id', 'content_hash', 'meta')
          AND NOT attribute.attisdropped
     ) <> 5
     OR NOT EXISTS (
       SELECT 1
         FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = pg_catalog.to_regclass('arena.leaderboard_snapshots')
          AND attribute.attname = 'meta'
          AND attribute.atttypid = 'pg_catalog.jsonb'::pg_catalog.regtype
          AND NOT attribute.attisdropped
     ) THEN
    RAISE EXCEPTION
      'the V4 trust rule requires the native trust rule (20261128214042), the V4 outcome check (20261130140429) and arena.leaderboard_snapshots.meta';
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])');
  IF v_sha256 NOT IN (
    -- 20261128214042 (the 20261118144144 body, verbatim)
    'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5',
    -- this migration (replay)
    '97cc43a8094547e04d77ed5e3260b220b1155e91951e117d713e7dacae69796a'
  ) THEN
    RAISE EXCEPTION
      'rank_publication_native_trust_evidence is not the reviewed 20261128214042 body: %',
      v_sha256;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION arena.rank_publication_native_trust_evidence(p_snapshot_ids bigint[])
RETURNS TABLE (
  snapshot_id bigint,
  trust_bound boolean,
  raw_object_id bigint,
  source_run_id text,
  manifest_raw_object_id bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT requested.id,
         -- rank-publication-trust-v4-attempt-bound@1: an outcome alone is not
         -- enough. The board must still carry its own evidence, and must not
         -- be inside trust evidence retention (a purge in progress, or a
         -- daily representative kept without its runs).
         bound.source_run_id IS NOT NULL
           AND CASE
                 -- A V4 (partitioned) board never enters metric trust: its
                 -- evidence is the binding its publication wrote into the
                 -- snapshot, to this very attempt, and the manifest RAW.
                 WHEN bound.capture_contract
                      = 'arena.ingest.leaderboard-acquisition-manifest@4' THEN
                   COALESCE(
                     pg_catalog.jsonb_typeof(snapshot.meta) = 'object'
                     AND snapshot.meta->>'source_run_id' = bound.source_run_id
                     AND snapshot.meta->>'manifest_raw_object_id'
                         = bound.manifest_raw_object_id::text
                     AND snapshot.meta->>'acquisition_contract' = bound.capture_contract,
                     false
                   )
                   -- The manifest RAW is still this attempt's own manifest
                   -- (the checks the exhaustion proof makes, for a complete
                   -- outcome too).
                   AND EXISTS (
                     SELECT 1
                       FROM arena.raw_objects AS manifest_raw
                      WHERE manifest_raw.id = bound.manifest_raw_object_id
                        AND NOT manifest_raw.quarantined
                        AND manifest_raw.trust_artifact_role = 'population_manifest'
                        AND manifest_raw.source_run_id = bound.source_run_id
                        AND manifest_raw.content_hash = bound.source_run_id
                        AND manifest_raw.meta->>'data_contract' = bound.capture_contract
                   )
                   -- One attempt proves one board (a V3 run is unique per
                   -- source run): a second PASSED board bound to the same
                   -- attempt leaves both untrusted.
                   AND NOT EXISTS (
                     SELECT 1
                       FROM arena.leaderboard_snapshots AS twin
                      WHERE twin.source_id = snapshot.source_id
                        AND twin.timeframe = snapshot.timeframe
                        AND twin.raw_object_id = snapshot.raw_object_id
                        AND twin.id <> snapshot.id
                        AND twin.count_check_passed
                        AND twin.meta->>'source_run_id' = bound.source_run_id
                   )
                 -- Every other board: its own metric-trust run must exist
                 -- (rank-publication-trust-requires-run@1, unchanged).
                 ELSE EXISTS (
                   SELECT 1
                     FROM arena.metric_trust_runs AS run
                    WHERE run.snapshot_id = snapshot.id
                      AND run.source_run_id = bound.source_run_id
                 )
               END
           AND NOT EXISTS (
             SELECT 1
               FROM arena.trust_evidence_retention_purges AS purge
              WHERE purge.snapshot_id = snapshot.id
                AND (purge.state = 'in_progress' OR purge.disposition = 'runs_only')
           ),
         snapshot.raw_object_id,
         bound.source_run_id,
         bound.manifest_raw_object_id
  FROM (SELECT DISTINCT pg_catalog.unnest(p_snapshot_ids) AS id) AS requested
  LEFT JOIN arena.leaderboard_snapshots AS snapshot
    ON snapshot.id = requested.id
   AND snapshot.count_check_passed
  LEFT JOIN LATERAL (
    SELECT outcome.source_run_id, outcome.manifest_raw_object_id, attempt.capture_contract
    FROM arena.leaderboard_acquisition_outcomes AS outcome
    JOIN arena.leaderboard_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
    WHERE attempt.source_id = snapshot.source_id
      AND attempt.timeframe = snapshot.timeframe
      AND attempt.capture_contract IN (
        'arena.ingest.leaderboard-acquisition-manifest@3',
        'arena.ingest.leaderboard-acquisition-manifest@4'
      )
      AND outcome.source_run_id IS NOT NULL
      AND outcome.manifest_raw_object_id IS NOT NULL
      AND outcome.source_payload_raw_object_id = snapshot.raw_object_id
      -- Completeness mode: a complete outcome (reported total equal to the
      -- accepted rows), or an exhausted outcome whose recorded proof holds.
      AND (
        outcome.terminal_state = 'complete'
        OR arena.leaderboard_outcome_exhaustion_bound(outcome.attempt_seq)
      )
    ORDER BY outcome.attempt_seq DESC
    LIMIT 1
  ) AS bound ON true
  ORDER BY requested.id
$function$;

ALTER FUNCTION arena.rank_publication_native_trust_evidence(bigint[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.rank_publication_native_trust_evidence(bigint[])
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION arena.rank_publication_native_trust_evidence(bigint[]) IS
  'The native board trust rule: a metric-trust run for every board except a V4 (manifest@4) board, which is graded on the attempt evidence its publication bound into the snapshot (20261202182549). Called by public.rank_publication_trust_evidence for every snapshot and for a derived board''s cohort.';

DO $postflight$
DECLARE
  v_sha256 text;
BEGIN
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])');
  IF v_sha256 <> '97cc43a8094547e04d77ed5e3260b220b1155e91951e117d713e7dacae69796a' THEN
    RAISE EXCEPTION 'rank_publication_native_trust_evidence was not installed as reviewed: %',
      v_sha256;
  END IF;
END
$postflight$;

COMMIT;
