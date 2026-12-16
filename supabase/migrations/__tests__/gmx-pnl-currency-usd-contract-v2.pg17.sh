#!/usr/bin/env bash
# PG17 proof for 20261215191650 (gmx board PnL currency USDC -> USD and
# metric contract v2, #1369). The real metric-trust shadow gate
# (20260721120000) and the retirement mechanism (20261116203816) run on stub
# base tables; gmx v1 is the two rows (roi, pnl) 20261118114212 writes.
#
#   + gmx moves to USD; its current contract set is v2 only and equals
#     lib/metric-trust.ts field by field; v1 stays in place, retired
#   + the worker's resolution SQL (CURRENT_METRIC_CONTRACTS_SQL) resolves the
#     two v2 fields in USD for 7D/30D/90D and nothing in USDC; the other source is
#     unchanged; serving_mode and status are unchanged
#   - a replay, a source already in USD, an adapter drift, a v1 that differs
#     from the reviewed rows, and an extra version are refused with nothing
#     written; an absent gmx is skipped

set -Eeuo pipefail


ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
SHADOW_GATE="$MIGRATIONS/20260721120000_metric_trust_shadow_gate.sql"
MECHANISM="$MIGRATIONS/20261116203816_metric_source_contract_retirement.sql"
TARGET="$MIGRATIONS/20261215191650_gmx_pnl_currency_usd_contract_v2.sql"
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

TMP_ROOT="$(mktemp -d /tmp/gmx-pnl-usd-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((20000 + ($$ % 12000)))}"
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
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -d "$db" "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

expect_failure() {
  local label="$1" db="$2" expected="$3" sql="$4"
  if psql_db "$db" -q -c "$sql" >"$ERROR_FILE" 2>&1; then
    echo "$label unexpectedly succeeded" >&2
    exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "$label failed for the wrong reason; expected: $expected" >&2
    cat "$ERROR_FILE" >&2
    exit 1
  fi
  echo "ok: $label refused"
}

expect_file_failure() {
  local label="$1" db="$2" expected="$3" file="$4"
  if psql_db "$db" -q -f "$file" >"$ERROR_FILE" 2>&1; then
    echo "$label unexpectedly succeeded" >&2
    exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "$label failed for the wrong reason; expected: $expected" >&2
    cat "$ERROR_FILE" >&2
    exit 1
  fi
  echo "ok: $label refused"
}

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA arena;
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL,
  currency text NOT NULL,
  product_type text NOT NULL,
  fetch_region text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native integer[] NOT NULL DEFAULT '{}',
  timeframes_derived integer[] NOT NULL DEFAULT '{}'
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
-- gmx as 20261118114212 leaves it: serving, USDC.
INSERT INTO arena.sources (
  id, slug, adapter_slug, status, serving_mode, currency, product_type, fetch_region,
  timeframes_native
) VALUES
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30,90}'),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USD', 'onchain', 'local', '{7,30,90}'),
  (13, 'gmx', 'gmx', 'active', 'serving', 'USDC', 'onchain', 'local', '{7,30,90}');
GRANT USAGE ON SCHEMA arena TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;
SQL

psql_db postgres -q -f "$SHADOW_GATE" >/dev/null
psql_db postgres -q -f "$MECHANISM" >/dev/null

current_versions() {
  psql_db "$1" -Atqc "
    SELECT source_row.slug || ':' || source_row.currency || ':' || pg_catalog.string_agg(DISTINCT contract.contract_version, ',')
      FROM arena.metric_source_contracts AS contract
      JOIN arena.sources AS source_row ON source_row.id = contract.source_id
     WHERE contract.active
       AND NOT EXISTS (
         SELECT 1 FROM arena.metric_source_contract_retirements AS retirement
          WHERE retirement.source_id = contract.source_id
            AND retirement.contract_version = contract.contract_version)
     GROUP BY source_row.slug, source_row.currency ORDER BY source_row.slug" | paste -sd '|' -
}
state_digest() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(
      (SELECT pg_catalog.string_agg(s::text, '|' ORDER BY s.id) FROM arena.sources AS s) ||
      (SELECT COALESCE(pg_catalog.string_agg(c::text, '|' ORDER BY c.id), '') FROM arena.metric_source_contracts AS c) ||
      (SELECT COALESCE(pg_catalog.string_agg(r::text, '|' ORDER BY r.source_id, r.contract_version), '') FROM arena.metric_source_contract_retirements AS r))"
}

for db in main usd_already adapter_drift v1_differs extra_version absent; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done
insert_v1() {
  local db="$1" roi_path="$2"
  psql_db "$db" -q -c "
    INSERT INTO arena.metric_source_contracts (
      source_id, contract_version, metric, field_path, provenance, methodology_version,
      metric_set_id, timeframes, value_unit, currencies, required_raw_roles,
      source_payload_scope, max_freshness, max_window_end_lag
    ) VALUES
      (13, '1', 'pnl', 'data.periodAccountStats[].realizedPnl', 'source_normalized', 'gmx-board-pnl@1',
       'gmx-board-roi-pnl@1', '{7,30,90}', 'currency', '{USDC}',
       '{source_payload,population_manifest}', 'population_snapshot', '6 hours', '5 minutes'),
      (13, '1', 'roi', '$roi_path', 'source_normalized', 'gmx-board-roi@1',
       'gmx-board-roi-pnl@1', '{7,30,90}', 'percent', '{USDC}',
       '{source_payload,population_manifest}', 'population_snapshot', '6 hours', '5 minutes')"
}
# gmx v1, verbatim the 20261118114212 values (v1_differs: a different ROI path).
for db in main usd_already adapter_drift extra_version absent; do
  insert_v1 "$db" 'data.periodAccountStats[].realizedPnl/maxCapital'
done
insert_v1 v1_differs 'data.periodAccountStats[].realizedPnl/netCapital'
assert_equal "before: gmx USDC v1, binance_futures v1" \
  "binance_futures:USDT:1|binance_web3_bsc:USD:1|gmx:USDC:1" "$(current_versions main)"
BINANCE_BEFORE="$(psql_db main -Atqc "SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c.id) FROM arena.metric_source_contracts AS c WHERE source_id IN (1, 2)")"
V1_BEFORE="$(psql_db main -Atqc "SELECT c::text || '|2' FROM arena.metric_source_contracts AS c WHERE source_id = 13 ORDER BY c.id" | paste -sd '|' -)"

# ── Apply ──

psql_db main -q -f "$TARGET"
echo "ok: migration applies"
assert_equal "after: gmx USD v2 only" \
  "binance_futures:USDT:1|binance_web3_bsc:USD:1|gmx:USD:2" "$(current_versions main)"
assert_equal "gmx status and serving_mode unchanged" "active|serving" \
  "$(psql_db main -Atqc "SELECT status || '|' || serving_mode FROM arena.sources WHERE slug = 'gmx'")"
assert_equal "v1 rows unchanged and retired by v2" "$V1_BEFORE" "$(psql_db main -Atqc "
  SELECT c::text || '|' || r.superseded_by_version
    FROM arena.metric_source_contracts AS c
    JOIN arena.metric_source_contract_retirements AS r
      ON r.source_id = c.source_id AND r.contract_version = c.contract_version
   WHERE c.source_id = 13 AND c.contract_version = '1' ORDER BY c.id" | paste -sd '|' -)"
assert_equal "other sources' contract rows unchanged" "$BINANCE_BEFORE" \
  "$(psql_db main -Atqc "SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c.id) FROM arena.metric_source_contracts AS c WHERE source_id IN (1, 2)")"

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
const contract = getRegisteredMetricSourceContract("gmx")!
console.log(JSON.stringify(contract.fields.map((f) => ({
  version: contract.version, metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: [...f.currencies].sort(),
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))))
')"
assert_equal "current gmx contract rows equal the lib/metric-trust.ts registry" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
WITH actual AS (
  SELECT pg_catalog.jsonb_build_object(
    'version', contract.contract_version, 'metric', contract.metric,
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
  WHERE contract.source_id = 13 AND contract.active AND NOT contract.allow_derived_population
    AND NOT EXISTS (
      SELECT 1 FROM arena.metric_source_contract_retirements AS retirement
       WHERE retirement.source_id = contract.source_id
         AND retirement.contract_version = contract.contract_version)
),
expected AS (SELECT pg_catalog.jsonb_array_elements(:'expected'::jsonb) AS item)
SELECT (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
SQL
)"

RESOLUTION_SQL="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { CURRENT_METRIC_CONTRACTS_SQL } from "./lib/ingest/serving/metric-trust-publish"
console.log(CURRENT_METRIC_CONTRACTS_SQL)
')"
resolve_contracts() {
  psql_db "$1" -Atq <<SQL | paste -sd '|' -
PREPARE current_contracts(smallint, smallint, text) AS
$RESOLUTION_SQL;
EXECUTE current_contracts($2, $3, '$4');
SQL
}
resolved_rows() {
  psql_db "$1" -Atq <<SQL
PREPARE current_contracts(smallint, smallint, text) AS
$RESOLUTION_SQL;
EXECUTE current_contracts($2, $3, '$4');
SQL
}
for timeframe in 7 30 90; do
  # Columns 2-4: contract_version | metric | field_path.
  assert_equal "worker resolution for gmx ${timeframe}D in USD is the two v2 fields" \
    "2|pnl|data.periodAccountStats[].realizedPnl,2|roi|data.periodAccountStats[].realizedPnl/maxCapital" \
    "$(resolved_rows main 13 "$timeframe" USD | cut -d'|' -f2-4 | sort | paste -sd ',' -)"
  assert_equal "worker resolution for gmx ${timeframe}D in USDC is empty" "" \
    "$(resolve_contracts main 13 "$timeframe" USDC)"
done
echo "ok: worker resolution SQL returns only the two v2 fields in USD for 7D/30D/90D"

# ── Refusals and skip ──

DIGEST="$(state_digest main)"
expect_file_failure "replay" main "gmx must use the gmx adapter in USDC before this migration; found gmx in USD" "$TARGET"
assert_equal "refused replay changes nothing" "$DIGEST" "$(state_digest main)"

refuse_unchanged() {
  local label="$1" db="$2" expected="$3"
  local before
  before="$(state_digest "$db")"
  expect_file_failure "$label" "$db" "$expected" "$TARGET"
  assert_equal "refused $label changes nothing" "$before" "$(state_digest "$db")"
}

psql_db usd_already -q -c "UPDATE arena.sources SET currency = 'USD' WHERE id = 13"
refuse_unchanged "source already in USD" usd_already "found gmx in USD"
psql_db adapter_drift -q -c "UPDATE arena.sources SET adapter_slug = 'gmx_v1' WHERE id = 13"
refuse_unchanged "adapter drift" adapter_drift "found gmx_v1 in USDC"
refuse_unchanged "v1 that differs from the reviewed rows" v1_differs \
  "gmx metric contract v1 differs from the reviewed 20261118114212 rows"
psql_db extra_version -q -c "
  INSERT INTO arena.metric_source_contracts (
    source_id, contract_version, metric, field_path, provenance, methodology_version,
    metric_set_id, timeframes, value_unit, currencies, required_raw_roles,
    source_payload_scope, max_freshness, max_window_end_lag, active
  ) VALUES (13, '3', 'pnl', 'data.periodAccountStats[].realizedPnl', 'source_normalized', 'gmx-board-pnl@1',
    'gmx-board-roi-pnl@1', '{7,30,90}', 'currency', '{USD}',
    '{source_payload,population_manifest}', 'population_snapshot', '6 hours', '5 minutes', false)"
refuse_unchanged "an existing other version" extra_version \
  "gmx already has a metric contract version other than 1"

psql_db absent -q -c "UPDATE arena.sources SET slug = 'gmx_renamed' WHERE id = 13"
psql_db absent -q -f "$TARGET" >/dev/null 2>&1
assert_equal "absent gmx is skipped" "binance_futures:USDT:1|binance_web3_bsc:USD:1|gmx_renamed:USDC:1" "$(current_versions absent)"

echo "gmx PnL currency USD contract v2 PostgreSQL 17 proof passed"
