#!/usr/bin/env bash

# PostgreSQL 17 proof for the USDx rank board (#728):
#   20261130114329_usdx_rank_board_columns (step 1, split off),
#   20261130114330_usdx_rank_board_split_on (step 2) and both rollback files.
#
# It reuses the fixture of public-ranking-season-publication.pg17.sh (generated
# from it, see the comment at the end of the setup) and publishes seasons with
# the REAL orchestrator (lib/rankings/publication/publish-season.ts) through
# that test's driver, so claim / write / cleanup / rerank / seal / the serving
# trigger / serving_seasons are the real migrated functions. The public view
# is brought to the production shape first (20261124114140, 20261127104836,
# 20261129122802: 38 columns).
#
#   continuity - applying step 1, step 2, and either rollback changes neither
#                arena.public_ranked_leaderboard_serving_seasons() nor a
#                single served row (rank, source, trader, score); no step
#                writes leaderboard_ranks or advances a fence.
#   split off  - after step 1 the publisher (which does not know the column)
#                publishes; every rank_board is NULL and rank equals the
#                season-global row_number() of the previous functions.
#   split on   - after step 2 the same publisher publishes; in one
#                transaction the rerank stamps usd / usdx from
#                arena.sources.currency, each board is numbered 1..n, seal
#                accepts it and the view serves it. Before that publication
#                the previous (global) head keeps serving.
#   refusal    - an ambiguous registry board refuses the publication (23514)
#                and the previous head keeps serving the same rows; a stamped
#                board that drifted from the registry is refused by seal.
#   rollback   - step 2 rollback: next publication clears rank_board and
#                restores the global order; step 1 rollback refuses while a
#                board is stamped, then restores the reviewed function bodies
#                and the 38-column view (same ACL), and both re-apply.
#   replay     - each migration and rollback is a no-op on a second run; a
#                drifted function body is refused.
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
DRIVER="$ROOT_DIR/supabase/migrations/__tests__/public-ranking-season-publication.driver.mts"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
CHAIN=(
  20260718130000_count_trader_account_followers.sql
  20260718134000_freshness_expected_sources.sql
  20260721175746_arena_score_inputs_publish_bundle.sql
  20260725012000_strengthen_arena_score_publish_evidence.sql
  20260724235000_leaderboard_publication_mutation_fence.sql
  20260725013000_cleanup_leaderboard_rank_publication.sql
  20260725014000_strengthen_leaderboard_publication_proof_authority.sql
  20260725015000_leaderboard_rank_generation_claim.sql
  20260725015500_bound_leaderboard_rank_generation_batches.sql
  20260816151614_public_ranked_leaderboard.sql
  20260816184500_public_ranked_leaderboard_source_freshness_gate.sql
  20261113010326_release_leaderboard_rank_generation_lease_after_seal.sql
  20261113011058_leaderboard_publication_source_isolation.sql
  20261113110430_rank_publication_source_evidence_binding.sql
  20261114193017_rank_publication_requires_attempt_bound_evidence.sql
  20261116210657_rank_publication_evidence_score_input_digest.sql
  # Row policy requires ROI and PnL only: a row without a win rate or drawdown
  # is sealed and served (by-flux below).
  20261122201611_row_eligibility_roi_pnl_only.sql
  # The public view exposes the idle-window and refused-drawdown marks.
  20261123021904_public_ranked_leaderboard_window_flags.sql
  # The publisher reads the score bundle in columnar form.
  20261127103322_score_bundle_columnar_rows.sql
)

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ "$("$PG_BIN/psql" --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This integration proof requires PostgreSQL 17" >&2
  exit 1
fi
for migration in "${CHAIN[@]}"; do
  if [[ ! -f "$MIGRATIONS/$migration" ]]; then
    echo "Required migration not found: $migration" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/usdx-rank-board-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((52000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -80 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_db() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
}

publish() {
  # The orchestrator logs to stdout; the driver's verdict is its RESULT line.
  # The scoring worker's switch, set the way production sets it at launch.
  (cd "$ROOT_DIR" && PUBLIC_RANKING_ROW_ELIGIBILITY=roi_pnl PGHOST="$SOCKET_DIR" PGPORT="$PORT" \
    npx --no-install tsx "$DRIVER" "$1") \
    | sed -n 's/^RESULT //p' | tail -1
}

json_field() {
  node -e 'const v=JSON.parse(process.argv[1]); const p=process.argv[2].split("."); let x=v; for (const k of p) x=x?.[k]; console.log(typeof x === "object" ? JSON.stringify(x) : String(x))' "$1" "$2"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

# ---------------------------------------------------------------------------
# Fixture: the relations and helpers the real migration chain requires.
# ---------------------------------------------------------------------------
psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA arena;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA public, arena TO anon, authenticated, service_role;

CREATE TABLE arena.exchanges (id bigint PRIMARY KEY, name text NOT NULL, slug text NOT NULL DEFAULT 'fixture');
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id bigint NOT NULL REFERENCES arena.exchanges(id),
  status text NOT NULL,
  serving_mode text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  timeframes_native integer[] NOT NULL DEFAULT '{}',
  timeframes_derived integer[] NOT NULL DEFAULT '{}',
  -- The registry column the rank board is derived from.
  currency text NOT NULL DEFAULT 'USDT',
  -- Read by arena_visible_sources (20261121201553).
  product_type text NOT NULL DEFAULT 'futures'
);
CREATE TABLE arena.score_inputs (marker text);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count integer NOT NULL,
  count_check_passed boolean NOT NULL,
  raw_object_id bigint,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE arena.leaderboard_entries (
  snapshot_id bigint NOT NULL,
  scraped_at timestamptz NOT NULL,
  trader_id bigint NOT NULL,
  rank integer NOT NULL
);
-- Synthetic per-trader metrics standing in for arena.trader_stats.
CREATE TABLE arena.fixture_trader_metrics (
  trader_id bigint PRIMARY KEY,
  trader_key text NOT NULL,
  handle text,
  roi_pct numeric,
  pnl_usd numeric,
  win_rate numeric,
  max_drawdown numeric,
  trades_count integer,
  sharpe_ratio numeric,
  sortino_ratio numeric
);

-- Stand-in for the legacy score-row RPC. It honours the same contract the
-- bundle migrations verify: SQL, definer, pinned search_path, read-only body,
-- and rows only for the latest PASSED, non-stale board of each serving source.
CREATE FUNCTION public.arena_score_inputs_json(
  p_window text,
  p_per_platform_limit int DEFAULT 1000,
  p_max_age_hours int DEFAULT 48
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH requested AS (
    SELECT (pg_catalog.rtrim(p_window, 'D'))::int AS timeframe
  ),
  boards AS (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id, snapshot.source_id, snapshot.scraped_at,
      COALESCE(NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
               source_row.slug) AS platform
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.sources AS source_row ON source_row.id = snapshot.source_id
    JOIN requested ON requested.timeframe = snapshot.timeframe
    WHERE snapshot.count_check_passed
      AND source_row.status = 'active'
      AND source_row.serving_mode = 'serving'
    ORDER BY snapshot.source_id, snapshot.scraped_at DESC, snapshot.id DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'platform', board.platform,
    'market_type', 'futures',
    'trader_key', metric.trader_key,
    'board_rank', entry.rank,
    'roi_pct', metric.roi_pct,
    'pnl_usd', metric.pnl_usd,
    'win_rate', metric.win_rate,
    'max_drawdown', metric.max_drawdown,
    'copiers', NULL,
    'trades_count', metric.trades_count,
    'sharpe_ratio', metric.sharpe_ratio,
    'sortino_ratio', metric.sortino_ratio,
    'calmar_ratio', NULL,
    'volatility_pct', NULL,
    'trader_kind', NULL,
    'handle', metric.handle,
    'avatar_url', NULL,
    'currency', 'USD',
    'as_of', board.scraped_at,
    'board_as_of', board.scraped_at
  ) ORDER BY board.platform, entry.rank), '[]'::jsonb)
  FROM boards AS board
  JOIN arena.leaderboard_entries AS entry
    ON entry.snapshot_id = board.id AND entry.scraped_at = board.scraped_at
  JOIN arena.fixture_trader_metrics AS metric ON metric.trader_id = entry.trader_id
  WHERE entry.rank <= p_per_platform_limit
    AND board.scraped_at > pg_catalog.statement_timestamp()
          - pg_catalog.make_interval(hours => p_max_age_hours)
    AND board.scraped_at <= pg_catalog.statement_timestamp() + interval '5 minutes'
$$;
REVOKE ALL ON FUNCTION public.arena_score_inputs_json(text, int, int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.arena_score_inputs_json(text, int, int) TO service_role;

CREATE TABLE public.trader_follows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  trader_id text NOT NULL,
  source text
);

-- leaderboard_ranks in the reviewed codec layout (20261111140053).
CREATE SEQUENCE public.leaderboard_ranks_id_seq;
CREATE TABLE public.leaderboard_ranks (
  id bigint NOT NULL DEFAULT pg_catalog.nextval('public.leaderboard_ranks_id_seq'::pg_catalog.regclass),
  season_id text NOT NULL,
  source text NOT NULL,
  source_type text,
  source_trader_id text NOT NULL,
  rank integer,
  arena_score numeric(10,2),
  roi numeric(12,4),
  pnl numeric(18,2),
  win_rate numeric(5,2),
  max_drawdown numeric(5,2),
  followers integer,
  trades_count integer,
  handle text,
  avatar_url text,
  computed_at timestamp with time zone,
  profitability_score numeric(6,2),
  risk_control_score numeric(6,2),
  execution_score numeric(6,2),
  score_completeness text,
  trading_style text,
  avg_holding_hours numeric(10,2),
  style_confidence numeric(6,4),
  sharpe_ratio numeric(10,4),
  sortino_ratio numeric(10,4),
  profit_factor numeric(10,4),
  calmar_ratio numeric(10,4),
  trader_type text,
  is_outlier boolean,
  metrics_estimated boolean,
  rank_change integer,
  is_new boolean,
  copiers integer,
  arena_score_v4 numeric,
  arena_score_v3 numeric,
  score_factors jsonb,
  rank_publication_id uuid
) PARTITION BY LIST (season_id);
CREATE TABLE public.lr_7d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('7D');
CREATE TABLE public.lr_30d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('30D');
CREATE TABLE public.lr_90d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('90D');
CREATE TABLE public.lr_default PARTITION OF public.leaderboard_ranks DEFAULT;
ALTER TABLE public.leaderboard_ranks
  ADD CONSTRAINT leaderboard_ranks_partitioned_pkey PRIMARY KEY (id, season_id),
  ADD CONSTRAINT leaderboard_ranks_partitioned_season_id_source_source_trade_key
    UNIQUE (season_id, source, source_trader_id),
  ADD CONSTRAINT chk_lr_part_arena_score
    CHECK ((arena_score IS NULL) OR ((arena_score >= 0) AND (arena_score <= 100))),
  ADD CONSTRAINT chk_lr_part_mdd
    CHECK ((max_drawdown IS NULL) OR ((max_drawdown >= 0) AND (max_drawdown <= 100))),
  ADD CONSTRAINT chk_lr_part_roi
    CHECK ((roi IS NULL) OR ((roi >= -10000) AND (roi <= 10000)));
ALTER TABLE public.leaderboard_ranks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read leaderboard_ranks" ON public.leaderboard_ranks
  FOR SELECT USING (true);
REVOKE ALL ON TABLE public.leaderboard_ranks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.leaderboard_ranks TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leaderboard_ranks TO service_role;

CREATE TABLE public.leaderboard_source_freshness (
  season_id text NOT NULL,
  source text NOT NULL,
  source_as_of timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (season_id, source)
);
GRANT SELECT, INSERT, UPDATE ON public.leaderboard_source_freshness TO service_role;

-- Synthetic registry: three active serving 90D sources, one shadow source.
INSERT INTO arena.exchanges (id, name) VALUES
  (1, 'Binance'), (2, 'Bybit'), (3, 'Hyperliquid'), (4, 'OKX');
INSERT INTO arena.sources (id, slug, exchange_id, status, serving_mode, timeframes_native)
VALUES
  (1, 'binance_futures', 1, 'active', 'serving', '{90}'),
  (2, 'bybit', 2, 'active', 'serving', '{90}'),
  (3, 'hyperliquid', 3, 'active', 'serving', '{90}'),
  (4, 'okx_futures', 4, 'active', 'shadow', '{90}');

INSERT INTO arena.fixture_trader_metrics (
  trader_id, trader_key, handle, roi_pct, pnl_usd, win_rate, max_drawdown,
  trades_count, sharpe_ratio, sortino_ratio
) VALUES
  (11, 'bn-ace',   'Ace',    180.5, 52000,   71.2, 12.5, 140, 2.4, 3.1),
  (12, 'bn-bolt',  'Bolt',    95.0, 18000,   63.0, 18.0, 90,  1.8, 2.2),
  (13, 'bn-cove',  'Cove',    40.2,  6100,   55.5, 22.0, 60,  1.1, 1.5),
  (21, 'by-dune',  'Dune',   130.0, 41000,   68.0, 15.0, 120, 2.0, 2.6),
  (22, 'by-echo',  'Echo',    20.0,  2500,   51.0, 30.0, 45,  0.7, 0.9),
  -- Missing win rate: published as a partial row with the column empty
  -- (20261122201611: the row policy requires ROI and PnL only).
  (23, 'by-flux',  'Flux',    75.0, 15000,   NULL, 20.0, 80,  1.5, 1.9),
  (31, 'hl-gale',  'Gale',   210.0, 99000,   74.0, 10.0, 200, 2.9, 3.6),
  (32, 'hl-haze',  'Haze',    60.0,  9000,   58.0, 25.0, 70,  1.3, 1.6),
  -- Second-cycle trader that replaces bn-cove on the binance board.
  (14, 'bn-dawn',  'Dawn',    66.0, 11000,   60.0, 19.0, 75,  1.4, 1.8);

-- binance and hyperliquid are fresh; bybit's only PASSED board is 50h old.
INSERT INTO arena.leaderboard_snapshots VALUES
  (101, 1, 90, pg_catalog.statement_timestamp() - interval '1 hour', 3, true),
  (201, 2, 90, pg_catalog.statement_timestamp() - interval '3 hours', 3, true),
  (301, 3, 90, pg_catalog.statement_timestamp() - interval '2 hours', 2, true);
INSERT INTO arena.leaderboard_entries (snapshot_id, scraped_at, trader_id, rank)
SELECT snapshot.id, snapshot.scraped_at, input.trader_id, input.rank
FROM (VALUES
  (101, 11, 1), (101, 12, 2), (101, 13, 3),
  (201, 21, 1), (201, 22, 2), (201, 23, 3),
  (301, 31, 1), (301, 32, 2)
) AS input(snapshot_id, trader_id, rank)
JOIN arena.leaderboard_snapshots AS snapshot ON snapshot.id = input.snapshot_id;

-- Minimal acquisition ledger (20260722030000): the columns the attempt-bound
-- evidence predicate reads. fixture_bind() records one terminal outcome whose
-- source payload RAW is the snapshot's RAW, as Tier-A attempt-bound capture does.
CREATE TABLE arena.leaderboard_acquisition_attempts (
  attempt_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id smallint NOT NULL,
  timeframe smallint NOT NULL,
  capture_contract text NOT NULL
);
CREATE TABLE arena.leaderboard_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY REFERENCES arena.leaderboard_acquisition_attempts(attempt_seq),
  terminal_state text NOT NULL,
  source_run_id text,
  source_payload_raw_object_id bigint,
  manifest_raw_object_id bigint
);
CREATE FUNCTION public.fixture_bind(
  p_snapshot_id bigint,
  p_contract text DEFAULT 'arena.ingest.leaderboard-acquisition-manifest@3',
  p_terminal_state text DEFAULT 'complete',
  p_run_char text DEFAULT 'b'
) RETURNS void LANGUAGE sql AS $$
  UPDATE arena.leaderboard_snapshots
     SET raw_object_id = COALESCE(raw_object_id, 9000000 + p_snapshot_id)
   WHERE id = p_snapshot_id;
  WITH attempt AS (
    INSERT INTO arena.leaderboard_acquisition_attempts (source_id, timeframe, capture_contract)
    SELECT source_id, timeframe, p_contract FROM arena.leaderboard_snapshots WHERE id = p_snapshot_id
    RETURNING attempt_seq
  )
  INSERT INTO arena.leaderboard_acquisition_outcomes
  SELECT attempt.attempt_seq, p_terminal_state, pg_catalog.repeat(p_run_char, 64),
         snapshot.raw_object_id, snapshot.raw_object_id + 1
  FROM attempt, arena.leaderboard_snapshots AS snapshot WHERE snapshot.id = p_snapshot_id;
$$;
-- binance and bybit capture through V3, hyperliquid through V4.
DO $bind$
BEGIN
  PERFORM public.fixture_bind(101);
  PERFORM public.fixture_bind(201);
  PERFORM public.fixture_bind(301, 'arena.ingest.leaderboard-acquisition-manifest@4');
END
$bind$;
SQL

for migration in "${CHAIN[@]}"; do
  PGOPTIONS='-c client_min_messages=warning' psql_db -q -f "$MIGRATIONS/$migration" >/dev/null
done
# --- end of the fixture generated from public-ranking-season-publication.pg17.sh
# (arena.sources gains `currency`; every board is fresh).

STEP1="$MIGRATIONS/20261130114329_usdx_rank_board_columns.sql"
STEP2="$MIGRATIONS/20261130114330_usdx_rank_board_split_on.sql"
ROLLBACK1="$ROOT_DIR/scripts/maintenance/rollbacks/20261130114329_usdx_rank_board_columns.rollback.sql"
ROLLBACK2="$ROOT_DIR/scripts/maintenance/rollbacks/20261130114330_usdx_rank_board_split_on.rollback.sql"

ok() { echo "ok: $1"; }
check() {
  assert_equal "$1" "$2" "$3"
  ok "$1"
}
apply() {
  PGOPTIONS='-c client_min_messages=warning' psql_db -q -f "$1" >/dev/null
}
expect_failure() {
  local label="$1" pattern="$2" file="$3" output
  if output="$(PGOPTIONS='-c client_min_messages=warning' psql_db -q -f "$file" 2>&1)"; then
    echo "$label: expected failure, succeeded" >&2
    exit 1
  fi
  if ! grep -q -- "$pattern" <<<"$output"; then
    echo "$label: expected '$pattern', got: $output" >&2
    exit 1
  fi
  ok "$label"
}
statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

# --- the production view shape: 20261124114140 -> 20261127104836 -> 20261129122802
statement_of "$MIGRATIONS/20261113012028_public_snapshot_readers_sealed_freshness.sql" \
  'CREATE OR REPLACE FUNCTION arena.public_sealed_rank_sources()' \
  'GRANT EXECUTE ON FUNCTION arena.public_sealed_rank_sources() TO service_role;' \
  >"$TMP_ROOT/sealed-readers.sql"
apply "$TMP_ROOT/sealed-readers.sql"
# The relation 20261124114140 reads (20261118113759); without its functions the
# publisher's capture-contract gate stays off, as in the source fixture.
psql_db -q -c "CREATE TABLE arena.leaderboard_publication_unsupported_sources (
  season_id text NOT NULL, score_cohort_id uuid NOT NULL, filter_sources text[] NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (season_id, score_cohort_id))" >/dev/null
apply "$MIGRATIONS/20261121201553_visible_sources_from_served_ranks.sql"
apply "$MIGRATIONS/20261124114140_stale_source_hides_only_its_own_rows.sql"
apply "$MIGRATIONS/20261127104836_public_ranked_leaderboard_inline_row_policy.sql"
apply "$MIGRATIONS/20261129122802_leaderboard_ranks_win_rate_basis.sql"
# The publisher also writes the column 20261130224628 adds (#802). Only the
# table column is added: this proof's view and rollbacks stay the #728 ones.
psql_db -q -c 'ALTER TABLE public.leaderboard_ranks ADD COLUMN pnl_currency text' >/dev/null
# The publisher's upsert also names roi_basis (20261204221302, #1033).
psql_db -q -c 'ALTER TABLE public.leaderboard_ranks ADD COLUMN roi_basis text' >/dev/null
check "the public view has the production 38 columns" "38" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM pg_catalog.pg_attribute
   WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0 AND NOT attisdropped")"

# hyperliquid stands in for a USDx source (bybit_mt5 / gate_cfd in production).
psql_db -q -c "UPDATE arena.sources SET currency = 'USDx' WHERE slug = 'hyperliquid'" >/dev/null

# Served rows of 90D as anon: rank:source:trader:score, in served order.
served() {
  psql_db -Atqc "SET ROLE anon; SELECT COALESCE(pg_catalog.string_agg(
    rank || ':' || source || ':' || source_trader_id || ':' || arena_score, ','
    ORDER BY source, source_trader_id), 'none')
    FROM public.public_ranked_leaderboard WHERE season_id = '90D'"
}
served_boards() {
  psql_db -Atqc "SET ROLE anon; SELECT COALESCE(pg_catalog.string_agg(
    COALESCE(rank_board, 'null') || '#' || rank || ':' || source_trader_id, ','
    ORDER BY rank_board NULLS FIRST, rank), 'none')
    FROM public.public_ranked_leaderboard WHERE season_id = '90D'"
}
serving() {
  psql_db -Atqc "SELECT COALESCE(pg_catalog.string_agg(serving.season_id || '@' || head.score_cohort_id, ','
    ORDER BY serving.season_id), 'none')
    FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp()) AS serving
    JOIN arena.public_ranked_leaderboard_serving_heads AS head USING (season_id)"
}
fences() {
  psql_db -Atqc "SELECT (SELECT pg_catalog.string_agg(season_id || ':' || mutation_seq, ',' ORDER BY season_id)
                           FROM arena.leaderboard_rank_season_mutation_fences) || '|' ||
                        (SELECT pg_catalog.string_agg(season_id || ':' || source || ':' || mutation_seq, ','
                           ORDER BY season_id, source) FROM arena.leaderboard_rank_mutation_fences)"
}
# The previous contract: rank = season-global row_number over the rows the
# view serves (every served row is an eligible authority row here).
global_order_matches() {
  psql_db -Atqc "SELECT pg_catalog.bool_and(rank = expected)::text FROM (
    SELECT rank, pg_catalog.row_number() OVER (ORDER BY arena_score DESC NULLS LAST, id) AS expected
      FROM public.public_ranked_leaderboard WHERE season_id = '90D') AS ordered"
}
board_order_matches() {
  psql_db -Atqc "SELECT pg_catalog.bool_and(rank = expected)::text FROM (
    SELECT rank, pg_catalog.row_number() OVER (
             PARTITION BY rank_board ORDER BY arena_score DESC NULLS LAST, id) AS expected
      FROM public.public_ranked_leaderboard WHERE season_id = '90D') AS ordered"
}
publish_ok() {
  local out
  out="$(publish 90D)"
  if [[ "$(json_field "$out" ok)" != "true" ]]; then
    echo "$1: publication failed: $out" >&2
    exit 1
  fi
  ok "$1"
}

# --- before step 1: a served 90D season ---------------------------------------
publish_ok "baseline publication before step 1"
BASE_SERVED="$(served)"
BASE_SERVING="$(serving)"
BASE_FENCES="$(fences)"
[[ "$BASE_SERVED" != none && "$BASE_SERVING" == 90D@* ]] || {
  echo "baseline is not served: $BASE_SERVING / $BASE_SERVED" >&2
  exit 1
}
check "baseline: global order" "true" "$(global_order_matches)"

# --- step 1 -------------------------------------------------------------------
apply "$STEP1"
check "step 1 keeps the serving head" "$BASE_SERVING" "$(serving)"
check "step 1 keeps every served row" "$BASE_SERVED" "$(served)"
check "step 1 writes no rank row (fences unchanged)" "$BASE_FENCES" "$(fences)"
check "step 1: every served rank_board is NULL" "0" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM public.leaderboard_ranks WHERE rank_board IS NOT NULL")"
check "step 1: anon reads rank_board" "null" "$(psql_db -Atqc "SET ROLE anon;
  SELECT COALESCE(pg_catalog.max(rank_board), 'null') FROM public.public_ranked_leaderboard")"
check "step 1: the split is off" "f" "$(psql_db -Atqc "SELECT arena.leaderboard_rank_board_split_enabled()")"
check "step 1: board state lists no board while off" "binance_futures:,bybit:,hyperliquid:" \
  "$(psql_db -Atqc "SET ROLE service_role; SELECT pg_catalog.string_agg(filter_source || ':' || COALESCE(rank_board, ''), ',')
     FROM public.arena_rank_board_state('90D')")"
check "step 1: board state is not anon-callable" "f" "$(psql_db -Atqc "
  SELECT pg_catalog.has_function_privilege('anon', 'public.arena_rank_board_state(text)', 'EXECUTE')")"
apply "$STEP1"
check "step 1 replays as a no-op" "$BASE_SERVED|$BASE_SERVING" "$(served)|$(serving)"

# Split off: the unchanged publisher publishes; order is the previous one.
publish_ok "publication with step 1 (split off)"
check "split off: same rows and scores" "$BASE_SERVED" "$(served)"
check "split off: rank is season-global" "true" "$(global_order_matches)"
check "split off: no rank_board stamped" "0" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM public.leaderboard_ranks WHERE rank_board IS NOT NULL")"
OFF_SERVING="$(serving)"
OFF_SERVED="$(served)"

# --- step 2 -------------------------------------------------------------------
apply "$STEP2"
check "step 2 keeps the serving head" "$OFF_SERVING" "$(serving)"
check "step 2 keeps every served row" "$OFF_SERVED" "$(served)"
check "step 2: the split is on" "t" "$(psql_db -Atqc "SELECT arena.leaderboard_rank_board_split_enabled()")"
check "step 2: board state maps currency to boards" "binance_futures:usd,bybit:usd,hyperliquid:usdx" \
  "$(psql_db -Atqc "SET ROLE service_role; SELECT pg_catalog.string_agg(filter_source || ':' || rank_board, ',')
     FROM public.arena_rank_board_state('90D')")"
apply "$STEP2"
check "step 2 replays as a no-op" "$OFF_SERVED|$OFF_SERVING" "$(served)|$(serving)"

# An ambiguous registry board refuses the publication; the old head serves on.
psql_db -q -c "INSERT INTO arena.sources (id, slug, exchange_id, status, serving_mode, meta, timeframes_native, currency)
  VALUES (9, 'hyperliquid_twin', 3, 'active', 'serving', '{\"legacy_platform\":\"hyperliquid\"}', '{}', 'USDT')" >/dev/null
OUT="$(publish 90D)"
check "ambiguous board refuses the publication" "false" "$(json_field "$OUT" ok)"
[[ "$OUT" == *"rank board of source hyperliquid is undefined or ambiguous"* ]] || {
  echo "unexpected refusal: $OUT" >&2
  exit 1
}
check "refused publication: previous head serves the same rows" "$OFF_SERVED|$OFF_SERVING" "$(served)|$(serving)"
psql_db -q -c "DELETE FROM arena.sources WHERE id = 9" >/dev/null

# Split on: the same (board-unaware) publisher; one transaction switches.
publish_ok "publication with step 2 (split on)"
ON_BOARDS="$(served_boards)"
check "split on: served row count unchanged" \
  "$(psql_db -Atqc "SELECT pg_catalog.count(*) FROM pg_catalog.regexp_split_to_table('$OFF_SERVED', ',')")" \
  "$(psql_db -Atqc "SELECT pg_catalog.count(*) FROM pg_catalog.regexp_split_to_table('$ON_BOARDS', ',')")"
check "split on: usd board = binance + bybit, usdx board = hyperliquid" \
  "usd:binance_futures,bybit|usdx:hyperliquid" "$(psql_db -Atqc "SET ROLE anon;
  SELECT pg_catalog.string_agg(board || ':' || sources, '|' ORDER BY board) FROM (
    SELECT rank_board AS board, pg_catalog.string_agg(DISTINCT source, ',' ORDER BY source) AS sources
      FROM public.public_ranked_leaderboard WHERE season_id = '90D' GROUP BY rank_board) AS per_board")"
check "split on: each board is numbered 1..n without holes" "usd:1-6/6|usdx:1-2/2" "$(psql_db -Atqc "SET ROLE anon;
  SELECT pg_catalog.string_agg(board || ':' || low || '-' || high || '/' || n, '|' ORDER BY board) FROM (
    SELECT rank_board AS board, pg_catalog.min(rank) AS low, pg_catalog.max(rank) AS high, pg_catalog.count(*) AS n
      FROM public.public_ranked_leaderboard WHERE season_id = '90D' GROUP BY rank_board) AS per_board")"
check "split on: rank is row_number within the board" "true" "$(board_order_matches)"
check "split on: rows without a rank carry no board" "0" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM public.leaderboard_ranks WHERE rank IS NULL AND rank_board IS NOT NULL")"
check "split on: the serving head moved in the publication" "true" "$(psql_db -Atqc "
  SELECT ('$(serving)' <> '$OFF_SERVING' AND '$(serving)' LIKE '90D@%')::text")"
ON_SERVED="$(served)"
ON_SERVING="$(serving)"

# Seal refuses a stamped board that drifted from the registry: re-sealing the
# current cohort (a response-loss retry) after the currency changed fails.
reseal() {
  psql_db -Atq -v currency="$1" <<'SQL' 2>&1
BEGIN;
UPDATE arena.sources SET currency = :'currency' WHERE slug = 'hyperliquid';
SELECT public.seal_leaderboard_rank_publication(
  '90D', head.score_cohort_id,
  (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
     'source', freshness.source,
     'source_as_of', pg_catalog.to_char(freshness.source_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
     'trader_ids', (SELECT pg_catalog.jsonb_agg(ranks.source_trader_id ORDER BY ranks.source_trader_id)
                      FROM public.leaderboard_ranks AS ranks
                     WHERE ranks.season_id = '90D' AND ranks.source = freshness.source)))
     FROM public.leaderboard_source_freshness AS freshness WHERE freshness.season_id = '90D'))
FROM arena.public_ranked_leaderboard_serving_heads AS head WHERE head.season_id = '90D';
ROLLBACK;
SQL
}
OUT="$(reseal USDx || true)"
[[ "$OUT" == *'"is_sealed": true'* ]] || {
  echo "control: re-sealing the current cohort with the registry unchanged should pass: $OUT" >&2
  exit 1
}
ok "control: re-sealing the current split cohort passes"
OUT="$(reseal USDT || true)"
[[ "$OUT" == *'score cohort receipt is no longer the current sealed publication'* ]] || {
  echo "seal did not refuse a drifted board: $OUT" >&2
  exit 1
}
ok "seal refuses a stamped board that no longer matches the registry"
check "after the refused re-seal the split head still serves" "$ON_SERVED|$ON_SERVING" "$(served)|$(serving)"

# --- rollback of step 2 -------------------------------------------------------
apply "$ROLLBACK2"
check "step 2 rollback keeps the serving head and rows" "$ON_SERVED|$ON_SERVING" "$(served)|$(serving)"
apply "$ROLLBACK2"
check "step 2 rollback replays as a no-op" "f" "$(psql_db -Atqc "SELECT arena.leaderboard_rank_board_split_enabled()")"
expect_failure "step 1 rollback refuses while rows carry a board" \
  'rows still carry a rank board' "$ROLLBACK1"
publish_ok "publication after step 2 rollback"
check "after step 2 rollback: global order restored" "true" "$(global_order_matches)"
check "after step 2 rollback: rank_board cleared" "0" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM public.leaderboard_ranks WHERE rank_board IS NOT NULL")"
check "after step 2 rollback: the same rows and scores as before the split" "$OFF_SERVED" "$(served)"

# --- rollback of step 1 -------------------------------------------------------
ACL_BEFORE="$(psql_db -Atqc "SELECT relacl::text FROM pg_class WHERE oid = 'public.public_ranked_leaderboard'::regclass")"
R_SERVING="$(serving)"
R_SERVED="$(served)"
apply "$ROLLBACK1"
check "step 1 rollback keeps the serving head and rows" "$R_SERVED|$R_SERVING" "$(served)|$(serving)"
check "step 1 rollback restores the 38-column view" "38" "$(psql_db -Atqc "
  SELECT pg_catalog.count(*) FROM pg_catalog.pg_attribute
   WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0 AND NOT attisdropped")"
check "step 1 rollback restores the view ACL" "$ACL_BEFORE" "$(psql_db -Atqc "
  SELECT relacl::text FROM pg_class WHERE oid = 'public.public_ranked_leaderboard'::regclass")"
check "step 1 rollback removes the column and helpers" "f|f" "$(psql_db -Atqc "
  SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.leaderboard_ranks'::regclass
                   AND attname = 'rank_board' AND NOT attisdropped)::text::char || '|' ||
         (pg_catalog.to_regprocedure('public.arena_rank_board_state(text)') IS NOT NULL)::text::char")"
apply "$ROLLBACK1"
ok "step 1 rollback replays as a no-op"
publish_ok "publication after step 1 rollback (previous functions)"
check "after step 1 rollback: same rows and global order" "$OFF_SERVED|true" "$(served)|$(global_order_matches)"

# --- re-apply, and a drifted body is refused ------------------------------------
apply "$STEP1"
apply "$STEP2"
publish_ok "re-applied steps publish the split again"
check "re-applied: each board numbered from 1" "true" "$(board_order_matches)"
psql_db -q -c "CREATE OR REPLACE FUNCTION public.arena_leaderboard_publication_proofs(p_season_id text, p_sources text[])
  RETURNS TABLE (season_id text, source text, source_as_of timestamptz, recorded_at timestamptz,
    score_cohort_id uuid, rank_mutation_seq bigint, current_mutation_seq bigint,
    published_rank_count integer, published_identity_sha256 text, is_sealed boolean)
  LANGUAGE sql STABLE AS \$\$ SELECT NULL::text, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::uuid,
    NULL::bigint, NULL::bigint, NULL::integer, NULL::text, false WHERE false \$\$" >/dev/null
expect_failure "step 1 refuses a drifted function body" 'is not the reviewed body' "$STEP1"

echo "PASS usdx-rank-board"
