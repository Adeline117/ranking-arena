-- Migration: 20261212203206_register_bitunix_live_board_exhaustion_contract.sql
-- Description: Register bitunix_futures as a live board in
--   arena.leaderboard_exhaustion_contracts (the reviewed copy of
--   BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION in
--   lib/ingest/adapters/bitunix/index.ts).
--
-- Why (#1060): the board pages 200 rows at a time (~4,850 traders, 25 pages).
--   Traders enter and leave while it is paged and data.total moves with them,
--   so the total mode (one total on every page) refused the capture as
--   pagination_unknown. Worker log, 2026-12-04..12: 38 such refusals against
--   196 publications; the total moved by 1 row in 37 of them and by 3 in one
--   (4827..4830), no row was read twice and no page failed; one more capture
--   read one trader twice under a steady total. The capture now reads to the
--   short or empty final page and is proven complete by bounded drift
--   (20261118114230): the total each page reports, the distinct rows against
--   the last total and the duplicate rows each stay within 0.25% of the last
--   reported total (max_drift_bps 25; 12 rows at 4,860) and never above
--   max_duplicate_rows (20).
--
--   The allowance is the most rows a capture judged complete may be missing.
--   The registry is append-only, so the declaration cannot be changed later:
--   it is sized from the observed movement (at most 3 rows) with headroom,
--   not set to the 1% ceiling.
--
-- Serving: the source already holds an attempt-bound capture contract and is
--   in the expected publication set; this file adds only its exhaustion
--   declaration and changes no capture contract, expected set or serving row
--   (as 20261204174015 did for gate).
--
-- POSTDEPLOY, after 20261118114230 (which makes this declaration valid).
-- Apply this file BEFORE deploying the worker release that captures
-- bitunix_futures in this mode: that release declares the contract on every
-- capture, and a declaration without its registered row cannot be finalized
-- as complete. The worker reads this table only when it finalizes an
-- exhausted proof, so a release without the declaration keeps capturing in
-- the total mode.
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
CREATE TEMPORARY TABLE bitunix_live_board_seed (
  source_slug text PRIMARY KEY,
  declaration jsonb NOT NULL
);

INSERT INTO bitunix_live_board_seed VALUES
  ('bitunix_futures',
   '{"completeness_mode": "exhausted", "list_path": ["data", "records"], "row_key_path": ["uid"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "total"], "max_drift_bps": 25}, "max_duplicate_rows": 20}');

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM bitunix_live_board_seed AS seed
     WHERE NOT arena.leaderboard_exhaustion_declaration_valid(seed.declaration)
  ) THEN
    RAISE EXCEPTION 'bitunix_futures live board registration requires the reported_total_drift proof (20261118114230)';
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bitunix_live_board_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = 'bitunix'
        AND source_row.page_size IS NOT NULL
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitunix_futures live board registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM bitunix_live_board_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
    JOIN arena.leaderboard_exhaustion_contracts AS contract
      ON contract.source_id = source_row.id;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitunix_futures live board registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id, completeness_contract, declaration
)
SELECT source_row.id,
       'arena.ingest.leaderboard-exhaustion-completeness@1',
       seed.declaration
  FROM bitunix_live_board_seed AS seed
  JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
 ORDER BY source_row.id;

DO $postflight$
BEGIN
  IF (
    SELECT pg_catalog.count(*)
      FROM bitunix_live_board_seed AS seed
      JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
      JOIN arena.leaderboard_exhaustion_contracts AS contract
        ON contract.source_id = source_row.id
       AND contract.declaration = seed.declaration
  ) <> 1 THEN
    RAISE EXCEPTION 'bitunix_futures live board registration postflight failed';
  END IF;
END
$postflight$;

COMMIT;
