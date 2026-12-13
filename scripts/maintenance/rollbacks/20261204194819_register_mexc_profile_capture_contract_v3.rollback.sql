-- Rollback of 20261204194819_register_mexc_profile_capture_contract_v3.sql.
-- Removes the one registry row it inserted (mexc_futures-profile-capture@3),
-- and nothing else. The @1 row of 20261201102006 and the @2 row of
-- 20261204140109 are never touched.
--
-- arena.profile_capture_contracts is append-only (trigger
-- profile_capture_contracts_reject_row_mutation of 20261116215328), so this
-- disables that trigger for its own DELETE and re-enables it in the same
-- transaction; the postflight proves it is enabled again before COMMIT.
--
-- Runs only while the row is still useless as evidence:
--   - the @3 row is exactly the registered one (name, sha256, timeframes,
--     metrics), or already gone (second run, a no-op);
--   - no profile acquisition attempt cites @3. Once one does, the attempt's
--     foreign key keeps the row (ON DELETE RESTRICT) and the recorded
--     evidence must stay auditable: this script refuses, and the rollback is
--     on the worker side instead (the @2 worker release opens its attempts
--     under the @2 row, which is still registered; the @3 row stays inert).
--     Attempts that cite @1 or @2 do not block this script.
-- Worker order: roll the worker back to the @2 release BEFORE running this.
-- A @3 worker without the @3 row has every attempt start refused and takes
-- the mexc_futures derived boards off the public leaderboard.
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
  WHERE source.slug = 'mexc_futures'
    AND contract.capture_contract = 'mexc_futures-profile-capture@3';
  IF NOT FOUND THEN
    RETURN; -- already rolled back
  END IF;
  IF v_row.contract_sha256 IS DISTINCT FROM
        '95abd83e4da1a825493ce9f8e9dcbe636ffc3bb1c58689134f20627239706688'
     OR v_row.timeframes IS DISTINCT FROM '{30,90}'::smallint[]
     OR v_row.attestable_metrics IS DISTINCT FROM '{mdd,pnl,roi,sharpe,total_positions,win_rate}'::text[] THEN
    RAISE EXCEPTION 'source mexc_futures does not hold exactly the 20261204194819 registration; refusing';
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
  AND source.slug = 'mexc_futures'
  AND contract.capture_contract = 'mexc_futures-profile-capture@3'
  AND contract.contract_sha256 =
      '95abd83e4da1a825493ce9f8e9dcbe636ffc3bb1c58689134f20627239706688';

ALTER TABLE arena.profile_capture_contracts
  ENABLE TRIGGER profile_capture_contracts_reject_row_mutation;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'mexc_futures'
      AND contract.capture_contract = 'mexc_futures-profile-capture@3'
  ) THEN
    RAISE EXCEPTION 'mexc_futures-profile-capture@3 is still registered';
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
