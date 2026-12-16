#!/usr/bin/env bash
# PG17 proof for 20261130113155 (postdeploy registration of attempt-bound V3
# capture for gtrade, #724). The real metric-trust / attempt-ledger chain,
# 20261114193017, 20261114211033/211034, 20261115141050, 20261115160917,
# 20261118114230 and 20261127101312 run on stub base tables first.
#
#   + the replaced validator is byte-for-byte the production body (sha256 of
#     prosrc as read from production 2026-11-30)
#   + metric contract, exhaustion contract and V3 capture rows equal the code
#     registry (lib/metric-trust.ts `gtrade`, GTRADE_LEADERBOARD_EXHAUSTION)
#     and page_size becomes GTRADE_LEADERBOARD_PAGE_SIZE; nothing else changes
#   + the validator admits list_path [] and nothing else new: every earlier
#     contract stays valid, an empty row key / end-signal / token path stays
#     invalid
#   + the registered declaration holds for one 25-row page short against the
#     ceiling and re-read stable; it fails for a moved re-read, a page at the
#     ceiling or a duplicate wallet
#   + gtrade stays shadow and outside every expected set; sealed serving heads
#     serve the same seasons and rows before and after
#   - a replay, a re-adaptered, non-shadow or re-configured gtrade, a missing
#     gtrade, and a validator body other than the reviewed one refuse with no
#     write

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261130113155_gtrade_attempt_bound_capture_contract.sql"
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

TMP_ROOT="$(mktemp -d /tmp/gtrade-capture-contract-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((48000 + ($$ % 5000)))}"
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
  local db="$1" label="$2" expected="$3"
  if psql_db "$db" -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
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

# shellcheck source=lib/serving-read-side.sh
source "$ROOT_DIR/supabase/migrations/__tests__/lib/serving-read-side.sh"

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
  (32, 'gtrade', 'gtrade', 'active', 'shadow', 'USDC', 'onchain', 'local', '{7,30,90}', 25);
-- gmx as production holds it (read-only 2026-11-18): active/serving/local,
-- USDC, native {7,30,90}, page_size 20, expected_count 60, realized-net
-- contract declared in meta, no gmx metric contract rows.
ALTER TABLE arena.sources ADD COLUMN expected_count int;
UPDATE arena.sources
   SET expected_count = 60,
       meta = '{"pnl_basis_board": "gmx_period_realized_net", "roi_basis_board": "max_capital_usd", "pnl_contract_version": 2}'
 WHERE slug = 'gmx';
-- gtrade as production holds it (read-only 2026-11-30): active/shadow/local,
-- USDC, native {7,30,90}, page_size 25, expected_count 25, no gtrade
-- metric, capture or exhaustion contract rows.
UPDATE arena.sources SET expected_count = 25, meta = '{"chain_id": "42161"}'
 WHERE slug = 'gtrade';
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

# The exhaustion validator chain this file replaces the end of: the drift proof
# (20261118114230) and the identity-merge body (20261127101312, which also
# registers bitget_cfd).
for migration in \
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql \
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# The serving read side (real expected set and serving seasons), so every case
# also runs against sealed-head bookkeeping; the cases below seal heads.
serving_read_side_install postgres

for db in main replay_db adapter_drift serving_drift page_drift absent body_drift serving; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done
BEFORE="$(registry_rows main)"

assert_equal "the replaced validator is the production 20261127101312 body" \
  "470ab4cfd56123fc80efbd10d917ad57a2fb5ac91735a685a68754fd58af7ef7" \
  "$(psql_db main -Atqc "
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
      FROM pg_catalog.pg_proc
     WHERE oid = 'arena.leaderboard_exhaustion_declaration_valid(jsonb)'::pg_catalog.regprocedure")"

SOURCES_OTHER_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'gtrade'")"
CONTRACTS_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug, ',' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id")"

psql_db main -q -f "$TARGET"
echo "ok: migration applies"

# ── Rows equal the code registry ──
# This file writes contract v1 (USDC). 20261215162651 (#1341) later moved the
# registry to v2 (USD) and retires v1; its own proof compares v2 with the
# registry. Here every v1 field must equal the registry's except the version
# and the currency, which are pinned to what this file wrote.

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
import { GTRADE_LEADERBOARD_EXHAUSTION, GTRADE_LEADERBOARD_PAGE_SIZE } from "./lib/ingest/adapters/gtrade"
const contract = getRegisteredMetricSourceContract("gtrade")!
const metrics = contract.fields.map((f) => ({
  source: "gtrade", version: "1", metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: ["USDC"],
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))
if (contract.version !== "2" || f0(contract) !== "USD") throw new Error("registry is no longer gtrade v2 USD; revisit this pin")
function f0(c: typeof contract) { return c.fields[0].currencies.join(",") }
console.log(JSON.stringify({
  metrics,
  declaration: GTRADE_LEADERBOARD_EXHAUSTION,
  page_size: GTRADE_LEADERBOARD_PAGE_SIZE,
}))
')"

assert_equal "gtrade metric contract rows equal the lib/metric-trust.ts registry" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
WITH actual AS (
  SELECT pg_catalog.jsonb_build_object(
    'source', source_row.slug, 'version', contract.contract_version, 'metric', contract.metric,
    'field_path', contract.field_path, 'provenance', contract.provenance,
    'methodology_version', contract.methodology_version, 'metric_set_id', contract.metric_set_id,
    'timeframes', (SELECT pg_catalog.jsonb_agg(t ORDER BY t) FROM pg_catalog.unnest(contract.timeframes) AS t),
    'value_unit', contract.value_unit,
    'currencies', (SELECT pg_catalog.jsonb_agg(c ORDER BY c) FROM pg_catalog.unnest(contract.currencies) AS c),
    'required_raw_roles', (SELECT pg_catalog.jsonb_agg(r ORDER BY r) FROM pg_catalog.unnest(contract.required_raw_roles) AS r),
    'scope', contract.source_payload_scope,
    'freshness_ms', (EXTRACT(EPOCH FROM contract.max_freshness) * 1000)::bigint,
    'lag_ms', (EXTRACT(EPOCH FROM contract.max_window_end_lag) * 1000)::bigint
  ) AS item
  FROM arena.metric_source_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
  WHERE contract.active AND NOT contract.allow_derived_population AND source_row.slug = 'gtrade'
),
expected AS (SELECT pg_catalog.jsonb_array_elements((:'expected'::jsonb)->'metrics') AS item)
SELECT (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
SQL
)"

assert_equal "gtrade exhaustion contract row equals GTRADE_LEADERBOARD_EXHAUSTION" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
SELECT contract.declaration = ((:'expected'::jsonb)->'declaration')
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
 WHERE source_row.slug = 'gtrade'
   AND contract.completeness_contract = 'arena.ingest.leaderboard-exhaustion-completeness@1'
SQL
)"

assert_equal "gtrade V3 capture is registered" "1" "$(psql_db main -Atqc "
  SELECT count(*)
    FROM arena.leaderboard_capture_contracts AS capture
    JOIN arena.sources AS source_row ON source_row.id = capture.source_id
   WHERE source_row.slug = 'gtrade'
     AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
     AND capture.adapter_slug = 'gtrade'
     AND capture.attempt_binding_contract = 'arena.ingest.leaderboard-acquisition-attempt-binding@1'
     AND capture.requires_runner_git_sha")"

assert_equal "gtrade page_size is the adapter ceiling, everything else as it was" \
  "gtrade:{7,30,90}:USDC:$(node -e "console.log(JSON.parse(process.argv[1]).page_size)" "$EXPECTED_JSON"):25:active:shadow:local" \
  "$(psql_db main -Atqc "
    SELECT slug || ':' || timeframes_native::text || ':' || currency || ':' ||
           page_size::text || ':' || COALESCE(expected_count::text, 'null') || ':' ||
           status || ':' || serving_mode || ':' || fetch_region
      FROM arena.sources WHERE slug = 'gtrade'")"
assert_equal "no other source row changes" "$SOURCES_OTHER_BEFORE" "$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'gtrade'")"
assert_equal "the earlier exhaustion contracts are untouched, gtrade added" \
  "$(echo "$CONTRACTS_BEFORE,gtrade" | tr ',' '\n' | sort | paste -sd, -)" \
  "$(psql_db main -Atqc "
    SELECT pg_catalog.string_agg(source_row.slug, ',' ORDER BY source_row.slug)
      FROM arena.leaderboard_exhaustion_contracts AS contract
      JOIN arena.sources AS source_row ON source_row.id = contract.source_id")"

# ── The validator admits list_path [] and nothing else new ──

valid() {
  psql_db main -Atq -v declaration="$1" <<<"SELECT arena.leaderboard_exhaustion_declaration_valid(:'declaration'::jsonb)"
}
ROOT_DECL='{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}'
assert_equal "list_path [] is valid" "t" "$(valid "$ROOT_DECL")"
assert_equal "an empty row key path stays invalid" "f" \
  "$(valid '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": [], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}')"
assert_equal "an empty page-count path stays invalid" "f" \
  "$(valid '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["address"], "end_signal": {"kind": "page_count", "path": []}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}')"
assert_equal "an empty version-token path stays invalid" "f" \
  "$(valid '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "token", "path": []}, "max_duplicate_rows": 0}')"
assert_equal "a list_path that is not an array stays invalid" "f" \
  "$(valid '{"completeness_mode": "exhausted", "list_path": {}, "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}')"
assert_equal "a list_path of an empty segment stays invalid" "f" \
  "$(valid '{"completeness_mode": "exhausted", "list_path": [""], "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}')"
assert_equal "every registered contract stays valid" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_exhaustion_contracts
   WHERE NOT arena.leaderboard_exhaustion_declaration_valid(declaration)")"
assert_equal "the validator keeps its owner, volatility and search_path" \
  "postgres:i:{\"search_path=pg_catalog, pg_temp\"}" "$(psql_db main -Atqc "
    SELECT proowner::regrole::text || ':' || provolatile::text || ':' || proconfig::text
      FROM pg_catalog.pg_proc
     WHERE oid = 'arena.leaderboard_exhaustion_declaration_valid(jsonb)'::pg_catalog.regprocedure")"

# ── The registered declaration against one captured window board ──

gtrade_holds() {
  local reread_keys="$1" row_count="$2" distinct="$3" termination="$4"
  psql_db main -Atq -v reread_keys="$reread_keys" -v row_count="$row_count" \
    -v distinct="$distinct" -v termination="$termination" <<'SQL'
WITH contract AS (
  SELECT contract.source_id, contract.declaration
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE source_row.slug = 'gtrade'
)
SELECT arena.leaderboard_exhaustion_completeness_holds(
  contract.source_id,
  pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', contract.declaration,
    'pages', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('ordinal', 1, 'request_sha256', pg_catalog.repeat('a', 64),
        'response_sha256', pg_catalog.repeat('b', 64), 'row_count', (:'row_count')::integer,
        'row_keys_sha256', pg_catalog.repeat('c', 64),
        'version_token_sha256', NULL, 'end_signal_value', NULL)
    ),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', (:'row_count')::integer, 'distinct', (:'distinct')::integer,
      'duplicate', (:'row_count')::integer - (:'distinct')::integer),
    'board_version', pg_catalog.jsonb_build_object(
      'kind', 'first_page_reread',
      'reread', pg_catalog.jsonb_build_object(
        'request_sha256', pg_catalog.repeat('a', 64),
        'response_sha256', pg_catalog.repeat('b', 64),
        'http_status', 200,
        'row_keys_sha256', :'reread_keys'))
  ),
  :'termination', 1, 'unknown', (:'row_count')::integer, (:'distinct')::integer, 0,
  (:'row_count')::integer - (:'distinct')::integer
)
FROM contract
SQL
}
C64="$(printf 'c%.0s' {1..64})"
assert_equal "a 25-row window board, re-read stable, holds" "t" "$(gtrade_holds "$C64" 25 25 short_page)"
assert_equal "a board that moved on the re-read does not hold" "f" \
  "$(gtrade_holds "$(printf 'd%.0s' {1..64})" 25 25 short_page)"
assert_equal "a response at the page-size ceiling does not hold" "f" \
  "$(gtrade_holds "$C64" 1000 1000 short_page)"
assert_equal "a board listing a wallet twice does not hold" "f" "$(gtrade_holds "$C64" 25 24 short_page)"
assert_equal "an empty board does not hold" "f" "$(gtrade_holds "$C64" 0 0 empty_page)"

# ── Shadow: outside every expected set, serving unchanged ──

assert_equal "gtrade is in no expected set" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.freshness_expected_sources_internal(true) WHERE registry_slug = 'gtrade'")"

for season in 7D 30D 90D; do
  serving_seal serving "$season" 3
done
SERVING_BEFORE="$(serving_state serving)"
psql_db serving -q -f "$TARGET"
assert_equal "the same seasons serve the same number of public rows" \
  "$SERVING_BEFORE" "$(serving_state serving)"
assert_equal "no publication isolation is written" "0:0" "$(psql_db serving -Atqc "
  SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
         (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

# ── Refusals ──

AFTER="$(registry_rows main)"
expect_failure main "replay" "gtrade capture registration requires the 20261127101312 exhaustion declaration validator"
assert_equal "refused replay changes nothing" "$AFTER" "$(registry_rows main)"

# A replay against the original validator body still finds the registration.
psql_db replay_db -q -c "
  INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
  SELECT id, 'arena.ingest.leaderboard-exhaustion-completeness@1',
         '{\"completeness_mode\": \"exhausted\", \"list_path\": [\"rows\"], \"row_key_path\": [\"address\"], \"end_signal\": {\"kind\": \"short_page\"}, \"board_version\": {\"kind\": \"first_page_reread\"}, \"max_duplicate_rows\": 0}'
    FROM arena.sources WHERE slug = 'gtrade'"
REPLAY_BEFORE="$(registry_rows replay_db)"
expect_failure replay_db "an earlier gtrade registration" "gtrade capture registration already exists for: gtrade"
assert_equal "refused earlier registration changes nothing" "$REPLAY_BEFORE" "$(registry_rows replay_db)"

psql_db adapter_drift -q -c "UPDATE arena.sources SET adapter_slug = 'gtrade_v1' WHERE slug = 'gtrade'"
expect_failure adapter_drift "adapter drift" "gtrade capture registration source drift: gtrade"
assert_equal "refused adapter drift leaves no rows" "$BEFORE" "$(registry_rows adapter_drift)"

psql_db serving_drift -q -c "UPDATE arena.sources SET serving_mode = 'serving' WHERE slug = 'gtrade'"
expect_failure serving_drift "a serving gtrade (would need serving continuity)" \
  "gtrade capture registration source drift: gtrade"
assert_equal "refused serving drift leaves no rows" "$BEFORE" "$(registry_rows serving_drift)"

psql_db page_drift -q -c "UPDATE arena.sources SET page_size = 50 WHERE slug = 'gtrade'"
expect_failure page_drift "unexpected page_size" "gtrade capture registration source drift: gtrade"
assert_equal "refused page drift leaves the source configuration" "$BEFORE:50" \
  "$(registry_rows page_drift):$(psql_db page_drift -Atqc "SELECT page_size FROM arena.sources WHERE slug = 'gtrade'")"

psql_db absent -q -c "DELETE FROM arena.sources WHERE slug = 'gtrade'"
expect_failure absent "a missing gtrade" "gtrade capture registration source drift: gtrade"
assert_equal "refused missing source leaves no rows" "$BEFORE" "$(registry_rows absent)"

psql_db body_drift -q -c "
  CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT true \$function\$"
expect_failure body_drift "a validator other than the reviewed body" \
  "gtrade capture registration requires the 20261127101312 exhaustion declaration validator"
assert_equal "refused body drift leaves no rows" "$BEFORE" "$(registry_rows body_drift)"

echo "gtrade attempt-bound capture contract PG17 proof passed"
