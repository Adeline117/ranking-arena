-- Migration: 20261204174015_register_gate_live_board_exhaustion_contracts.sql
-- Description: Register gate_futures and gate_cfd as live boards in
--   arena.leaderboard_exhaustion_contracts (the reviewed copies of
--   GATE_FUTURES_LEADERBOARD_EXHAUSTION and GATE_CFD_LEADERBOARD_EXHAUSTION in
--   lib/ingest/adapters/gate/index.ts).
--
-- Why (#944): both boards page 12 rows at a time (430-700 traders, 36-58
--   pages). Traders enter and leave while the board is paged and
--   data.totalcount moves with them, so the total mode (one total on every
--   page) refused the capture as pagination_unknown: in the 48 hours to
--   2026-12-05, gate_futures 13 of 47 captures and gate_cfd 7 of 34. Eight
--   production manifests read in full: no page failed, the reported total
--   moved by 1, 1, 2, 3, 3, 4, 6 and 16 rows, 0-3 rows were read twice, and
--   the rows kept equalled the last reported total. The capture now reads to
--   the short or empty final page and is proven complete by bounded drift
--   (20261118114230): the total each page reports, the distinct rows against
--   the last total and the duplicate rows each stay within 1% of the last
--   reported total (max_drift_bps 100, the ceiling; 5 rows at 511) and never
--   above max_duplicate_rows (30: 1% of a 3,000-trader board). The 6/511 and
--   16/546 samples stay refused and are read again.
--
--   The allowance is the most rows a capture judged complete may be missing.
--   The registry is append-only, so the declarations cannot be changed later:
--   they are a share of the board, with a tight absolute cap. The two differ
--   only in the row array path (futures data.list, CFD data.lists).
--
-- Serving: both sources already hold an attempt-bound capture contract and
--   are in the expected publication set; this file adds only their exhaustion
--   declarations and changes no capture contract, expected set or serving row
--   (as 20261118134500 did for binance_futures).
--
-- POSTDEPLOY, after 20261118114230 (which makes these declarations valid).
-- Apply this file BEFORE deploying the worker release that captures gate in
-- this mode: that release declares the contract on every gate capture, and a
-- declaration without its registered row cannot be finalized as complete. The
-- worker reads this table only when it finalizes an exhausted proof, so a
-- release without the gate declaration keeps capturing in the total mode.
--
-- A missing or re-adaptered source, an existing registration (including a
-- replay) or a database without 20261118114230 refuses the whole migration.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.sources IN SHARE MODE;
LOCK TABLE arena.leaderboard_exhaustion_contracts IN SHARE ROW EXCLUSIVE MODE;

-- Session-local seed (pg_temp); it disappears with the applying session.
CREATE TEMPORARY TABLE gate_live_board_seed (
  source_slug text PRIMARY KEY,
  declaration jsonb NOT NULL
);

INSERT INTO gate_live_board_seed VALUES
  ('gate_futures',
   '{"completeness_mode": "exhausted", "list_path": ["data", "list"], "row_key_path": ["leader_id"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "totalcount"], "max_drift_bps": 100}, "max_duplicate_rows": 30}'),
  ('gate_cfd',
   '{"completeness_mode": "exhausted", "list_path": ["data", "lists"], "row_key_path": ["leader_id"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "totalcount"], "max_drift_bps": 100}, "max_duplicate_rows": 30}');

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM gate_live_board_seed AS seed
     WHERE NOT arena.leaderboard_exhaustion_declaration_valid(seed.declaration)
  ) THEN
    RAISE EXCEPTION 'gate live board registration requires the reported_total_drift proof (20261118114230)';
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM gate_live_board_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = 'gate'
        AND source_row.page_size IS NOT NULL
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'gate live board registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM gate_live_board_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
    JOIN arena.leaderboard_exhaustion_contracts AS contract
      ON contract.source_id = source_row.id;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'gate live board registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id, completeness_contract, declaration
)
SELECT source_row.id,
       'arena.ingest.leaderboard-exhaustion-completeness@1',
       seed.declaration
  FROM gate_live_board_seed AS seed
  JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
 ORDER BY source_row.id;

DO $postflight$
BEGIN
  IF (
    SELECT pg_catalog.count(*)
      FROM gate_live_board_seed AS seed
      JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
      JOIN arena.leaderboard_exhaustion_contracts AS contract
        ON contract.source_id = source_row.id
       AND contract.declaration = seed.declaration
  ) <> 2 THEN
    RAISE EXCEPTION 'gate live board registration postflight failed';
  END IF;
END
$postflight$;

COMMIT;
