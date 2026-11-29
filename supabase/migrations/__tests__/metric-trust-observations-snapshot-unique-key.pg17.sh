#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for
# 20261128173314_metric_trust_observations_snapshot_unique_key.sql and its
# prebuild and rollback. It owns an isolated temporary cluster and never
# connects to a developer or remote DB.
#
# The table and its indexes come from the real migrations (20260721120000,
# 20261113105605 entry, 20261118135918 source_run), with 20261127201511
# (applied in production) on top, so the table starts in its production shape.
#
# Proves:
#   1. without the prebuild the migration refuses and changes nothing;
#   2. the prebuild (autocommit, CONCURRENTLY) builds the new unique index;
#      the migration then makes it the unique key and drops the old one: the
#      constraints are exactly the primary key and the new key, the five
#      indexes have their definitions, every row is unchanged, and a duplicate
#      (contract, trader, snapshot) is still refused with 23505;
#   3. a replay is a no-op;
#   4. a prebuilt index with another definition is refused and nothing changes;
#   5. while a publication holds the table it gives up after lock_timeout
#      (3 s) and changes nothing; a retry succeeds;
#   6. the rollback restores the old key exactly, a second run is a no-op,
#      and prebuild plus migration apply again.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
LOOKUP_DROP="$MIGRATIONS/20261127201511_metric_trust_observations_drop_lookup_index.sql"
TARGET="$MIGRATIONS/20261128173314_metric_trust_observations_snapshot_unique_key.sql"
PREBUILD="$ROOT_DIR/scripts/maintenance/prebuilds/20261128173314_metric_trust_observations_snapshot_unique_key.prebuild.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261128173314_metric_trust_observations_snapshot_unique_key.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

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

TMP_ROOT="$(mktemp -d /tmp/mto-snapshot-unique-key-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((46000 + ($$ % 5000)))}"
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

# Every fixture object and migration runs as the non-superuser postgres role.
psql_db() {
  local db="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d "$db" "$@"
}

psql_admin() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d postgres "$@"
}

clone_db() {
  psql_admin -qc "CREATE DATABASE $2 TEMPLATE $1 OWNER postgres;"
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
"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL
if [[ "$(psql_db postgres -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# Base tables as the 20260610/20260721 foundations shape them; the bitget rows
# are the 20260610223356 seed rows (adapter, windows, currency, page_size).
psql_db postgres -q <<'SQL'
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
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USDT', 'onchain', 'local', '{7,30,90}', 24),
  (3, 'bitget_futures', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (4, 'bitget_spot', 'bitget', 'active', 'serving', 'USDT', 'spot', 'local', '{7,30,90}', 30),
  (5, 'bitget_cfd', 'bitget', 'active', 'serving', 'USDT', 'cfd', 'local', '{7,30,90}', 30);
GRANT USAGE ON SCHEMA arena TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;
SQL

psql_db postgres -q -f "$MIGRATIONS/20260721120000_metric_trust_shadow_gate.sql" >/dev/null
# The two later indexes, verbatim from 20261113105605 and 20261118135918.
psql_db postgres -q <<'SQL'
CREATE INDEX IF NOT EXISTS idx_arena_metric_trust_observations_entry
  ON arena.metric_trust_observations (snapshot_id, trader_id, snapshot_scraped_at);
CREATE INDEX IF NOT EXISTS idx_arena_metric_trust_observations_source_run
  ON arena.metric_trust_observations (source_run_id, id);
SQL

psql_db postgres -q -f "$LOOKUP_DROP"

# Two contracts, three traders, two snapshots with their runs and entries;
# rows go in with triggers and foreign keys off (session_replication_role is
# a superuser setting), since only the keys are under test.
psql_admin -q <<'SQL'
\connect postgres
SET session_replication_role = replica;
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES (10, 1, 't10'), (11, 1, 't11'), (12, 1, 't12');
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
VALUES (100, 1, 30, timestamptz '2026-11-28 10:00+00', 3, true), (101, 1, 30, timestamptz '2026-11-28 15:00+00', 3, true);
INSERT INTO arena.metric_trust_observations (
  contract_id, trader_id, source_id, snapshot_id, snapshot_scraped_at, source_run_id,
  source_contract_version, timeframe, metric, field_path, provenance, methodology_version,
  value, value_unit, currency, source_as_of, valid_until, window_start, window_end, quality,
  history_state, price_state, cost_basis_state, population_state, window_state, unit_state,
  freshness_state)
SELECT c.id, t.id, 1, s.id, s.scraped_at, pg_catalog.repeat('b', 64), '1', 30, c.metric, c.field_path,
       c.provenance, c.methodology_version, 1, c.value_unit, 'USDT', s.scraped_at, s.scraped_at + interval '5 hours',
       s.scraped_at - interval '30 days', s.scraped_at, 'complete', 'source_owned', 'source_owned', 'source_owned',
       'verified', 'verified', 'verified', 'verified'
  FROM (SELECT * FROM arena.metric_source_contracts WHERE source_id = 1 ORDER BY id LIMIT 2) AS c
 CROSS JOIN (VALUES (10), (11), (12)) AS t(id)
 CROSS JOIN arena.leaderboard_snapshots AS s;
SQL

constraints() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.string_agg(c.conname || '=' || pg_catalog.pg_get_constraintdef(c.oid), ';' ORDER BY c.conname)
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'arena.metric_trust_observations'::regclass AND c.contype IN ('p', 'u', 'x')"
}
indexes() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.string_agg(c.relname || '|' || i.indisvalid::text || '|' || pg_catalog.pg_get_indexdef(c.oid), E'\n' ORDER BY c.relname)
      FROM pg_catalog.pg_index AS i JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'arena.metric_trust_observations'::regclass"
}
rows() { psql_db "$1" -Atqc "SELECT pg_catalog.md5(pg_catalog.string_agg(o::text, ',' ORDER BY o.id)) FROM arena.metric_trust_observations AS o"; }
# A second observation for an existing (contract, trader, snapshot): must be refused.
duplicate_error() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d "$1" -q -v VERBOSITY=verbose <<'SQL' 2>&1 || true
SET session_replication_role = replica;
INSERT INTO arena.metric_trust_observations (
  contract_id, trader_id, source_id, snapshot_id, snapshot_scraped_at, source_run_id,
  source_contract_version, timeframe, metric, field_path, provenance, methodology_version,
  value, value_unit, currency, source_as_of, valid_until, window_start, window_end, quality,
  history_state, price_state, cost_basis_state, population_state, window_state, unit_state,
  freshness_state)
SELECT contract_id, trader_id, source_id, snapshot_id, snapshot_scraped_at, source_run_id,
       source_contract_version, timeframe, metric, field_path, provenance, methodology_version,
       value, value_unit, currency, source_as_of, valid_until, window_start, window_end, quality,
       history_state, price_state, cost_basis_state, population_state, window_state, unit_state,
       freshness_state
  FROM arena.metric_trust_observations ORDER BY id LIMIT 1;
SQL
}

OLD_CONSTRAINTS='metric_trust_observations_contract_id_trader_id_snapshot_id_key=UNIQUE (contract_id, trader_id, snapshot_id);metric_trust_observations_pkey=PRIMARY KEY (id)'
NEW_CONSTRAINTS='metric_trust_observations_pkey=PRIMARY KEY (id);metric_trust_observations_snapshot_trader_contract_key=UNIQUE (snapshot_id, trader_id, contract_id)'
assert_equal "the fixture starts with the production keys" "$OLD_CONSTRAINTS" "$(constraints postgres)"
assert_equal "the fixture has 12 observations (2 contracts x 3 traders x 2 snapshots)" "12" "$(psql_db postgres -Atqc 'SELECT count(*) FROM arena.metric_trust_observations')"
BEFORE_INDEXES="$(indexes postgres)"
ROWS="$(rows postgres)"
duplicate_error postgres | grep -q 'metric_trust_observations_contract_id_trader_id_snapshot_id_key' \
  || { echo "FAIL: the old key does not refuse a duplicate" >&2; exit 1; }
echo "ok: before the swap a duplicate is refused by the old key"

for db in main changed locked rolled; do clone_db postgres "$db"; done

# ── 1 ──
if psql_db main -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: the migration ran without the prebuild" >&2; exit 1
fi
grep -q "run scripts/maintenance/prebuilds/20261128173314" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
assert_equal "without the prebuild the migration refuses and changes nothing" "$OLD_CONSTRAINTS|$BEFORE_INDEXES" "$(constraints main)|$(indexes main)"

# ── 2, 3 ──
psql_db main -q -f "$PREBUILD"
psql_db main -q -f "$TARGET"
assert_equal "the new key is the unique constraint and the old one is gone" "$NEW_CONSTRAINTS" "$(constraints main)"
AFTER_INDEXES="$(indexes main)"
EXPECTED_INDEXES="$( { grep -v '^metric_trust_observations_contract_id_trader_id_snapshot_id_key|' <<<"$BEFORE_INDEXES"
  echo 'metric_trust_observations_snapshot_trader_contract_key|true|CREATE UNIQUE INDEX metric_trust_observations_snapshot_trader_contract_key ON arena.metric_trust_observations USING btree (snapshot_id, trader_id, contract_id)'; } | LC_ALL=C sort)"
assert_equal "the five indexes are the primary key, the new key, entry, source_run and run" \
  "$EXPECTED_INDEXES" "$(LC_ALL=C sort <<<"$AFTER_INDEXES")"
[[ "$(wc -l <<<"$AFTER_INDEXES" | tr -d ' ')" == "5" ]] || { echo "FAIL: not five indexes" >&2; exit 1; }
for kept in metric_trust_observations_pkey idx_arena_metric_trust_observations_entry idx_arena_metric_trust_observations_source_run idx_arena_metric_trust_observations_run; do
  assert_equal "$kept is unchanged" "$(grep "^$kept|" <<<"$BEFORE_INDEXES")" "$(grep "^$kept|" <<<"$AFTER_INDEXES")"
done
assert_equal "every row is unchanged" "$ROWS" "$(rows main)"
duplicate_error main | grep -q 'metric_trust_observations_snapshot_trader_contract_key' \
  || { echo "FAIL: the new key does not refuse a duplicate" >&2; exit 1; }
duplicate_error main | grep -q '23505' || { echo "FAIL: duplicate not refused with 23505" >&2; exit 1; }
echo "ok: after the swap a duplicate is refused by the new key (23505)"
psql_db main -q -f "$TARGET"
assert_equal "a replay changes nothing" "$NEW_CONSTRAINTS|$AFTER_INDEXES" "$(constraints main)|$(indexes main)"

# ── 4 ──
psql_db changed -q -c "CREATE UNIQUE INDEX metric_trust_observations_snapshot_trader_contract_key ON arena.metric_trust_observations (snapshot_id, contract_id, trader_id);"
CHANGED_INDEXES="$(indexes changed)"
if psql_db changed -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a prebuilt index with another definition was accepted" >&2; exit 1
fi
grep -q "is not the valid prebuilt unique index" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
assert_equal "a prebuilt index with another definition is refused and nothing changes" \
  "$OLD_CONSTRAINTS|$CHANGED_INDEXES" "$(constraints changed)|$(indexes changed)"

# ── 5 ──
psql_db locked -q -f "$PREBUILD"
LOCKED_INDEXES="$(indexes locked)"
psql_db locked -q -c "BEGIN; LOCK TABLE arena.metric_trust_observations IN ROW EXCLUSIVE MODE; SELECT pg_catalog.pg_sleep(8); COMMIT;" >/dev/null &
HOLDER=$!
sleep 1
started=$(date +%s)
if psql_db locked -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: the migration did not wait for the lock" >&2; exit 1
fi
elapsed=$(( $(date +%s) - started ))
grep -q "lock timeout" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
(( elapsed <= 5 )) || { echo "FAIL: gave up only after ${elapsed}s" >&2; exit 1; }
assert_equal "a held table makes the migration give up after lock_timeout and change nothing" \
  "$OLD_CONSTRAINTS|$LOCKED_INDEXES" "$(constraints locked)|$(indexes locked)"
wait "$HOLDER"
psql_db locked -q -f "$TARGET"
assert_equal "a retry after the publication succeeds" "$NEW_CONSTRAINTS" "$(constraints locked)"

# ── 6 ──
psql_db rolled -q -f "$PREBUILD"
psql_db rolled -q -f "$TARGET"
psql_db rolled -q -f "$ROLLBACK"
assert_equal "the rollback restores exactly the old keys and indexes" "$OLD_CONSTRAINTS|$BEFORE_INDEXES" "$(constraints rolled)|$(indexes rolled)"
assert_equal "the rollback keeps every row" "$ROWS" "$(rows rolled)"
psql_db rolled -q -f "$ROLLBACK"
assert_equal "a second rollback run changes nothing" "$OLD_CONSTRAINTS|$BEFORE_INDEXES" "$(constraints rolled)|$(indexes rolled)"
psql_db rolled -q -f "$PREBUILD"
psql_db rolled -q -f "$TARGET"
assert_equal "prebuild and migration apply again after the rollback" "$NEW_CONSTRAINTS" "$(constraints rolled)"

echo "metric_trust_observations snapshot unique key PostgreSQL 17 proof passed"
