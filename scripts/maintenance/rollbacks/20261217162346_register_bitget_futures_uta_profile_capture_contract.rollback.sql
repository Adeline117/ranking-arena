-- Rollback of 20261217162346_register_bitget_futures_uta_profile_capture_contract.sql.
-- Removes the one registry row it inserted
-- (bitget_futures_uta-profile-capture@1), and nothing else. The type 1 row
-- bitget_futures-profile-capture@1 of 20261216123944 is never touched.
--
-- arena.profile_capture_contracts is append-only (trigger
-- profile_capture_contracts_reject_row_mutation of 20261116215328), so this
-- disables that trigger for its own DELETE and re-enables it in the same
-- transaction; the postflight proves it is enabled again before COMMIT.
--
-- Runs only while the row is still useless as evidence:
--   - the row is exactly the registered one (name, sha256, timeframes,
--     metrics), or already gone (second run, a no-op);
--   - no profile acquisition attempt cites it. Once one does, the attempt's
--     foreign key keeps the row (ON DELETE RESTRICT) and the recorded
--     evidence must stay auditable: this script refuses, and the rollback is
--     on the worker side instead (a release without the type 2 contract opens
--     no new type 2 attempt; the registered row stays inert).
--     Attempts that cite the type 1 contract do not block this script.
-- Worker order: either. A worker that still carries the type 2 contract has
-- its type 2 starts refused after this (logged) and publishes those profiles
-- unattested, as before #1584; type 1 attempts are unaffected.
-- Run this before the 20261216123944 rollback, which requires the type 1 row
-- to be the source's only row.
-- No other registry row, table, function or grant is touched.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.profile_capture_contracts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE arena.profile_acquisition_attempts IN SHARE MODE;

DO $preflight$
DECLARE
  v_row arena.profile_capture_contracts%ROWTYPE;
BEGIN
  SELECT contract.* INTO v_row
  FROM arena.profile_capture_contracts AS contract
  JOIN arena.sources AS source ON source.id = contract.source_id
  WHERE source.slug = 'bitget_futures'
    AND contract.capture_contract = 'bitget_futures_uta-profile-capture@1';
  IF NOT FOUND THEN
    RETURN; -- already rolled back
  END IF;
  IF v_row.contract_sha256 IS DISTINCT FROM
        '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b'
     OR v_row.timeframes IS DISTINCT FROM '{7,30,90}'::smallint[]
     OR v_row.attestable_metrics IS DISTINCT FROM '{total_positions}'::text[] THEN
    RAISE EXCEPTION 'source bitget_futures does not hold exactly the 20261217162346 registration; refusing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM arena.profile_acquisition_attempts AS attempt
    WHERE attempt.source_id = v_row.source_id
      AND attempt.capture_contract = v_row.capture_contract
  ) THEN
    RAISE EXCEPTION 'profile attempts cite %; the registry row is evidence now, refusing',
      v_row.capture_contract;
  END IF;
END
$preflight$;

ALTER TABLE arena.profile_capture_contracts
  DISABLE TRIGGER profile_capture_contracts_reject_row_mutation;

DELETE FROM arena.profile_capture_contracts AS contract
USING arena.sources AS source
WHERE source.id = contract.source_id
  AND source.slug = 'bitget_futures'
  AND contract.capture_contract = 'bitget_futures_uta-profile-capture@1'
  AND contract.contract_sha256 =
      '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b';

ALTER TABLE arena.profile_capture_contracts
  ENABLE TRIGGER profile_capture_contracts_reject_row_mutation;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'bitget_futures'
      AND contract.capture_contract = 'bitget_futures_uta-profile-capture@1'
  ) THEN
    RAISE EXCEPTION 'bitget_futures_uta-profile-capture@1 is still registered';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'arena.profile_capture_contracts'::regclass
      AND trigger_row.tgname = 'profile_capture_contracts_reject_row_mutation'
      AND trigger_row.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'the append-only registry trigger is not enabled again';
  END IF;
END
$postflight$;

COMMIT;
