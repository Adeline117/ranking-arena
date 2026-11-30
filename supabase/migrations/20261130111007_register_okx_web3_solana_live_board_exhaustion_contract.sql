-- Migration: 20261130111007_register_okx_web3_solana_live_board_exhaustion_contract.sql
-- Description: Register okx_web3_solana as a live board in
--   arena.leaderboard_exhaustion_contracts (the reviewed copy of
--   OKX_WEB3_LEADERBOARD_EXHAUSTION in lib/ingest/adapters/okx-web3/index.ts).
--
-- Why (#713): the OKX Wallet smart-money board is live (near realtime) and
--   pages at most 20 wallets per request, so 7/30/90 days take 168/294/449
--   pages and 9-23 minutes. Wallets enter, leave and re-rank while it is
--   paged and data.totalCount moves with them, so the total mode (one total
--   on every page, reached with no duplicate row) refused every capture: 332
--   attempts in the seven days to 2026-11-30, none complete, 257 of them
--   pagination_unknown although each read to a real short final page. Twelve
--   production manifests of 2026-11-30 (four per window) moved by 1-19 rows
--   (one 30-day outlier moved by 185 and must stay refused) and read 0-14
--   wallets twice with as many missing. Its capture now reads to the short or
--   empty final page and is proven complete by bounded drift
--   (20261118114230): the total each page reports, the distinct wallets
--   against the last total and the duplicate rows each stay within 1% of the
--   last reported total (max_drift_bps 100, the ceiling; 33 rows at 3,351)
--   and never above max_duplicate_rows (40).
--
--   The allowance is the most rows a capture judged complete may be missing.
--   The registry is append-only, so the declaration cannot be changed later:
--   it is a share of the board, with a tight absolute cap.
--
-- Serving: okx_web3_solana is serving_mode 'shadow'. A shadow source is not in
--   any expected publication set and has no serving head, so this file has no
--   serving-continuity step; it changes no serving row. It only lets the
--   source's own shadow captures be recorded as complete.
--
-- POSTDEPLOY, after 20261118114230 (which makes this declaration valid). The
-- worker release that captures okx_web3_solana in this mode must be deployed
-- before or with this file: until both are in place its capture is refused as
-- it was before.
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
CREATE TEMPORARY TABLE okx_web3_solana_live_board_seed (
  source_slug text PRIMARY KEY,
  declaration jsonb NOT NULL
);

INSERT INTO okx_web3_solana_live_board_seed VALUES
  ('okx_web3_solana',
   '{"completeness_mode": "exhausted", "list_path": ["data", "rankingInfos"], "row_key_path": ["walletAddress"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "totalCount"], "max_drift_bps": 100}, "max_duplicate_rows": 40}');

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM okx_web3_solana_live_board_seed AS seed
     WHERE NOT arena.leaderboard_exhaustion_declaration_valid(seed.declaration)
  ) THEN
    RAISE EXCEPTION 'okx_web3_solana live board registration requires the reported_total_drift proof (20261118114230)';
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM okx_web3_solana_live_board_seed AS seed
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.sources AS source_row
      WHERE source_row.slug = seed.source_slug
        AND source_row.adapter_slug = 'okx_web3'
        AND source_row.page_size IS NOT NULL
   );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'okx_web3_solana live board registration source drift: %', v_bad;
  END IF;

  SELECT pg_catalog.string_agg(seed.source_slug, ', ' ORDER BY seed.source_slug)
    INTO v_bad
    FROM okx_web3_solana_live_board_seed AS seed
    JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
    JOIN arena.leaderboard_exhaustion_contracts AS contract
      ON contract.source_id = source_row.id;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'okx_web3_solana live board registration already exists for: %', v_bad;
  END IF;
END
$preflight$;

INSERT INTO arena.leaderboard_exhaustion_contracts (
  source_id, completeness_contract, declaration
)
SELECT source_row.id,
       'arena.ingest.leaderboard-exhaustion-completeness@1',
       seed.declaration
  FROM okx_web3_solana_live_board_seed AS seed
  JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
 ORDER BY source_row.id;

DO $postflight$
BEGIN
  IF (
    SELECT pg_catalog.count(*)
      FROM okx_web3_solana_live_board_seed AS seed
      JOIN arena.sources AS source_row ON source_row.slug = seed.source_slug
      JOIN arena.leaderboard_exhaustion_contracts AS contract
        ON contract.source_id = source_row.id
       AND contract.declaration = seed.declaration
  ) <> 1 THEN
    RAISE EXCEPTION 'okx_web3_solana live board registration postflight failed';
  END IF;
END
$postflight$;

COMMIT;
