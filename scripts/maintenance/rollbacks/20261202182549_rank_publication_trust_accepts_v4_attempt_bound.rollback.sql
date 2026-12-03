-- Rollback of 20261202182549_rank_publication_trust_accepts_v4_attempt_bound.sql.
-- Restores, verbatim, the body it replaced:
--   arena.rank_publication_native_trust_evidence (20261128214042, a2ab3a86:
--   a metric-trust run for every board, V4 included).
-- After it every V4 board is graded untrusted again, so a V4 source
-- (bitget_futures) is isolated from the next publication of each season; the
-- previous serving heads keep serving until then. No table, grant or caller
-- changes. Refuses when the current body is neither this migration's nor the
-- restored one. A second run, after the rollback, is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $guard$
DECLARE
  v_sha256 text;
BEGIN
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])');
  IF v_sha256 NOT IN (
    -- 20261202182549
    '97cc43a8094547e04d77ed5e3260b220b1155e91951e117d713e7dacae69796a',
    -- 20261128214042 (already rolled back)
    'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5'
  ) THEN
    RAISE EXCEPTION
      'rank_publication_native_trust_evidence is neither the 20261202182549 body nor the restored one: %',
      v_sha256;
  END IF;
END
$guard$;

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
         -- rank-publication-trust-requires-run@1: an outcome alone is not
         -- enough. The board's own metric-trust run must still exist, and the
         -- board must not be inside trust evidence retention (a purge in
         -- progress, or a daily representative kept without its runs).
         bound.source_run_id IS NOT NULL
           AND EXISTS (
             SELECT 1
               FROM arena.metric_trust_runs AS run
              WHERE run.snapshot_id = snapshot.id
                AND run.source_run_id = bound.source_run_id
           )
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
    SELECT outcome.source_run_id, outcome.manifest_raw_object_id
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
  'The native board trust rule (20261118144144 body, verbatim). Called by public.rank_publication_trust_evidence for every snapshot and for a derived board''s cohort.';

DO $restored$
DECLARE
  v_sha256 text;
BEGIN
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])');
  IF v_sha256 <> 'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5' THEN
    RAISE EXCEPTION 'the restored body is not the reviewed 20261128214042 one: %', v_sha256;
  END IF;
END
$restored$;

COMMIT;
