-- Migration: 20261203110711_bitfinex_numeric_pagination_kind.sql
-- Description: Restart bitfinex Tier-A capture (#881, D1 of #708):
--   arena.sources.pagination_kind for bitfinex NULL -> 'numeric'.
--
-- Why: 20261130120413 (#731) registered the bitfinex metric, ranked-snapshot
--   exhaustion and V3 capture contracts and moved page_size 250 -> 2500, but
--   left pagination_kind as it was. Production holds NULL (read-only
--   2026-12-03), so every bitfinex Tier-A run fails before any request with
--   "[bitfinex] leaderboard capture requires numeric sources.pagination_kind";
--   the last passing snapshot is from 08-16.
--   The capture is one request (limit 2500, a whole snapshot is a short page)
--   that the numeric capture binds to page 1 (`page=1`, ignored upstream), so
--   every manifest page position is `page_index`, which the V3 manifest admits
--   only under a numeric configured kind (lib/ingest/acquisition-manifest.ts);
--   NULL admits only `single_snapshot`. hyperliquid, also one request, was
--   registered the same way (20261118114301). No trust rule changes: the
--   exhaustion proof (short page, ranks exactly 1..N in one snapshot, no
--   repeated trader, identical re-read) is the one 20261130120413 registered.
--
-- What: only the bitfinex row, only the pagination_kind column, only from
--   NULL, and only while the row and its contracts are exactly as production
--   held them on 2026-12-03 (adapter bitfinex, active, shadow, USD, page_size
--   2500, expected_count 211, native {7,30}, rate_budget_ms 2500, Tier-A
--   cadence 12 hours, the reviewed meta keys, and the three contracts from
--   20261130120413). Anything else, including a replay, refuses the whole
--   file.
--
-- Safety: one data value on one row; no catalog change, so the worker
--   startup gate and the 192134 guards are untouched. bitfinex is shadow:
--   arena.freshness_expected_sources_internal admits only serving sources, so
--   no expected set and no serving head changes; the file refuses unless
--   bitfinex is shadow. The worker reads pagination_kind when it loads the
--   source, so the next bitfinex Tier-A job uses it without a deploy (the
--   worker on main already ships the capture).
--   Rollback: scripts/maintenance/rollbacks/
--   20261203110711_bitfinex_numeric_pagination_kind.rollback.sql
--
-- POSTDEPLOY, after 20261130120413.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

LOCK TABLE arena.metric_source_contracts IN SHARE MODE;
LOCK TABLE arena.leaderboard_capture_contracts IN SHARE MODE;
LOCK TABLE arena.leaderboard_exhaustion_contracts IN SHARE MODE;

DO $migration$
DECLARE
  v_source arena.sources%ROWTYPE;
  v_updated integer;
  v_declaration constant jsonb :=
    '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["2"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0, "ranked_snapshot": {"kind": "contiguous_rank", "timestamp_path": ["0"], "rank_path": ["3"], "placeholder_keys": ["-"]}}';
  v_meta constant jsonb :=
    '{"api_only": true, "board_key": "plu_diff", "rank_visibility": "shadow", "period_map": {"7": "1w", "30": "1M"}, "endpoints": {"rankings": "https://api-pub.bitfinex.com/v2/rankings"}}';
BEGIN
  SELECT * INTO v_source
    FROM arena.sources
   WHERE slug = 'bitfinex'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bitfinex source row is missing';
  END IF;

  IF v_source.pagination_kind IS NOT NULL THEN
    RAISE EXCEPTION 'bitfinex pagination_kind is %, expected NULL; refusing',
      v_source.pagination_kind;
  END IF;
  IF v_source.serving_mode IS DISTINCT FROM 'shadow' THEN
    RAISE EXCEPTION 'bitfinex serving_mode is %, expected shadow; refusing',
      v_source.serving_mode;
  END IF;
  IF v_source.adapter_slug IS DISTINCT FROM 'bitfinex'
     OR v_source.status IS DISTINCT FROM 'active'
     OR v_source.currency IS DISTINCT FROM 'USD'
     OR v_source.page_size IS DISTINCT FROM 2500
     OR v_source.expected_count IS DISTINCT FROM 211
     OR v_source.timeframes_native IS DISTINCT FROM ARRAY[7, 30]
     OR v_source.rate_budget_ms IS DISTINCT FROM 2500
     OR v_source.cadence_tier_a IS DISTINCT FROM interval '12 hours'
     OR NOT (v_source.meta @> v_meta)
     OR (v_source.meta ? 'symbol' AND v_source.meta->>'symbol' IS DISTINCT FROM 'tGLOBAL')
  THEN
    RAISE EXCEPTION 'bitfinex source drift since the 2026-12-03 read; refusing';
  END IF;

  -- The contracts 20261130120413 registered: without them the capture would
  -- run but no outcome could be trusted, so the file waits for them.
  IF NOT EXISTS (
    SELECT 1
      FROM arena.leaderboard_capture_contracts AS capture
     WHERE capture.source_id = v_source.id
       AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
       AND capture.adapter_slug = 'bitfinex'
       AND capture.attempt_binding_contract =
           'arena.ingest.leaderboard-acquisition-attempt-binding@1'
       AND capture.requires_runner_git_sha
  ) THEN
    RAISE EXCEPTION 'bitfinex V3 capture contract is not registered (20261130120413); refusing';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM arena.leaderboard_exhaustion_contracts AS contract
     WHERE contract.source_id = v_source.id
       AND contract.declaration = v_declaration
  ) THEN
    RAISE EXCEPTION 'bitfinex ranked-snapshot exhaustion contract is not registered (20261130120413); refusing';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(ARRAY[7, 30]) AS window_days
     WHERE NOT EXISTS (
       SELECT 1
         FROM arena.metric_source_contracts AS contract
        WHERE contract.source_id = v_source.id
          AND contract.active
          AND contract.metric = 'pnl'
          AND contract.field_path = '[][6]'
          AND contract.source_payload_scope = 'population_snapshot'
          AND window_days::smallint = ANY (contract.timeframes)
          AND 'USD' = ANY (contract.currencies)
     )
  ) THEN
    RAISE EXCEPTION 'bitfinex pnl metric contract is not registered for 7D and 30D (20261130120413); refusing';
  END IF;

  UPDATE arena.sources
     SET pagination_kind = 'numeric'
   WHERE id = v_source.id
     AND pagination_kind IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'bitfinex pagination_kind update touched % rows, expected 1', v_updated;
  END IF;
END
$migration$;

COMMIT;
