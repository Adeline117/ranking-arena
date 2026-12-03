#!/usr/bin/env bash
# PG17 proof for 20261203110711 (bitfinex pagination_kind NULL -> 'numeric',
# #881). The real metric-trust / attempt-ledger / exhaustion chain and the
# 20261130120413 registration run on stub base tables first; arena.sources
# then carries the columns this file reads, with bitfinex as production held
# it on 2026-12-03 (read-only): adapter bitfinex, active, shadow, USD,
# page_size 2500, expected_count 211, native {7,30}, rate_budget_ms 2500,
# cadence_tier_a 12 hours, pagination_kind NULL.
#
#   + the file sets exactly bitfinex.pagination_kind to 'numeric'; every other
#     column of bitfinex, every other source row and every contract row stay
#     byte-for-byte the same
#   + the registered exhaustion declaration it pins equals
#     BITFINEX_LEADERBOARD_EXHAUSTION, and the pinned page_size equals
#     BITFINEX_LEADERBOARD_PAGE_SIZE
#   + the rollback restores the exact earlier row; the file then applies again
#   - a replay, a non-shadow bitfinex, each re-configured pinned value, a
#     missing bitfinex, and a missing/changed capture, exhaustion or metric
#     contract refuse with no write; the rollback refuses unless numeric and
#     shadow

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
REGISTRATION="$MIGRATIONS/20261130120413_bitfinex_ranked_snapshot_capture_contract.sql"
TARGET="$MIGRATIONS/20261203110711_bitfinex_numeric_pagination_kind.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261203110711_bitfinex_numeric_pagination_kind.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql createdb; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ "$("$PG_BIN/psql" --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This integration proof requires PostgreSQL 17" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d /tmp/bitfinex-pagination-kind-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((49000 + ($$ % 5000)))}"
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
  local db="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -d "$db" "$@"
}

expect_failure() {
  local db="$1" label="$2" expected="$3" file="${4:-$TARGET}"
  if psql_db "$db" -q -f "$file" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label unexpectedly succeeded" >&2
    exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "FAIL: $label failed for the wrong reason; expected: $expected" >&2
    cat "$ERROR_FILE" >&2
    exit 1
  fi
  echo "ok: $label refused"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1" >&2
    echo "  expected: $2" >&2
    echo "  actual:   $3" >&2
    exit 1
  fi
  echo "ok: $1"
}

registry_rows() {
  psql_db "$1" -Atqc "
    SELECT (SELECT count(*) FROM arena.metric_source_contracts) || '/' ||
           (SELECT count(*) FROM arena.leaderboard_capture_contracts) || '/' ||
           (SELECT count(*) FROM arena.leaderboard_exhaustion_contracts)"
}

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

# Base tables as the 20260610/20260721 foundations shape them; the sources are
# the 20260610223356 seed rows (adapter, windows, currency, page_size).
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('USDT', 'USDx', 'USDC', 'USD')),
  product_type text NOT NULL,
  fetch_region text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native integer[] NOT NULL DEFAULT '{}',
  timeframes_derived integer[] NOT NULL DEFAULT '{}',
  page_size int
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  nickname text,
  avatar_url_mirror text,
  avatar_url_origin text,
  trader_kind text NOT NULL DEFAULT 'human'
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL,
  count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false,
  raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL,
  snapshot_id bigint NOT NULL,
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  timeframe smallint NOT NULL,
  rank int NOT NULL,
  currency text NOT NULL,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE TABLE arena.raw_objects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  job_type text NOT NULL,
  trader_id bigint,
  timeframe smallint,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  storage_path text NOT NULL UNIQUE,
  bytes int NOT NULL,
  content_hash text NOT NULL,
  quarantined boolean NOT NULL DEFAULT false,
  meta jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO arena.sources (
  id, slug, adapter_slug, status, serving_mode, currency, product_type,
  fetch_region, timeframes_native, page_size
) VALUES
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30,90}', 20),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USDT', 'onchain', 'local', '{7,30,90}', 24),
  (3, 'bitget_futures', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (4, 'bitget_spot', 'bitget', 'active', 'serving', 'USDT', 'spot', 'local', '{7,30,90}', 30),
  (5, 'bitget_cfd', 'bitget', 'active', 'serving', 'USDT', 'cfd', 'local', '{7,30,90}', 30),
  (6, 'kucoin_futures', 'kucoin', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 12),
  (7, 'okx_futures', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL),
  (8, 'okx_spot', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'spot', 'vps_sg', '{7,30,90}', NULL),
  (9, 'toobit_futures', 'toobit', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL),
  (10, 'xt_futures', 'xt', 'inactive', 'legacy', 'USDT', 'futures', 'local', '{7,30,90}', 10),
  (11, 'xt_spot', 'xt', 'inactive', 'legacy', 'USDT', 'spot', 'local', '{7,30,90}', 10),
  (12, 'lbank_futures', 'lbank', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30}', 20),
  (13, 'gmx', 'gmx', 'active', 'serving', 'USDC', 'onchain', 'local', '{7,30,90}', 20),
  (32, 'gtrade', 'gtrade', 'active', 'shadow', 'USDC', 'onchain', 'local', '{7,30,90}', 25),
  (33, 'bitfinex', 'bitfinex', 'active', 'shadow', 'USD', 'futures', 'local', '{7,30}', 250);
-- gmx as production holds it (read-only 2026-11-18): active/serving/local,
-- USDC, native {7,30,90}, page_size 20, expected_count 60, realized-net
-- contract declared in meta, no gmx metric contract rows.
ALTER TABLE arena.sources ADD COLUMN expected_count int;
UPDATE arena.sources
   SET expected_count = 60,
       meta = '{"pnl_basis_board": "gmx_period_realized_net", "roi_basis_board": "max_capital_usd", "pnl_contract_version": 2}'
 WHERE slug = 'gmx';
-- gtrade and bitfinex as production holds them (read-only 2026-11-30):
-- active/shadow/local; bitfinex USD, native {7,30}, page_size 250,
-- expected_count 211, no contract rows.
UPDATE arena.sources SET expected_count = 25, meta = '{"chain_id": "42161"}'
 WHERE slug = 'gtrade';
UPDATE arena.sources SET expected_count = 211,
       meta = '{"symbol": "tGLOBAL", "board_key": "plu_diff"}'
 WHERE slug = 'bitfinex';
GRANT USAGE ON SCHEMA arena TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;
SQL

for migration in \
  20260721120000_metric_trust_shadow_gate.sql \
  20260721150000_metric_trust_raw_artifact_identity.sql \
  20260721180903_metric_rankable_score_inputs_shadow.sql \
  20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql \
  20260722040000_leaderboard_acquisition_manifest_v3_compat.sql \
  20260722042000_leaderboard_terminal_publication_fence.sql \
  20260722050000_metric_trust_attempt_outcome_authority.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# 20261114193017 foundations (20261113110430 shapes), then the real predicate,
# the #477 registrations and the exhaustion registry.
psql_db postgres -q <<'SQL'
CREATE TABLE arena.leaderboard_rank_publications (
  id uuid PRIMARY KEY, season_id text NOT NULL, proofs jsonb NOT NULL
);
CREATE TABLE arena.leaderboard_rank_publication_source_evidence (
  score_cohort_id uuid, season_id text, source text, evidence_grade text,
  snapshot_ids bigint[], raw_object_ids bigint[], source_run_ids text[],
  manifest_raw_object_ids bigint[]
);
CREATE FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
SQL
for migration in \
  20261114193017_rank_publication_requires_attempt_bound_evidence.sql \
  20261114211033_public_source_board_metric_contracts.sql \
  20261114211034_public_source_attempt_bound_capture_contracts.sql \
  20261115141050_leaderboard_exhaustion_completeness_evidence.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

psql_db postgres -q -f "$MIGRATIONS/20261115160917_public_source_exhaustion_and_total_capture_contracts.sql" >/dev/null

# The exhaustion chain this file replaces the end of: the drift proof, the
# identity-merge proof (registers bitget_cfd) and the gtrade root-array
# validator (registers gtrade).
for migration in \
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql \
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql \
  20261130113155_gtrade_attempt_bound_capture_contract.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done


# Production state on 2026-12-03 for the columns this file reads (the stub
# table carries only the ones the registration chain needs), then the
# registration that set page_size 2500 and the three contracts.
psql_db postgres -q <<'SQL'
ALTER TABLE arena.sources
  ADD COLUMN pagination_kind text
    CHECK (pagination_kind IS NULL OR
           pagination_kind IN ('numeric', 'next_prev', 'infinite_scroll', 'api_cursor')),
  ADD COLUMN cadence_tier_a interval NOT NULL DEFAULT '5 hours',
  ADD COLUMN rate_budget_ms int NOT NULL DEFAULT 2500;
UPDATE arena.sources SET pagination_kind = 'numeric' WHERE slug <> 'bitfinex';
SQL
psql_db postgres -q -f "$REGISTRATION" >/dev/null
psql_db postgres -q <<'SQL'
UPDATE arena.sources
   SET cadence_tier_a = interval '12 hours',
       meta = '{"api_only": true, "board_key": "plu_diff", "hist_limit": 2500, "rank_visibility": "shadow", "period_map": {"7": "1w", "30": "1M"}, "endpoints": {"rankings": "https://api-pub.bitfinex.com/v2/rankings"}}'
 WHERE slug = 'bitfinex';
SQL

assert_equal "bitfinex starts as production held it" \
  "bitfinex:active:shadow:USD:2500:211:{7,30}:2500:12:00:00:NULL" \
  "$(psql_db postgres -Atqc "
    SELECT concat_ws(':', adapter_slug, status, serving_mode, currency, page_size,
                     expected_count, timeframes_native, rate_budget_ms, cadence_tier_a,
                     coalesce(pagination_kind, 'NULL'))
      FROM arena.sources WHERE slug = 'bitfinex'")"

# The pinned values are the code's, not copies that could drift from it.
CODE_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { BITFINEX_LEADERBOARD_EXHAUSTION, BITFINEX_LEADERBOARD_PAGE_SIZE } from "./lib/ingest/adapters/bitfinex"
console.log(JSON.stringify({ declaration: BITFINEX_LEADERBOARD_EXHAUSTION, page_size: BITFINEX_LEADERBOARD_PAGE_SIZE }))
' | tail -1)"
assert_equal "the pinned page_size is BITFINEX_LEADERBOARD_PAGE_SIZE" \
  "$(node -e "console.log(JSON.parse(process.argv[1]).page_size)" "$CODE_JSON")" \
  "$(grep -o 'page_size IS DISTINCT FROM [0-9]*' "$TARGET" | grep -o '[0-9]*$')"
CODE_DECLARATION="$(node -e "console.log(JSON.stringify(JSON.parse(process.argv[1]).declaration))" "$CODE_JSON")"
PINNED_DECLARATION="$(grep -o "'{\"completeness_mode\".*}'" "$TARGET" | head -1)"
PINNED_DECLARATION="${PINNED_DECLARATION:1:${#PINNED_DECLARATION}-2}"
assert_equal "the pinned declaration is BITFINEX_LEADERBOARD_EXHAUSTION" "t" "$(
  psql_db postgres -Atq -v code="$CODE_DECLARATION" -v pinned="$PINNED_DECLARATION" <<'SQL'
SELECT (:'code')::jsonb = (:'pinned')::jsonb
SQL
)"

DBS=(main absent_contracts no_capture no_exhaustion no_metric missing_row serving_mode
  adapter status currency page_size expected_count windows rate_budget cadence
  board_key endpoint symbol api_only already_set)
for db in "${DBS[@]}"; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done

bitfinex_row() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5((pg_catalog.to_jsonb(source_row) - 'pagination_kind')::text) || ':' ||
           coalesce(source_row.pagination_kind, 'NULL')
      FROM arena.sources AS source_row WHERE slug = 'bitfinex'"
}
others() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
      FROM arena.sources AS source_row WHERE slug <> 'bitfinex'"
}
contracts() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c::text) FROM arena.metric_source_contracts AS c) || '#' ||
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c::text) FROM arena.leaderboard_capture_contracts AS c) || '#' ||
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c::text) FROM arena.leaderboard_exhaustion_contracts AS c))"
}

# ── Positive path ──

ROW_BEFORE="$(bitfinex_row main)"
OTHERS_BEFORE="$(others main)"
CONTRACTS_BEFORE="$(contracts main)"
assert_equal "bitfinex pagination_kind starts NULL" "NULL" "${ROW_BEFORE##*:}"

psql_db main -q -f "$TARGET"
echo "ok: migration applies"
assert_equal "only bitfinex.pagination_kind changed, to numeric" \
  "${ROW_BEFORE%:*}:numeric" "$(bitfinex_row main)"
assert_equal "every other source row is unchanged" "$OTHERS_BEFORE" "$(others main)"
assert_equal "every contract row is unchanged" "$CONTRACTS_BEFORE" "$(contracts main)"

expect_failure main "a replay" "pagination_kind is numeric, expected NULL"
assert_equal "the replay wrote nothing" "${ROW_BEFORE%:*}:numeric" "$(bitfinex_row main)"

psql_db main -q -f "$ROLLBACK"
echo "ok: rollback applies"
assert_equal "the rollback restores the exact earlier row" "$ROW_BEFORE" "$(bitfinex_row main)"
expect_failure main "a second rollback" "pagination_kind is <NULL>, expected numeric" "$ROLLBACK"
psql_db main -q -f "$TARGET"
assert_equal "the file applies again after the rollback" \
  "${ROW_BEFORE%:*}:numeric" "$(bitfinex_row main)"
psql_db main -q -c "UPDATE arena.sources SET serving_mode = 'serving' WHERE slug = 'bitfinex'"
expect_failure main "a rollback on a serving bitfinex" \
  "serving_mode is serving, expected shadow" "$ROLLBACK"

# ── Refusals: each leaves bitfinex.pagination_kind as it was ──

# Fixture edits bypass the contract tables' append-only triggers.
refuse() {
  local db="$1" setup="$2" expected="$3" kind_after="${4:-NULL}"
  psql_db "$db" -q -c "SET session_replication_role = replica; $setup"
  expect_failure "$db" "$db" "$expected"
  assert_equal "$db wrote nothing" "$kind_after" "$(psql_db "$db" -Atqc "
    SELECT coalesce(pg_catalog.string_agg(coalesce(pagination_kind, 'NULL'), ','), 'none')
      FROM arena.sources WHERE slug LIKE 'bitfinex%'")"
}

ID="(SELECT id FROM arena.sources WHERE slug = 'bitfinex')"
DRIFT="bitfinex source drift since the 2026-12-03 read"
refuse absent_contracts \
  "DELETE FROM arena.leaderboard_capture_contracts WHERE source_id = $ID;
   DELETE FROM arena.leaderboard_exhaustion_contracts WHERE source_id = $ID;
   DELETE FROM arena.metric_source_contracts WHERE source_id = $ID;" \
  "V3 capture contract is not registered"
refuse no_capture \
  "UPDATE arena.leaderboard_capture_contracts SET requires_runner_git_sha = false WHERE source_id = $ID" \
  "V3 capture contract is not registered"
refuse no_exhaustion \
  "DELETE FROM arena.leaderboard_exhaustion_contracts WHERE source_id = $ID" \
  "ranked-snapshot exhaustion contract is not registered"
refuse no_metric \
  "UPDATE arena.metric_source_contracts SET timeframes = '{7}' WHERE source_id = $ID" \
  "pnl metric contract is not registered for 7D and 30D"
refuse missing_row \
  "UPDATE arena.sources SET slug = 'bitfinex_gone' WHERE slug = 'bitfinex'" \
  "bitfinex source row is missing"
refuse serving_mode "UPDATE arena.sources SET serving_mode = 'serving' WHERE slug = 'bitfinex'" \
  "serving_mode is serving, expected shadow"
refuse adapter "UPDATE arena.sources SET adapter_slug = 'bitfinex_v2' WHERE slug = 'bitfinex'" "$DRIFT"
refuse status "UPDATE arena.sources SET status = 'inactive' WHERE slug = 'bitfinex'" "$DRIFT"
refuse currency "UPDATE arena.sources SET currency = 'USDT' WHERE slug = 'bitfinex'" "$DRIFT"
refuse page_size "UPDATE arena.sources SET page_size = 250 WHERE slug = 'bitfinex'" "$DRIFT"
refuse expected_count "UPDATE arena.sources SET expected_count = 212 WHERE slug = 'bitfinex'" "$DRIFT"
refuse windows "UPDATE arena.sources SET timeframes_native = '{7,30,90}' WHERE slug = 'bitfinex'" "$DRIFT"
refuse rate_budget "UPDATE arena.sources SET rate_budget_ms = 1000 WHERE slug = 'bitfinex'" "$DRIFT"
refuse cadence "UPDATE arena.sources SET cadence_tier_a = '5 hours' WHERE slug = 'bitfinex'" "$DRIFT"
refuse board_key \
  "UPDATE arena.sources SET meta = jsonb_set(meta, '{board_key}', '\"plu\"') WHERE slug = 'bitfinex'" \
  "$DRIFT"
refuse endpoint \
  "UPDATE arena.sources SET meta = jsonb_set(meta, '{endpoints,rankings}', '\"https://example.invalid\"') WHERE slug = 'bitfinex'" \
  "$DRIFT"
refuse symbol \
  "UPDATE arena.sources SET meta = meta || '{\"symbol\": \"tBTCUSD\"}' WHERE slug = 'bitfinex'" "$DRIFT"
refuse api_only "UPDATE arena.sources SET meta = meta - 'api_only' WHERE slug = 'bitfinex'" "$DRIFT"
refuse already_set "UPDATE arena.sources SET pagination_kind = 'api_cursor' WHERE slug = 'bitfinex'" \
  "pagination_kind is api_cursor, expected NULL" "api_cursor"

echo "PASS: 20261203110711 bitfinex pagination_kind proof"
