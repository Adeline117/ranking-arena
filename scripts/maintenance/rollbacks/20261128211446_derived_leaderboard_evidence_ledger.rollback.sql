-- Rollback of 20261128211446_derived_leaderboard_evidence_ledger.sql.
-- Drops the RPC arena.record_derived_leaderboard_evidence, the two evidence
-- tables (arena.derived_leaderboard_entry_evidence,
-- arena.derived_leaderboard_evidence) and their trigger function, and nothing
-- else.
--
-- Runs only while the evidence is empty: once a derived board is recorded the
-- rows are audit evidence a publication may cite, so this script refuses and
-- the rollback is on the worker side instead (a release that does not call
-- the RPC records nothing new; the tables stay inert). It also refuses if any
-- object outside these two tables depends on them (a step-3 reader must be
-- rolled back first). A second run, after the objects are gone, is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $rollback$
DECLARE
  v_header regclass := pg_catalog.to_regclass('arena.derived_leaderboard_evidence');
  v_entries regclass := pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence');
  v_rows bigint;
BEGIN
  IF v_header IS NULL AND v_entries IS NULL THEN
    IF pg_catalog.to_regprocedure(
         'arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)'
       ) IS NOT NULL
       OR pg_catalog.to_regprocedure(
         'arena.reject_direct_derived_leaderboard_evidence_mutation()'
       ) IS NOT NULL THEN
      RAISE EXCEPTION 'derived evidence functions exist without their tables; refusing a partial rollback';
    END IF;
    RETURN; -- already rolled back
  END IF;
  IF v_header IS NULL OR v_entries IS NULL THEN
    RAISE EXCEPTION 'only one derived evidence table exists; refusing a partial rollback';
  END IF;

  EXECUTE 'LOCK TABLE arena.derived_leaderboard_evidence, arena.derived_leaderboard_entry_evidence IN ACCESS EXCLUSIVE MODE';

  SELECT (SELECT pg_catalog.count(*) FROM arena.derived_leaderboard_evidence)
       + (SELECT pg_catalog.count(*) FROM arena.derived_leaderboard_entry_evidence)
  INTO v_rows;
  IF v_rows <> 0 THEN
    RAISE EXCEPTION
      'derived leaderboard evidence holds % rows; recorded evidence is not rolled back here', v_rows;
  END IF;

  -- Nothing but the tables' own row types, indexes, constraints and triggers
  -- may depend on them (pg_depend from another relation, view or function).
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_depend AS dependency
    JOIN pg_catalog.pg_rewrite AS rule_row
      ON dependency.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
     AND rule_row.oid = dependency.objid
    WHERE dependency.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
      AND dependency.refobjid IN (v_header, v_entries)
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.contype = 'f'
      AND constraint_row.confrelid IN (v_header, v_entries)
      AND constraint_row.conrelid NOT IN (v_header, v_entries)
  ) THEN
    RAISE EXCEPTION 'another object depends on the derived evidence tables; roll it back first';
  END IF;

  DROP FUNCTION arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb);
  DROP TABLE arena.derived_leaderboard_entry_evidence;
  DROP TABLE arena.derived_leaderboard_evidence;
  DROP FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation();

  IF pg_catalog.to_regclass('arena.derived_leaderboard_evidence') IS NOT NULL
     OR pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence') IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'arena.reject_direct_derived_leaderboard_evidence_mutation()'
        ) IS NOT NULL THEN
    RAISE EXCEPTION 'derived evidence rollback left objects behind';
  END IF;
END
$rollback$;

NOTIFY pgrst, 'reload schema';

COMMIT;
