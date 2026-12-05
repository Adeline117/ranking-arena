#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204181455_raw_orphan_scan_c_collation (#947):
#   1. Behaviour: the whole 20261118134316 census/orphan proof passes again
#      with the new body applied on top (same counts, cursor, enqueue rules,
#      grants, timeout handling).
#   2. Plan: in a database whose default collation is not "C" (as production,
#      en_US.UTF-8) and whose storage.objects name index is COLLATE "C" (as the
#      Supabase storage schema), the old body walks the bucket with a seq scan
#      and the new body uses the index. Checked on the function's own nested
#      statement through auto_explain, not on a copied query.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BASE="$ROOT_DIR/supabase/migrations/20261118134316_raw_retention_backlog_census.sql"
FIX="$ROOT_DIR/supabase/migrations/20261204181455_raw_orphan_scan_c_collation.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

RAW_ORPHAN_SCAN_FOLLOWUP="$FIX" PG17_BIN="$PG_BIN" \
  bash "$ROOT_DIR/supabase/migrations/__tests__/raw-retention-backlog-census.pg17.sh" >/dev/null
echo "behaviour: 20261118134316 proof passes with the #947 body"

TMP_ROOT="$(mktemp -d /tmp/raw-orphan-collation-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
PORT="${PGPORT_OVERRIDE:-$((53000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

export PGOPTIONS='-c client_min_messages=warning -c statement_timeout=60s'
psql_db() { "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"; }

# Builtin C.UTF-8 needs no OS locale, and like en_US.UTF-8 it is a different
# collation from "C": an index declared COLLATE "C" cannot serve it.
"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 \
  --locale-provider=builtin --builtin-locale=C.UTF-8 >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$TMP_ROOT/postgres.log" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA arena;
CREATE SCHEMA storage;
-- Supabase shape: name has the database default collation, the indexes are "C".
CREATE TABLE storage.objects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket_id text NOT NULL, name text NOT NULL,
  created_at timestamptz NOT NULL, metadata jsonb
);
CREATE INDEX idx_objects_bucket_id_name ON storage.objects (bucket_id, name COLLATE "C");
CREATE TABLE arena.raw_objects (
  id bigint PRIMARY KEY, storage_path text NOT NULL UNIQUE, bytes int NOT NULL,
  quarantined boolean NOT NULL DEFAULT false, fetched_at timestamptz NOT NULL
);
CREATE TABLE arena.raw_object_gc_queue (
  raw_object_id bigint NOT NULL UNIQUE, storage_path text PRIMARY KEY,
  content_hash text NOT NULL, attempts integer NOT NULL DEFAULT 0
);
CREATE TABLE arena.leaderboard_snapshots (id bigint PRIMARY KEY, raw_object_id bigint);
CREATE TABLE arena.metric_trust_runs (
  source_run_id text PRIMARY KEY, population_raw_object_id bigint, manifest_raw_object_id bigint
);
CREATE TABLE arena.metric_trust_artifacts (observation_id bigint, raw_object_id bigint);
INSERT INTO storage.objects (bucket_id, name, created_at, metadata)
SELECT 'raw-snapshots', 'p/' || lpad(g::text, 7, '0') || '.json.gz',
       now() - interval '40 days', '{"size": 10}'
  FROM generate_series(1, 200000) AS g;
ANALYZE storage.objects;
SQL

plan_of_scan() {
  : > "$TMP_ROOT/postgres.log"
  psql_db -q <<'SQL' >/dev/null
LOAD 'auto_explain';
SET auto_explain.log_min_duration = 0;
SET auto_explain.log_nested_statements = on;
SET auto_explain.log_level = 'log';
SET statement_timeout = '60s';
UPDATE arena.raw_retention_settings SET orphan_scan_after = '' WHERE singleton;
SELECT arena.scan_raw_storage_orphans(5000, 30, false);
SQL
  # The nested page query is the one that reads storage.objects.
  grep -E "on objects|using idx_objects_bucket_id_name" "$TMP_ROOT/postgres.log" || true
}

psql_db -q -f "$BASE" >/dev/null
before="$(plan_of_scan)"
[[ "$before" == *"Seq Scan on objects"* ]] \
  || { echo "old body: expected a seq scan over storage.objects, got: $before" >&2; exit 1; }
echo "plan before: seq scan over the bucket (the production timeout)"

psql_db -q -f "$FIX" >/dev/null
after="$(plan_of_scan)"
[[ "$after" == *"using idx_objects_bucket_id_name"* && "$after" != *"Seq Scan on objects"* ]] \
  || { echo "new body: expected idx_objects_bucket_id_name, got: $after" >&2; exit 1; }
echo "plan after: index scan on idx_objects_bucket_id_name"

[[ "$(psql_db -Atqc "SELECT orphan_scan_after FROM arena.raw_retention_settings")" == "p/0005000.json.gz" ]] \
  || { echo "cursor did not advance to the 5,000th name in C order" >&2; exit 1; }
[[ "$(psql_db -Atqc "SELECT has_function_privilege('service_role', 'arena.scan_raw_storage_orphans(integer,integer,boolean)', 'EXECUTE')::text || has_function_privilege('anon', 'arena.scan_raw_storage_orphans(integer,integer,boolean)', 'EXECUTE')::text")" == "truefalse" ]] \
  || { echo "grants drifted" >&2; exit 1; }

echo "raw orphan scan C collation PostgreSQL 17 proof passed"
