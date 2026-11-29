-- Migration: 20261128214042_derived_board_publication_read_side.sql
-- Created: 2026-11-29T05:40:42Z
-- Description: Rank publication accepts a derived leaderboard snapshot that
--   has recorded evidence, and nothing else (#616, step 3 of 4).
--
-- Why: a derived board (is_derived, raw_object_id NULL: a window a source does
--   not publish natively, built from Tier-B profile stats by
--   worker/src/ingest/processors/derive-boards.ts) has no attempt-bound board
--   acquisition, so public.rank_publication_trust_evidence grades it untrusted
--   and publication isolates the whole source (btcc_futures 7D/90D,
--   okx_futures / okx_spot 7D/30D). Owner decision (#616): a derived board is
--   served, but only with a verifiable evidence chain; spec
--   docs/ARENA_REBUILD_SPEC.md §0: derived values carry provenance and an
--   unproven value is NULL. Step 2 (20261128211446) records that chain,
--   checked at write time, in arena.derived_leaderboard_evidence /
--   arena.derived_leaderboard_entry_evidence. This step teaches the three
--   publication readers to accept it; step 4 makes the worker record it.
--   Until step 4 ships no derived evidence exists, so this changes no output.
--
-- What changes:
-- * arena.rank_publication_native_trust_evidence(bigint[]) (new): the native
--   rule, byte-identical to the current public body (prosrc sha256 a2ab3a86,
--   20261118144144), so the derived branch can ask it about the cohort without
--   recursion. Owner-only (no EXECUTE grant).
-- * public.rank_publication_trust_evidence(bigint[]) (rank-publication-trust-
--   derived-evidence@1): every row is the native helper's row; only for a
--   PASSED derived snapshot (count_check_passed, is_derived, raw_object_id
--   NULL) is trust_bound replaced by the derived rule. A derived snapshot is
--   trust_bound iff ALL hold:
--     1. its arena.derived_leaderboard_evidence header exists (LEFT JOIN: a
--        soft reference; missing = untrusted) with the @1 contract;
--     2. it is not inside trust evidence retention (no
--        arena.trust_evidence_retention_purges row in_progress or runs_only:
--        the native rule's check, applied to the derived snapshot);
--     3. every cohort snapshot still exists, is a non-derived board with a RAW
--        of the same source, and is trust_bound under the native rule (which
--        itself requires its metric-trust run and no purge). A cohort
--        snapshot that was pruned (or whose purge is in progress) makes the
--        derived board UNTRUSTED: its eligibility can no longer be re-proven.
--        This is safe in practice: publication grades only the latest boards,
--        whose cohort is at most 72 h old, and retention keeps every
--        superseded passed board for at least 14 days;
--     4. its entry-evidence row count equals its leaderboard_entries count
--        (scraped_at-bound), and every entry has an entry-evidence row;
--     5. every entry's profile outcome still exists, is 'complete', is a
--        capture of the same source, trader and timeframe, attested each
--        proven metric, and its manifest value equals the entry's headline
--        value for each proven metric (profile outcomes are append-only and
--        have no purge path; a missing outcome fails closed).
--   raw_object_id / source_run_id / manifest_raw_object_id stay the native
--   helper's (NULL for a derived board). Native rows are unchanged.
-- * arena.leaderboard_rank_publication_source_evidence gains
--   derived_evidence_snapshot_ids bigint[] NOT NULL DEFAULT '{}' (CHECK: no
--   NULL element, a subset of snapshot_ids): the derived evidence identity
--   (arena.derived_leaderboard_evidence.snapshot_id, append-only, which names
--   the contract and the cohort) of the source's derived boards.
-- * public.record_leaderboard_rank_publication_evidence
--   (leaderboard-rank-publication-evidence@4): as @3, plus: the RAW / run /
--   manifest arrays aggregate only non-NULL values (a derived board has none;
--   for a native board trust_bound already implies all three, so native rows
--   are unchanged) and the derived boards' ids are stored in
--   derived_evidence_snapshot_ids. The grade stays 'attempt_bound' (the chain
--   is attempt-bound: native cohort acquisitions + profile acquisitions), so
--   arena.require_rank_publication_evidence (COMMIT-time fence) and the public
--   evidence view are unchanged; the preflight pins the fence's body.
-- * arena.publication_score_rows_json (publication-score-rows@5): for a row
--   of a derived board, headline roi / pnl / win_rate are used only when
--   proven by its entry evidence (metric listed, outcome complete and of the
--   same source / trader / timeframe, captured inside the freshness window,
--   attested, manifest value equal to the headline); otherwise NULL, with no trader_stats fallback, and named in
--   unevidenced_metrics. A row without a proven roi and pnl is therefore not
--   rankable under 'roi_pnl', but it is kept (score rows must still equal the
--   board's rank-limited entries). Its as_of is no newer than the capture
--   that proved a headline (as for a profile-attested value). Every other metric,
--   and every native row, is unchanged (same 21 keys, so the columnar bundle
--   of 20261127103322 is unaffected).
--
-- Worker startup gate: none of these functions, the new column or their
--   markers is pinned by worker/src/ingest/attempt-bound-capture-readiness.ts
--   or the metric-trust / partitioned-V4 readiness RPCs; this touches no
--   trigger, column or constraint of a table they pin (sources,
--   leaderboard_snapshots, raw_objects, acquisition attempts / outcomes,
--   Tier-A execution tables) nor any table 20261111192134 guards.
--
-- Deploy order: POSTDEPLOY, after 20261128211446 (its tables). The deployed
--   scoring worker accepts @2 / @3 only, so it would refuse to publish once
--   this replaces @3 with @4: ship the publisher release that also accepts @4
--   (lib/rankings/publication/publish-season.ts) BEFORE applying this. The
--   ingest worker is unaffected. Step 4 (the worker recording derived
--   evidence) may ship in either order; until it does, no derived board is
--   trusted.
--
-- Guards: each replaced body must be the reviewed one (sha256 of prosrc) or
--   this migration's own (replay): rank_publication_trust_evidence a2ab3a86
--   (20261118144144, production-verified 2026-11-29),
--   record_leaderboard_rank_publication_evidence a30a9702 (@3,
--   20261116210657), publication_score_rows_json d7fc97d6 (@4,
--   20261120233328); require_rank_publication_evidence must stay 6d93a36f.
--
-- Rollback: scripts/maintenance/rollbacks/20261128214042_derived_board_publication_read_side.rollback.sql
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
  IF pg_catalog.to_regclass('arena.derived_leaderboard_evidence') IS NULL
     OR pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_rank_publication_source_evidence') IS NULL
     OR pg_catalog.to_regclass('arena.trust_evidence_retention_purges') IS NULL
     OR pg_catalog.to_regclass('arena.profile_acquisition_outcomes') IS NULL
     OR pg_catalog.to_regclass('arena.profile_acquisition_attempts') IS NULL
     OR pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regprocedure(
          'public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)') IS NULL
     OR pg_catalog.to_regprocedure('arena.require_rank_publication_evidence()') IS NULL
     OR pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL
     OR pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL THEN
    RAISE EXCEPTION
      'the derived board read side requires the derived evidence ledger (20261128211446) and the publication evidence chain';
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])');
  IF v_sha256 NOT IN (
    -- 20261118144144 (production, 2026-11-29)
    'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5',
    -- this migration (replay)
    'ad2df353ebca6f13977c19a05ceabb923860112ec2ea3eee3fc46f8b2763fc33'
  ) THEN
    RAISE EXCEPTION 'rank_publication_trust_evidence is not the reviewed 20261118144144 body: %',
      v_sha256;
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure(
          'public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)');
  IF v_sha256 NOT IN (
    -- @3, 20261116210657
    'a30a9702f61f60f206f441ba62379ae1701a45d3673219684e5c8606bcaf5c40',
    -- @4, this migration (replay)
    '34062daa356cb44eb9eb497c86abf671f858b3601b886881d6c38faf45c631b1'
  ) THEN
    RAISE EXCEPTION
      'record_leaderboard_rank_publication_evidence is not the reviewed @3 body (20261116210657): %',
      v_sha256;
  END IF;

  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('arena.publication_score_rows_json(text,integer,integer)');
  IF v_sha256 NOT IN (
    -- @4, 20261120233328
    'd7fc97d626c831e0eb3d3a1e5adf9354d37d89bfbcad300b9e147de9ea865b18',
    -- @5, this migration (replay)
    '9ea377853a00fb68b3fefee1be492fe54f90f1566ce4513c4a566e39aeaa7917'
  ) THEN
    RAISE EXCEPTION 'publication_score_rows_json is not the reviewed @4 body (20261120233328): %',
      v_sha256;
  END IF;

  -- Not replaced: the COMMIT-time fence accepts an 'attempt_bound' row with a
  -- digest, which @4 writes for a derived source too.
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = pg_catalog.to_regprocedure('arena.require_rank_publication_evidence()');
  IF v_sha256 <> '6d93a36f5d91989127b63f363b437774aeecab422dfe41ca09997757c6ef9a84' THEN
    RAISE EXCEPTION 'require_rank_publication_evidence is not the reviewed 20261116210657 body: %',
      v_sha256;
  END IF;

  -- The helper is new, or this migration's own (replay).
  IF pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])') IS NOT NULL
     AND (
       SELECT pg_catalog.encode(
         pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
       FROM pg_catalog.pg_proc AS function_row
       WHERE function_row.oid =
             pg_catalog.to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])')
     ) <> 'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5' THEN
    RAISE EXCEPTION 'arena.rank_publication_native_trust_evidence exists with another body';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Publication evidence: the derived evidence identity of a source.
-- ---------------------------------------------------------------------------
ALTER TABLE arena.leaderboard_rank_publication_source_evidence
  ADD COLUMN IF NOT EXISTS derived_evidence_snapshot_ids bigint[] NOT NULL DEFAULT '{}';
DO $derived_identity_check$
BEGIN
  -- Added once (a replay finds it).
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
          'arena.leaderboard_rank_publication_source_evidence'::pg_catalog.regclass
      AND constraint_row.conname = 'rank_publication_evidence_derived_snapshot_ids_shape'
  ) THEN
    ALTER TABLE arena.leaderboard_rank_publication_source_evidence
      ADD CONSTRAINT rank_publication_evidence_derived_snapshot_ids_shape
      CHECK (
        pg_catalog.array_position(derived_evidence_snapshot_ids, NULL) IS NULL
        AND derived_evidence_snapshot_ids <@ snapshot_ids
      ) NOT VALID;
  END IF;
END
$derived_identity_check$;
ALTER TABLE arena.leaderboard_rank_publication_source_evidence
  VALIDATE CONSTRAINT rank_publication_evidence_derived_snapshot_ids_shape;
COMMENT ON COLUMN arena.leaderboard_rank_publication_source_evidence.derived_evidence_snapshot_ids IS
  'Derived boards of this source (arena.derived_leaderboard_evidence.snapshot_id): sealed on recorded derived evidence (#616). Empty for native boards.';

-- ---------------------------------------------------------------------------
-- The native rule, verbatim (prosrc identical to the 20261118144144 body).
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- The one evidence predicate: native rows unchanged, derived boards on their
-- recorded evidence.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Seal-time evidence binding @4.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_leaderboard_rank_publication_evidence(
  p_season_id text,
  p_score_cohort_id uuid,
  p_source_publications jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_publication arena.leaderboard_rank_publications%ROWTYPE;
  v_item record;
  v_snapshot_ids bigint[];
  v_valid_count integer;
  v_raw_object_ids bigint[];
  v_run_ids text[];
  v_manifest_ids bigint[];
  v_derived_ids bigint[];
  v_bound_count integer;
  v_score_input_sha256 text;
  v_grades jsonb := '{}'::jsonb;
BEGIN
  -- leaderboard-rank-publication-evidence@4 (attempt-bound + score-input digest required;
  -- a derived board is bound by its recorded derived evidence)
  SELECT publication.*
  INTO v_publication
  FROM ONLY arena.leaderboard_rank_publications AS publication
  WHERE publication.id = p_score_cohort_id
    AND publication.season_id = p_season_id
    AND publication.xmin = pg_catalog.pg_current_xact_id()::pg_catalog.xid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence may be recorded only by the transaction that sealed the cohort'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_source_publications) IS DISTINCT FROM 'array'
     OR (
       SELECT pg_catalog.array_agg(item.value->>'source' ORDER BY item.value->>'source')
       FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
     ) IS DISTINCT FROM (
       SELECT pg_catalog.array_agg(proof.value->>'source' ORDER BY proof.value->>'source')
       FROM pg_catalog.jsonb_array_elements(v_publication.proofs) AS proof(value)
     ) THEN
    RAISE EXCEPTION 'evidence sources must equal the sealed publication sources'
      USING ERRCODE = '22023';
  END IF;

  FOR v_item IN
    SELECT item.value->>'source' AS source, item.value->'snapshot_ids' AS snapshot_ids,
           item.value->>'score_input_sha256' AS score_input_sha256
    FROM pg_catalog.jsonb_array_elements(p_source_publications) AS item(value)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.snapshot_ids) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(v_item.snapshot_ids) NOT BETWEEN 1 AND 64 THEN
      RAISE EXCEPTION 'evidence for % needs 1..64 snapshot ids', v_item.source
        USING ERRCODE = '22023';
    END IF;
    SELECT pg_catalog.array_agg(DISTINCT (id.value)::bigint ORDER BY (id.value)::bigint)
    INTO v_snapshot_ids
    FROM pg_catalog.jsonb_array_elements_text(v_item.snapshot_ids) AS id(value);

    SELECT pg_catalog.count(*)::integer
    INTO v_valid_count
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.sources AS source_row ON source_row.id = snapshot.source_id
    WHERE snapshot.id = ANY (v_snapshot_ids)
      AND snapshot.count_check_passed
      AND snapshot.timeframe = pg_catalog.rtrim(p_season_id, 'D')::smallint
      AND COALESCE(
            NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
            source_row.slug
          ) = v_item.source;
    IF v_valid_count <> pg_catalog.cardinality(v_snapshot_ids) THEN
      RAISE EXCEPTION 'evidence snapshots for % are not passed % boards of that source',
        v_item.source, p_season_id
        USING ERRCODE = '23514';
    END IF;

    -- A native board's trust implies its RAW, run and manifest; a derived
    -- board has none of them, so only non-NULL values are aggregated.
    SELECT pg_catalog.count(*) FILTER (WHERE evidence.trust_bound)::integer,
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.raw_object_id)
             FILTER (WHERE evidence.trust_bound AND evidence.raw_object_id IS NOT NULL), '{}'),
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.source_run_id)
             FILTER (WHERE evidence.trust_bound AND evidence.source_run_id IS NOT NULL), '{}'),
           COALESCE(pg_catalog.array_agg(DISTINCT evidence.manifest_raw_object_id)
             FILTER (WHERE evidence.trust_bound AND evidence.manifest_raw_object_id IS NOT NULL),
             '{}')
    INTO v_bound_count, v_raw_object_ids, v_run_ids, v_manifest_ids
    FROM public.rank_publication_trust_evidence(v_snapshot_ids) AS evidence;
    IF v_bound_count <> pg_catalog.cardinality(v_snapshot_ids) THEN
      RAISE EXCEPTION 'rank publication requires attempt-bound evidence: % has % of % boards bound',
        v_item.source, v_bound_count, pg_catalog.cardinality(v_snapshot_ids)
        USING ERRCODE = '23514';
    END IF;

    -- The derived evidence identity of the source's derived boards (all of
    -- them are trust-bound, so each has its recorded evidence header).
    SELECT COALESCE(pg_catalog.array_agg(snapshot.id ORDER BY snapshot.id), '{}')
    INTO v_derived_ids
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.derived_leaderboard_evidence AS derived
      ON derived.snapshot_id = snapshot.id
    WHERE snapshot.id = ANY (v_snapshot_ids)
      AND snapshot.is_derived
      AND snapshot.raw_object_id IS NULL;

    -- The canonical digest of the score-input rows the orchestrator scored for
    -- this source (lib/rankings/publication/score-input-digest.ts,
    -- arena-score-input-set@1), so the sealed scores can be recomputed from
    -- the evidence.
    v_score_input_sha256 := v_item.score_input_sha256;
    IF v_score_input_sha256 IS NULL OR v_score_input_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'evidence for % needs a lowercase sha256 score_input_sha256', v_item.source
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO arena.leaderboard_rank_publication_source_evidence (
      score_cohort_id, season_id, source, evidence_grade, snapshot_ids,
      raw_object_ids, source_run_ids, manifest_raw_object_ids, score_input_sha256,
      derived_evidence_snapshot_ids
    ) VALUES (
      p_score_cohort_id, p_season_id, v_item.source, 'attempt_bound', v_snapshot_ids,
      v_raw_object_ids, v_run_ids, v_manifest_ids, v_score_input_sha256,
      v_derived_ids
    );
    v_grades := v_grades || pg_catalog.jsonb_build_object(v_item.source, 'attempt_bound');
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'leaderboard-rank-publication-evidence@4',
    'season_id', p_season_id,
    'score_cohort_id', p_score_cohort_id,
    'grades', v_grades
  );
END;
$function$;

ALTER FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- Publication score rows @5.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION arena.publication_score_rows_json(
  p_window text,
  p_per_platform_limit int,
  p_max_age_hours int
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  -- publication-score-rows@5 (board headline + board- or profile-attested trader_stats;
  -- a board-attested value is as fresh as its board; a derived board's headline
  -- only when its entry evidence proves it)
  WITH requested AS MATERIALIZED (
    SELECT
      CASE p_window
        WHEN '7D' THEN 7::pg_catalog.int2
        WHEN '30D' THEN 30::pg_catalog.int2
        WHEN '90D' THEN 90::pg_catalog.int2
        ELSE NULL::pg_catalog.int2
      END AS timeframe,
      pg_catalog.now()
        - pg_catalog.make_interval(hours => p_max_age_hours)
        AS requested_cutoff
  ),
  serving_source AS MATERIALIZED (
    SELECT
      source.id,
      source.product_type,
      source.currency,
      COALESCE(
        NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
        source.slug
      ) AS platform
    FROM arena.sources AS source
    WHERE source.status = 'active'
      AND source.serving_mode = 'serving'
      AND source.currency = ANY (
        ARRAY['USDT', 'USDx', 'USDC', 'USD']::pg_catalog.text[]
      )
      AND pg_catalog.btrim(
        COALESCE(source.meta->>'legacy_platform', '')
      ) <> 'null'
      AND NOT (
        source.slug = ANY (
          ARRAY['bitget_bots_futures', 'bitget_bots_spot']::pg_catalog.text[]
        )
        OR source.adapter_slug = 'bitget_bots'
      )
  ),
  latest_passed AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id AS snapshot_id,
      snapshot.source_id,
      snapshot.timeframe,
      snapshot.scraped_at,
      snapshot.raw_object_id,
      -- A derived board (20261128211446): its headline values are only as
      -- good as the entry evidence that proves them.
      (snapshot.is_derived AND snapshot.raw_object_id IS NULL) AS derived_board
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN serving_source AS source
      ON source.id = snapshot.source_id
    CROSS JOIN requested
    WHERE snapshot.count_check_passed
      AND snapshot.timeframe = requested.timeframe
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  -- Source runs of the attempt-bound acquisitions whose source payload is the
  -- selected board's RAW (same source and timeframe). A trader_stats value is
  -- evidence only when an attempt-bound board write of exactly this RAW and
  -- one of these runs attested it (20261116205144). Whether that acquisition
  -- is complete is the board's own trust gate
  -- (public.rank_publication_trust_evidence; an unbound board is isolated).
  board_runs AS MATERIALIZED (
    SELECT
      latest.snapshot_id,
      pg_catalog.array_agg(DISTINCT outcome.source_run_id) AS source_run_ids
    FROM latest_passed AS latest
    JOIN arena.leaderboard_acquisition_outcomes AS outcome
      ON outcome.source_payload_raw_object_id = latest.raw_object_id
    JOIN arena.leaderboard_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
     AND attempt.source_id = latest.source_id
     AND attempt.timeframe = latest.timeframe
    WHERE outcome.source_run_id IS NOT NULL
    GROUP BY latest.snapshot_id
  ),
  alias_board_watermarks AS MATERIALIZED (
    SELECT source.platform, pg_catalog.min(latest.scraped_at) AS board_as_of
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    GROUP BY source.platform
  ),
  attested_rows AS (
    SELECT
      latest.snapshot_id,
      latest.scraped_at AS board_scraped_at,
      source.platform,
      source.product_type,
      source.currency,
      entry.rank,
      entry.headline_roi,
      entry.headline_pnl,
      entry.headline_win_rate,
      trader.exchange_trader_id,
      trader.trader_kind,
      trader.nickname,
      trader.avatar_url_mirror,
      trader.avatar_url_origin,
      stats.trader_id AS stats_trader_id,
      stats.roi AS stats_roi,
      stats.pnl AS stats_pnl,
      stats.win_rate AS stats_win_rate,
      stats.mdd AS stats_mdd,
      stats.copier_count AS stats_copier_count,
      stats.total_positions AS stats_total_positions,
      stats.sharpe AS stats_sharpe,
      (stats.extras->>'sortino')::pg_catalog.numeric AS stats_sortino,
      (stats.extras->>'calmar')::pg_catalog.numeric AS stats_calmar,
      (stats.extras->>'volatility')::pg_catalog.numeric AS stats_volatility,
      CASE
        WHEN stats.evidence_raw_object_id IS NOT NULL
         AND stats.evidence_raw_object_id = latest.raw_object_id
         AND stats.evidence_source_run_id = ANY (run.source_run_ids)
          THEN stats.evidence_metrics
        ELSE ARRAY[]::pg_catalog.text[]
      END AS board_attested,
      COALESCE(profile.metrics, ARRAY[]::pg_catalog.text[]) AS profile_attested,
      profile.captured_at AS profile_captured_at,
      latest.derived_board,
      COALESCE(derived_proof.roi_proven, false) AS derived_roi_proven,
      COALESCE(derived_proof.pnl_proven, false) AS derived_pnl_proven,
      COALESCE(derived_proof.win_rate_proven, false) AS derived_win_rate_proven,
      derived_proof.captured_at AS derived_captured_at
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    JOIN arena.leaderboard_entries AS entry
      ON entry.snapshot_id = latest.snapshot_id
     AND entry.scraped_at = latest.scraped_at
    JOIN arena.traders AS trader
      ON trader.id = entry.trader_id
    CROSS JOIN requested
    LEFT JOIN board_runs AS run
      ON run.snapshot_id = latest.snapshot_id
    -- No trader_stats.as_of cutoff: as_of is the row's OLDEST surviving
    -- headline fact (a column an old profile crawl left behind freezes it for
    -- good), not the age of the values used here. A board-attested value was
    -- written by the selected board (same RAW and run, enforced below), so it
    -- is as fresh as that board; a profile-attested value is as fresh as its
    -- capture (checked in the lateral). Every other value stays unevidenced.
    LEFT JOIN arena.trader_stats AS stats
      ON stats.trader_id = trader.id
     AND stats.timeframe = latest.timeframe
    -- A profile attestation (20261116215328) counts only when it is a
    -- COMPLETE capture of this very source, trader and timeframe whose
    -- capture time is inside the board's freshness window. Capture time is
    -- the database-owned attempt start (before the fetch): never newer than
    -- the data it attests. The table trigger
    -- already guarantees the stored values equal the captured ones and strips
    -- any value a later write changed.
    LEFT JOIN LATERAL (
      SELECT stats.profile_evidence_metrics AS metrics, attempt.recorded_started_at AS captured_at
      FROM arena.profile_acquisition_outcomes AS outcome
      JOIN arena.profile_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      WHERE outcome.attempt_seq = stats.profile_evidence_attempt_seq
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = trader.id
        AND attempt.timeframe = latest.timeframe
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS profile ON true
    -- A derived board entry's headline value is proven only by its entry
    -- evidence (20261128211446): the metric is listed, and the cited COMPLETE
    -- capture of this source, trader and timeframe, inside the freshness
    -- window, attested it with exactly this value. Native boards never match
    -- (derived_board is false).
    LEFT JOIN LATERAL (
      SELECT
        attempt.recorded_started_at AS captured_at,
        'roi' = ANY (proof.metrics)
          AND 'roi' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,roi,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,roi,value}')::pg_catalog.numeric
              END = entry.headline_roi
          AS roi_proven,
        'pnl' = ANY (proof.metrics)
          AND 'pnl' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,pnl,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,pnl,value}')::pg_catalog.numeric
              END = entry.headline_pnl
          AS pnl_proven,
        'win_rate' = ANY (proof.metrics)
          AND 'win_rate' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,win_rate,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,win_rate,value}')::pg_catalog.numeric
              END = entry.headline_win_rate
          AS win_rate_proven
      FROM arena.derived_leaderboard_entry_evidence AS proof
      JOIN arena.derived_leaderboard_evidence AS header
        ON header.snapshot_id = proof.snapshot_id
      JOIN arena.profile_acquisition_outcomes AS outcome
        ON outcome.attempt_seq = proof.profile_attempt_seq
      JOIN arena.profile_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      WHERE latest.derived_board
        AND proof.snapshot_id = latest.snapshot_id
        AND proof.trader_id = entry.trader_id
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = entry.trader_id
        AND attempt.timeframe = latest.timeframe
        -- Inside the freshness window, like a profile attestation: a stale
        -- capture proves nothing, and the row is kept (with NULLs) rather
        -- than dropped by the as_of cutoff below, so the score rows still
        -- match the board's rank-limited entries.
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS derived_proof ON true
    WHERE (entry.rank IS NULL OR entry.rank <= p_per_platform_limit)
      AND latest.scraped_at > requested.requested_cutoff
  ),
  merged_rows AS (
    SELECT
      attested_row.*,
      attested_row.board_attested || attested_row.profile_attested AS attested
    FROM attested_rows AS attested_row
  ),
  score_rows AS (
    SELECT
      attested_row.platform,
      CASE
        WHEN attested_row.product_type = 'spot' THEN 'spot'
        ELSE 'futures'
      END AS market_type,
      attested_row.exchange_trader_id AS trader_key,
      attested_row.rank AS board_rank,
      -- Headline from the board entry; a value the board lacks only when an
      -- attestation covers the trader_stats value.
      -- (GREATEST/LEAST ignore NULL, so NULL is kept explicitly.)
      -- A derived board: the headline only when its entry evidence proves
      -- it, never a trader_stats value.
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_roi_proven
                 THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000) END
        WHEN attested_row.headline_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000)
        WHEN 'roi' = ANY (attested_row.attested) AND attested_row.stats_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_roi, -10000), 10000)
        ELSE NULL::pg_catalog.numeric
      END AS roi_pct,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_pnl_proven THEN attested_row.headline_pnl END
        ELSE COALESCE(
          attested_row.headline_pnl,
          CASE WHEN 'pnl' = ANY (attested_row.attested) THEN attested_row.stats_pnl END
        )
      END AS pnl_usd,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_win_rate_proven
                 THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100) END
        WHEN attested_row.headline_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100)
        WHEN 'win_rate' = ANY (attested_row.attested) AND attested_row.stats_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_win_rate, 0), 100)
        ELSE NULL::pg_catalog.numeric
      END AS win_rate,
      CASE
        WHEN 'mdd' = ANY (attested_row.attested) AND attested_row.stats_mdd IS NOT NULL
          THEN LEAST(pg_catalog.abs(attested_row.stats_mdd), 100)
        ELSE NULL::pg_catalog.numeric
      END AS max_drawdown,
      CASE WHEN 'copier_count' = ANY (attested_row.attested) THEN attested_row.stats_copier_count END
        AS copiers,
      CASE WHEN 'total_positions' = ANY (attested_row.attested) THEN attested_row.stats_total_positions END
        AS trades_count,
      CASE WHEN 'sharpe' = ANY (attested_row.attested) THEN attested_row.stats_sharpe END AS sharpe_ratio,
      CASE WHEN 'sortino' = ANY (attested_row.attested) THEN attested_row.stats_sortino END AS sortino_ratio,
      CASE WHEN 'calmar' = ANY (attested_row.attested) THEN attested_row.stats_calmar END AS calmar_ratio,
      CASE WHEN 'volatility' = ANY (attested_row.attested) THEN attested_row.stats_volatility END
        AS volatility_pct,
      pg_catalog.array_remove(
        ARRAY[
          -- A derived board names a headline (or trader_stats) value it
          -- refused for lack of entry evidence.
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_roi_proven
                         AND (attested_row.headline_roi IS NOT NULL
                              OR attested_row.stats_roi IS NOT NULL)
                     THEN 'roi_pct' END
            WHEN attested_row.headline_roi IS NULL AND attested_row.stats_roi IS NOT NULL
                AND NOT ('roi' = ANY (attested_row.attested))
              THEN 'roi_pct'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_pnl_proven
                         AND (attested_row.headline_pnl IS NOT NULL
                              OR attested_row.stats_pnl IS NOT NULL)
                     THEN 'pnl_usd' END
            WHEN attested_row.headline_pnl IS NULL AND attested_row.stats_pnl IS NOT NULL
                AND NOT ('pnl' = ANY (attested_row.attested))
              THEN 'pnl_usd'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_win_rate_proven
                         AND (attested_row.headline_win_rate IS NOT NULL
                              OR attested_row.stats_win_rate IS NOT NULL)
                     THEN 'win_rate' END
            WHEN attested_row.headline_win_rate IS NULL AND attested_row.stats_win_rate IS NOT NULL
                AND NOT ('win_rate' = ANY (attested_row.attested))
              THEN 'win_rate'
          END,
          CASE WHEN attested_row.stats_mdd IS NOT NULL AND NOT ('mdd' = ANY (attested_row.attested))
            THEN 'max_drawdown' END,
          CASE WHEN attested_row.stats_copier_count IS NOT NULL
                AND NOT ('copier_count' = ANY (attested_row.attested))
            THEN 'copiers' END,
          CASE WHEN attested_row.stats_total_positions IS NOT NULL
                AND NOT ('total_positions' = ANY (attested_row.attested))
            THEN 'trades_count' END,
          CASE WHEN attested_row.stats_sharpe IS NOT NULL AND NOT ('sharpe' = ANY (attested_row.attested))
            THEN 'sharpe_ratio' END,
          CASE WHEN attested_row.stats_sortino IS NOT NULL AND NOT ('sortino' = ANY (attested_row.attested))
            THEN 'sortino_ratio' END,
          CASE WHEN attested_row.stats_calmar IS NOT NULL AND NOT ('calmar' = ANY (attested_row.attested))
            THEN 'calmar_ratio' END,
          CASE WHEN attested_row.stats_volatility IS NOT NULL
                AND NOT ('volatility' = ANY (attested_row.attested))
            THEN 'volatility_pct' END
        ]::pg_catalog.text[],
        NULL
      ) AS unevidenced_metrics,
      attested_row.trader_kind,
      attested_row.nickname AS handle,
      COALESCE(attested_row.avatar_url_mirror, attested_row.avatar_url_origin) AS avatar_url,
      attested_row.currency,
      -- A board-attested value is an observation of the selected board; a
      -- profile-attested value is as old as its capture, and so is a derived
      -- headline its entry evidence proved.
      LEAST(
        attested_row.board_scraped_at,
        CASE WHEN pg_catalog.cardinality(attested_row.profile_attested) > 0
          THEN attested_row.profile_captured_at END,
        CASE WHEN attested_row.derived_board
               AND (attested_row.derived_roi_proven
                    OR attested_row.derived_pnl_proven
                    OR attested_row.derived_win_rate_proven)
          THEN attested_row.derived_captured_at END
      ) AS as_of
    FROM merged_rows AS attested_row
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'platform', score_row.platform,
        'market_type', score_row.market_type,
        'trader_key', score_row.trader_key,
        'board_rank', score_row.board_rank,
        'roi_pct', score_row.roi_pct,
        'pnl_usd', score_row.pnl_usd,
        'win_rate', score_row.win_rate,
        'max_drawdown', score_row.max_drawdown,
        'copiers', score_row.copiers,
        'trades_count', score_row.trades_count,
        'sharpe_ratio', score_row.sharpe_ratio,
        'sortino_ratio', score_row.sortino_ratio,
        'calmar_ratio', score_row.calmar_ratio,
        'volatility_pct', score_row.volatility_pct,
        'unevidenced_metrics', pg_catalog.to_jsonb(score_row.unevidenced_metrics),
        'trader_kind', score_row.trader_kind,
        'handle', score_row.handle,
        'avatar_url', score_row.avatar_url,
        'currency', score_row.currency,
        'as_of', score_row.as_of,
        'board_as_of', board_watermark.board_as_of
      )
      ORDER BY score_row.platform, score_row.board_rank, score_row.trader_key
    ),
    '[]'::pg_catalog.jsonb
  )
  FROM score_rows AS score_row
  LEFT JOIN alias_board_watermarks AS board_watermark
    ON board_watermark.platform = score_row.platform
  CROSS JOIN requested
  WHERE score_row.as_of > requested.requested_cutoff
$function$;

ALTER FUNCTION arena.publication_score_rows_json(text, int, int) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.publication_score_rows_json(text, int, int)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION arena.publication_score_rows_json(text, int, int) IS
  'Publication score rows: headline metrics from the bound board entry (a derived board''s only when its entry evidence proves them); a trader_stats value only when an attempt-bound write of that board RAW, or a complete fresh profile capture of the same source/trader/timeframe, attested it; unevidenced_metrics lists refused values.';

DO $postflight$
DECLARE
  v_expected record;
  v_row pg_catalog.pg_proc%ROWTYPE;
BEGIN
  FOR v_expected IN
    SELECT *
    FROM (VALUES
      ('arena.rank_publication_native_trust_evidence(bigint[])',
       'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5', 's', false),
      ('public.rank_publication_trust_evidence(bigint[])',
       'ad2df353ebca6f13977c19a05ceabb923860112ec2ea3eee3fc46f8b2763fc33', 's', true),
      ('public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)',
       '34062daa356cb44eb9eb497c86abf671f858b3601b886881d6c38faf45c631b1', 'v', true),
      ('arena.publication_score_rows_json(text,integer,integer)',
       '9ea377853a00fb68b3fefee1be492fe54f90f1566ce4513c4a566e39aeaa7917', 's', false),
      ('arena.require_rank_publication_evidence()',
       '6d93a36f5d91989127b63f363b437774aeecab422dfe41ca09997757c6ef9a84', 'v', false)
    ) AS expected(signature, sha256, volatility, service_role_executes)
  LOOP
    SELECT function_row.* INTO STRICT v_row
    FROM pg_catalog.pg_proc AS function_row
    WHERE function_row.oid = pg_catalog.to_regprocedure(v_expected.signature);
    IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_row.prosrc, 'UTF8')), 'hex')
         <> v_expected.sha256
       OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
       OR NOT v_row.prosecdef
       OR v_row.provolatile <> v_expected.volatility
       OR v_row.proowner <> 'postgres'::pg_catalog.regrole
       OR pg_catalog.has_function_privilege('anon', v_row.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_row.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_row.oid, 'EXECUTE')
          IS DISTINCT FROM v_expected.service_role_executes THEN
      RAISE EXCEPTION '% did not take the reviewed derived-board read-side shape',
        v_expected.signature;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
          'arena.leaderboard_rank_publication_source_evidence'::pg_catalog.regclass
      AND constraint_row.conname = 'rank_publication_evidence_derived_snapshot_ids_shape'
      AND constraint_row.convalidated
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid =
          'arena.leaderboard_rank_publication_source_evidence'::pg_catalog.regclass
      AND attribute.attname = 'derived_evidence_snapshot_ids'
      AND attribute.atttypid = 'bigint[]'::pg_catalog.regtype
      AND attribute.attnotnull
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'derived_evidence_snapshot_ids did not take the reviewed shape';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
