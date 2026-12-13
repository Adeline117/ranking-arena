-- Migration: 20261212193717_trust_evidence_derived_lateral_bounded.sql
-- Created: 2026-12-13T03:37:17Z
-- Description: Bound the derived-board branch of
--   public.rank_publication_trust_evidence(bigint[]) to the requested
--   snapshots (#1048).
--
-- Why: the derived branch is a LEFT JOIN LATERAL correlated only through
--   `snapshot.id = native.snapshot_id`. Inside the (non-inlined, SECURITY
--   DEFINER) SQL function the planner decorrelates it into a merge join over
--   EVERY passed derived snapshot in arena.leaderboard_snapshots and runs the
--   full derived re-proof (cohort native trust + per-entry profile capture
--   check) for each of them on every call. Production 2026-12-13: one call
--   for a single native board took 2.1-6.3 s, grading 1,173 derived snapshots
--   (351 with evidence, 57,533 entry checks). The seal-time
--   record_leaderboard_rank_publication_evidence calls it once per source
--   (25 sources), so the call grew ~6 s/day with the derived snapshot count
--   until it crossed the 50 s step statement timeout
--   (RANK_PUBLICATION_STEP_STATEMENT_TIMEOUT); every season publication has
--   been refused since 2026-12-10 22:12Z and the public boards went stale.
--
-- What changes: one redundant predicate, `AND snapshot.id = ANY
--   (p_snapshot_ids)`, inside the derived LATERAL. Every native row already
--   comes from unnest(p_snapshot_ids), so the result set is identical; the
--   planner now reads only the requested snapshots by primary key (same
--   3-snapshot request: 2141 ms -> 65 ms). No other byte of the body, its
--   signature, volatility, owner or grants changes.
--
-- Guard: the live body must be the reviewed 20261128214042 body (prosrc
--   sha256 ad2df353, production-verified 2026-12-13) or this migration's own
--   (replay).
--
-- Rollback: re-run the 20261128214042 CREATE OR REPLACE of this function
--   (it reintroduces the slow plan; output is identical either way).

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  IF pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL
     OR pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL THEN
    RAISE EXCEPTION 'the bounded trust evidence body requires the 20261128214042 read side';
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])');
  IF v_sha256 NOT IN (
    -- 20261128214042 (production, 2026-12-13)
    'ad2df353ebca6f13977c19a05ceabb923860112ec2ea3eee3fc46f8b2763fc33',
    -- this migration (replay)
    'd5b13550584d45354a6e68cb2c3d04b2e8e7debe98bef01f64d7b409f3c9f345'
  ) THEN
    RAISE EXCEPTION 'rank_publication_trust_evidence is not the reviewed 20261128214042 body: %',
      v_sha256;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint[])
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
  -- rank-publication-trust-derived-evidence@1: every row is the native rule's
  -- (arena.rank_publication_native_trust_evidence); a PASSED derived board
  -- (is_derived, no RAW) is trust_bound only on its recorded evidence
  -- (20261128211446), re-proven here: header present, not in retention, its
  -- whole native cohort still trust-bound, one entry-evidence row per board
  -- entry, and each entry's complete profile capture still proving the
  -- headline values it lists. Missing anything = untrusted.
  SELECT native.snapshot_id,
         CASE
           WHEN derived.snapshot_id IS NULL THEN native.trust_bound
           ELSE derived.trust_bound
         END,
         native.raw_object_id,
         native.source_run_id,
         native.manifest_raw_object_id
  FROM arena.rank_publication_native_trust_evidence(p_snapshot_ids) AS native
  LEFT JOIN LATERAL (
    SELECT snapshot.id AS snapshot_id,
           COALESCE(
             evidence.snapshot_id IS NOT NULL
             AND evidence.contract = 'arena.ingest.derived-leaderboard-evidence@1'
             -- 2. Not inside trust evidence retention (the native rule's check).
             AND NOT EXISTS (
               SELECT 1
                 FROM arena.trust_evidence_retention_purges AS purge
                WHERE purge.snapshot_id = snapshot.id
                  AND (purge.state = 'in_progress' OR purge.disposition = 'runs_only')
             )
             -- 3. The whole cohort: still present, native boards of this
             -- source, each trust-bound under the native rule. Pruned =
             -- untrusted.
             AND (
               SELECT pg_catalog.count(*)
                 FROM arena.leaderboard_snapshots AS cohort
                WHERE cohort.id = ANY (evidence.cohort_snapshot_ids)
                  AND cohort.source_id = snapshot.source_id
                  AND NOT cohort.is_derived
                  AND cohort.raw_object_id IS NOT NULL
             ) = pg_catalog.cardinality(evidence.cohort_snapshot_ids)
             AND (
               SELECT pg_catalog.count(*) FILTER (WHERE cohort_trust.trust_bound)
                 FROM arena.rank_publication_native_trust_evidence(
                        evidence.cohort_snapshot_ids) AS cohort_trust
             ) = pg_catalog.cardinality(evidence.cohort_snapshot_ids)
             -- 4. Exactly one entry-evidence row per board entry.
             AND (
               SELECT pg_catalog.count(*)
                 FROM arena.derived_leaderboard_entry_evidence AS proof
                WHERE proof.snapshot_id = snapshot.id
             ) = (
               SELECT pg_catalog.count(*)
                 FROM arena.leaderboard_entries AS entry
                WHERE entry.snapshot_id = snapshot.id
                  AND entry.scraped_at = snapshot.scraped_at
             )
             -- 5. Every entry proven by a complete capture of this source,
             -- trader and timeframe whose manifest still equals the headline.
             AND NOT EXISTS (
               SELECT 1
                 FROM arena.leaderboard_entries AS entry
                 LEFT JOIN arena.derived_leaderboard_entry_evidence AS proof
                   ON proof.snapshot_id = snapshot.id
                  AND proof.trader_id = entry.trader_id
                 LEFT JOIN arena.profile_acquisition_outcomes AS outcome
                   ON outcome.attempt_seq = proof.profile_attempt_seq
                 LEFT JOIN arena.profile_acquisition_attempts AS attempt
                   ON attempt.attempt_seq = outcome.attempt_seq
                WHERE entry.snapshot_id = snapshot.id
                  AND entry.scraped_at = snapshot.scraped_at
                  AND (
                    proof.snapshot_id IS NULL
                    OR outcome.attempt_seq IS NULL
                    OR attempt.attempt_seq IS NULL
                    OR outcome.terminal_state IS DISTINCT FROM 'complete'
                    OR attempt.source_id IS DISTINCT FROM snapshot.source_id
                    OR attempt.trader_id IS DISTINCT FROM entry.trader_id
                    OR attempt.timeframe IS DISTINCT FROM snapshot.timeframe
                    OR NOT (outcome.attested_metrics @> proof.metrics)
                    OR EXISTS (
                      SELECT 1
                        FROM pg_catalog.unnest(proof.metrics) AS metric(name)
                       WHERE CASE
                               WHEN pg_catalog.jsonb_typeof(
                                      outcome.manifest -> 'metrics' -> metric.name -> 'value'
                                    ) = 'number'
                                 THEN (outcome.manifest -> 'metrics' -> metric.name ->> 'value')
                                        ::pg_catalog.numeric
                             END IS DISTINCT FROM CASE metric.name
                               WHEN 'roi' THEN entry.headline_roi
                               WHEN 'pnl' THEN entry.headline_pnl
                               WHEN 'win_rate' THEN entry.headline_win_rate
                             END
                    )
                  )
             ),
             false
           ) AS trust_bound
    FROM arena.leaderboard_snapshots AS snapshot
    LEFT JOIN arena.derived_leaderboard_evidence AS evidence
      ON evidence.snapshot_id = snapshot.id
    WHERE snapshot.id = native.snapshot_id
      -- Bound the derived branch to the requested snapshots (#1048): without
      -- it the planner decorrelates this LATERAL and grades every PASSED
      -- derived snapshot in the table on each call.
      AND snapshot.id = ANY (p_snapshot_ids)
      AND snapshot.count_check_passed
      AND snapshot.is_derived
      AND snapshot.raw_object_id IS NULL
  ) AS derived ON true
  ORDER BY native.snapshot_id
$function$;

ALTER FUNCTION public.rank_publication_trust_evidence(bigint[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rank_publication_trust_evidence(bigint[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rank_publication_trust_evidence(bigint[]) TO service_role;

DO $postflight$
BEGIN
  IF (
    SELECT pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
    FROM pg_catalog.pg_proc AS function_row
    WHERE function_row.oid =
          pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])')
  ) IS DISTINCT FROM 'd5b13550584d45354a6e68cb2c3d04b2e8e7debe98bef01f64d7b409f3c9f345' THEN
    RAISE EXCEPTION 'rank_publication_trust_evidence did not take the bounded body';
  END IF;
END
$postflight$;

COMMIT;
