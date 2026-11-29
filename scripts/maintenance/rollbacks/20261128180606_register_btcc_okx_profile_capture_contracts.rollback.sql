-- Rollback of 20261128180606_register_btcc_okx_profile_capture_contracts.sql.
-- Removes the three registry rows it inserted (btcc_futures, okx_futures,
-- okx_spot), and nothing else.
--
-- arena.profile_capture_contracts is append-only (trigger
-- profile_capture_contracts_reject_row_mutation of 20261116215328), so this
-- disables that trigger for its own DELETE and re-enables it in the same
-- transaction; the postflight proves it is enabled again before COMMIT.
--
-- Runs only while the rows are still useless as evidence:
--   - each of the three rows is exactly the registered one (name, sha256,
--     timeframes, metrics), or already gone (second run, a no-op);
--   - no profile acquisition attempt cites any of them. Once one does, the
--     attempt's foreign key keeps the row (ON DELETE RESTRICT) and the
--     recorded evidence must stay auditable: this script refuses, and the
--     rollback is on the worker side instead (a release without these
--     contracts opens no new attempt; the registered rows stay inert).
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
  c_contracts constant text[][] := ARRAY[
    ARRAY['btcc_futures', 'btcc_futures-profile-capture@1',
          '150fa07a05902a962be1de28085405d0f1f8e21a07586001db29ff4eb32eca19'],
    ARRAY['okx_futures', 'okx_futures-profile-capture@1',
          '5ec0a24250d1831670fb21b667ed6f55edb067fa60e5e4dfe94cb837cee6cde9'],
    ARRAY['okx_spot', 'okx_spot-profile-capture@1',
          'd91877f0834bc803e128b34f475018a90dc2c0b570d2989347c0ef1040e4a99b']
  ];
  v_item integer;
  v_row arena.profile_capture_contracts%ROWTYPE;
  v_rows integer;
BEGIN
  FOR v_item IN 1 .. pg_catalog.array_length(c_contracts, 1) LOOP
    SELECT pg_catalog.count(*) INTO v_rows
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = c_contracts[v_item][1];
    IF v_rows = 0 THEN
      CONTINUE; -- already rolled back
    END IF;
    SELECT contract.* INTO v_row
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = c_contracts[v_item][1];
    IF v_rows <> 1
       OR v_row.capture_contract IS DISTINCT FROM c_contracts[v_item][2]
       OR v_row.contract_sha256 IS DISTINCT FROM c_contracts[v_item][3]
       OR v_row.timeframes IS DISTINCT FROM '{7,30,90}'::smallint[]
       OR v_row.attestable_metrics IS DISTINCT FROM '{pnl,roi}'::text[] THEN
      RAISE EXCEPTION 'source % does not hold exactly the 20261128180606 registration; refusing',
        c_contracts[v_item][1];
    END IF;
    IF EXISTS (
      SELECT 1 FROM arena.profile_acquisition_attempts AS attempt
      WHERE attempt.source_id = v_row.source_id
        AND attempt.capture_contract = v_row.capture_contract
    ) THEN
      RAISE EXCEPTION 'profile attempts cite %; the registry row is evidence now, refusing',
        v_row.capture_contract;
    END IF;
  END LOOP;
END
$preflight$;

ALTER TABLE arena.profile_capture_contracts
  DISABLE TRIGGER profile_capture_contracts_reject_row_mutation;

DELETE FROM arena.profile_capture_contracts AS contract
USING arena.sources AS source
WHERE source.id = contract.source_id
  AND (source.slug, contract.capture_contract, contract.contract_sha256) IN (
    ('btcc_futures', 'btcc_futures-profile-capture@1',
     '150fa07a05902a962be1de28085405d0f1f8e21a07586001db29ff4eb32eca19'),
    ('okx_futures', 'okx_futures-profile-capture@1',
     '5ec0a24250d1831670fb21b667ed6f55edb067fa60e5e4dfe94cb837cee6cde9'),
    ('okx_spot', 'okx_spot-profile-capture@1',
     'd91877f0834bc803e128b34f475018a90dc2c0b570d2989347c0ef1040e4a99b')
  );

ALTER TABLE arena.profile_capture_contracts
  ENABLE TRIGGER profile_capture_contracts_reject_row_mutation;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug IN ('btcc_futures', 'okx_futures', 'okx_spot')
  ) THEN
    RAISE EXCEPTION 'a btcc/okx profile capture contract is still registered';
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
