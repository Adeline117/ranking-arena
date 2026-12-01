-- Migration: 20261130140429_leaderboard_outcome_exhaustion_holds_accepts_v4.sql
-- Description: The exhausted-outcome check also accepts a partitioned (V4)
--   capture whose completeness block is signed_boundary (#715).
--
-- Why: bitget_futures is read in two segments (ROI descending, then
--   ascending), each to its boundary page. The two segments are the two
--   partitions of an attempt-bound V4 manifest
--   (arena.ingest.leaderboard-acquisition-manifest@4); the manifest carries
--   the signed_boundary completeness block over both (meta
--   acquisition_attempt.completeness, as V3 does). The worker records the
--   proof with arena.record_leaderboard_exhaustion_evidence, and publication
--   (public.rank_publication_trust_evidence, the Tier-A window receipts) binds
--   an exhausted outcome through arena.leaderboard_outcome_exhaustion_bound;
--   all three go through arena.leaderboard_outcome_exhaustion_holds, which
--   accepted only V3 attempts. Those callers already admit V4 attempts and
--   need no change.
--
-- What: arena.leaderboard_outcome_exhaustion_holds keeps every condition of
--   its 20261115141050 body and replaces the V3-only contract test with:
--     - the attempt's capture contract is V3 or V4, and the manifest RAW's
--       data_contract is the attempt's own;
--     - a V4 attempt is accepted only with a signed_boundary declaration (the
--       only proof made for a partitioned board), and a V3 attempt only with
--       any other declaration (a single page sequence is never two segments).
--   Every V3 result is unchanged (no registered V3 contract is
--   signed_boundary). No table, column, constraint, trigger, caller or
--   registration changes: arena.leaderboard_acquisition_outcomes, pinned by
--   the worker start gate, is untouched (#569), and its CHECKs already admit
--   the outcome (cursor_exhausted; observed = accepted + rejected +
--   deduplicated, the rows past each boundary deduplicated).
--
-- Callers checked (2026-11-30, latest bodies): public.rank_publication_trust_evidence
--   (20261128214042) and its 20261118144144 predecessor admit @3 and @4 and
--   call leaderboard_outcome_exhaustion_bound; the Tier-A window receipts
--   (20261118161307, 20261127202748) call it for any attempt. The metric-trust
--   authority (validate_metric_trust_attempt_outcome_authority) and the
--   readiness reports accept only @2/@3 manifests: a V4 capture never enters
--   metric trust (lib/ingest/serving/metric-trust-publish.ts), so they need
--   no change.
--
-- POSTDEPLOY, after 20261130132622 (#745: the signed_boundary proof it relies
-- on). No source is registered with a V4 signed_boundary contract here, so no
-- result changes until bitget_futures registers (a later migration, after the
-- worker release that captures it). The function keeps its owner and grants.
-- A body that is not the reviewed 20261115141050 one refuses the migration.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
BEGIN
  IF pg_catalog.to_regprocedure('arena.leaderboard_outcome_exhaustion_holds(bigint)') IS NULL
     OR pg_catalog.to_regprocedure(
       'arena.leaderboard_exhaustion_signed_boundary_holds(jsonb,integer,jsonb,text,integer,text,integer,integer,integer,integer)'
     ) IS NULL THEN
    RAISE EXCEPTION 'V4 exhausted outcomes require the signed_boundary proof (20261130132622)';
  END IF;

  -- The replaced function must be its exact 20261115141050 body.
  IF (
       SELECT pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         FROM pg_catalog.pg_proc AS function_row
        WHERE function_row.oid =
              'arena.leaderboard_outcome_exhaustion_holds(bigint)'::pg_catalog.regprocedure
     ) IS DISTINCT FROM '28b91cbfa167780bc29aabbdf55afb410eb614822e9a59f95b4c1c72d9549ba0' THEN
    RAISE EXCEPTION 'V4 exhausted outcomes require the 20261115141050 outcome check body';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION arena.leaderboard_outcome_exhaustion_holds(p_attempt_seq bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT COALESCE((
    SELECT arena.leaderboard_exhaustion_completeness_holds(
             attempt.source_id,
             manifest.meta->'acquisition_attempt'->'completeness',
             outcome.termination_reason,
             outcome.source_page_count,
             outcome.population_report_state,
             outcome.observed_population,
             outcome.accepted_population,
             outcome.rejected_row_count,
             outcome.deduplicated_row_count
           )
      FROM arena.leaderboard_acquisition_outcomes AS outcome
      JOIN arena.leaderboard_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      JOIN arena.raw_objects AS manifest
        ON manifest.id = outcome.manifest_raw_object_id
     WHERE outcome.attempt_seq = p_attempt_seq
       AND outcome.terminal_state = 'unknown'
       AND outcome.acquisition_state = 'complete'
       AND outcome.population_state = 'unknown'
       AND outcome.capture_evidence_state = 'verified'
       AND outcome.population_report_state = 'unknown'
       AND outcome.reported_population IS NULL
       AND outcome.reason_code = 'population_unknown'
       AND outcome.termination_reason IN (
         'cursor_exhausted', 'reported_page_count_reached', 'short_page', 'empty_page'
       )
       AND outcome.source_run_id IS NOT NULL
       AND outcome.source_payload_raw_object_id IS NOT NULL
       AND outcome.diagnostic_raw_object_id IS NULL
       AND outcome.failure_stage IS NULL
       AND NOT outcome.caller_limited
       AND NOT outcome.safety_limited
       AND attempt.capture_contract IN (
         'arena.ingest.leaderboard-acquisition-manifest@3',
         'arena.ingest.leaderboard-acquisition-manifest@4'
       )
       AND manifest.meta->>'data_contract' = attempt.capture_contract
       -- A partitioned (V4) board is proven only by its two signed_boundary
       -- segments; a single page sequence (V3) never by them.
       AND (attempt.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@4') = (
         manifest.meta->'acquisition_attempt'->'completeness'->'declaration'
           ->'end_signal'->>'kind' IS NOT DISTINCT FROM 'signed_boundary'
       )
       AND manifest.trust_artifact_role = 'population_manifest'
       AND manifest.source_run_id = outcome.source_run_id
       AND manifest.content_hash = outcome.source_run_id
       AND NOT manifest.quarantined
  ), false)
$function$;

COMMENT ON FUNCTION arena.leaderboard_outcome_exhaustion_holds(bigint) IS
  'Exhausted outcome shape plus a holding completeness proof: a V3 attempt with a single-sequence declaration, or a V4 attempt with a signed_boundary declaration (20261130140429, #715).';

COMMIT;
