#!/usr/bin/env bash
# PG17 proof for 20261215125251_source_capabilities_public_source.sql (#1291).
#
# Proves on a throwaway PostgreSQL 17 cluster, with the 20260804051000 body
# installed first:
#   - a body that is neither the reviewed one nor this migration's is refused
#     and left in place;
#   - after the migration every source carries publicSource = legacy_platform
#     when set (blank counts as unset), else the slug, and nothing else in the
#     output changed (the same JSON once publicSource is removed);
#   - owner, SECURITY DEFINER, STABLE, search_path and the anon grant hold;
#   - a replay is a no-op; the rollback restores the old body and output
#     byte for byte; a second rollback is a no-op; the migration re-applies.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
NAME=20261215125251_source_capabilities_public_source
MIGRATION="$ROOT_DIR/supabase/migrations/$NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$NAME.rollback.sql"
BASE="$ROOT_DIR/supabase/migrations/20260804051000_harden_serving_source_capabilities.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
OLD_SHA=8f2bff169655da533a5ee94135617bcfcaff2432c66c15b6647a1ff1274b786e
NEW_SHA=6186177769d19cc636971b5c9fd5efeff838503ae9d2b044404152deb225d694

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/capabilities-public-source-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((41000 + ($$ % 7000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  if ((code != 0)) && [[ -f "$LOG_FILE" ]]; then tail -40 "$LOG_FILE" >&2 || true; fi
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

psql_as() {
  local role="$1"
  shift
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}
scalar() { psql_as postgres -Atqc "$1"; }
assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}
body_sha() {
  scalar "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
           WHERE oid = to_regprocedure('public.arena_source_capabilities()')"
}
output() { psql_as anon -Atqc "SELECT public.arena_source_capabilities()::text"; }
statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated LOGIN NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

psql_as postgres -q >/dev/null <<'SQL'
CREATE SCHEMA arena;
CREATE TABLE arena.sources (
  id int PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active',
  serving_mode text NOT NULL DEFAULT 'serving',
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE arena.mv_source_capabilities (slug text PRIMARY KEY, cap jsonb NOT NULL);
INSERT INTO arena.sources (id, slug, meta) VALUES
  (1, 'btcc_futures', '{"legacy_platform": "btcc"}'),
  (2, 'mexc_futures', '{"legacy_platform": " mexc "}'),
  (3, 'okx_futures', '{}'),
  (4, 'gate_futures', '{"legacy_platform": "  "}'),
  (5, 'bitget_bots_futures', '{"legacy_platform": "bitget_bots_futures"}'),
  (8, 'sentinel_source', '{"legacy_platform": " null "}');
INSERT INTO arena.sources (id, slug, status, serving_mode) VALUES
  (6, 'retired_source', 'disabled', 'serving'),
  (7, 'shadow_source', 'active', 'shadow');
INSERT INTO arena.mv_source_capabilities
SELECT slug, jsonb_build_object(
  'timeframesNative', CASE WHEN slug = 'okx_futures' THEN '[90]' ELSE '[30]' END::jsonb,
  'timeframesDerived', '[7]'::jsonb, 'exchangeName', initcap(split_part(slug, '_', 1)))
FROM arena.sources;
GRANT USAGE ON SCHEMA arena TO anon;
SQL

# The reviewed base body, installed exactly as 20260804051000 does.
statement_of "$BASE" 'CREATE OR REPLACE FUNCTION public.arena_source_capabilities()' '$function$;' \
  | psql_as postgres -q
psql_as postgres -q <<'SQL'
REVOKE ALL ON FUNCTION public.arena_source_capabilities() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_source_capabilities() TO anon, authenticated, service_role;
SQL
assert_equal 'the base body is the reviewed one' "$OLD_SHA" "$(body_sha)"
BEFORE="$(output)"

# 1. A drifted body is refused and left in place.
statement_of "$BASE" 'CREATE OR REPLACE FUNCTION public.arena_source_capabilities()' '$function$;' \
  | sed "s/'servingMode'/'serving_mode'/" | psql_as postgres -q
DRIFTED="$(body_sha)"
if out="$(psql_as postgres -q -f "$MIGRATION" 2>&1)"; then echo 'a drifted body was accepted' >&2; exit 1; fi
grep -q "$DRIFTED" <<<"$out" || { echo "unexpected refusal: $out" >&2; exit 1; }
assert_equal 'a drifted body is refused and left in place' "$DRIFTED" "$(body_sha)"
statement_of "$BASE" 'CREATE OR REPLACE FUNCTION public.arena_source_capabilities()' '$function$;' \
  | psql_as postgres -q
assert_equal 'the reviewed body is back' "$OLD_SHA" "$(body_sha)"

# 2. Apply.
psql_as postgres -q -f "$MIGRATION"
assert_equal 'installed body' "$NEW_SHA" "$(body_sha)"
assert_equal 'publicSource per source (legacy name trimmed, blank and missing fall back to slug, the null sentinel has none)' \
  'bitget_bots_futures=bitget_bots_futures,btcc_futures=btcc,gate_futures=gate_futures,mexc_futures=mexc,okx_futures=okx_futures,sentinel_source=<null>' \
  "$(psql_as anon -Atqc "SELECT string_agg(key || '=' || COALESCE(value->>'publicSource', '<null>'), ',' ORDER BY key)
                          FROM jsonb_each(public.arena_source_capabilities())")"
assert_equal 'nothing else in the output changed' "$BEFORE" \
  "$(psql_as anon -Atqc "SELECT jsonb_object_agg(key, value - 'publicSource')::text
                          FROM jsonb_each(public.arena_source_capabilities())")"
assert_equal 'inactive and shadow sources stay out' '6' \
  "$(psql_as anon -Atqc "SELECT count(*) FROM jsonb_object_keys(public.arena_source_capabilities())")"
assert_equal 'owner, definer, stable, search_path, grants' 'postgres|t|s|{"search_path=pg_catalog, pg_temp"}|t|t|f' \
  "$(scalar "SELECT proowner::regrole, prosecdef, provolatile, proconfig,
                    has_function_privilege('anon', oid, 'EXECUTE'),
                    has_function_privilege('service_role', oid, 'EXECUTE'),
                    has_function_privilege('public', oid, 'EXECUTE')
             FROM pg_proc WHERE oid = to_regprocedure('public.arena_source_capabilities()')")"

# 3. Replay.
AFTER="$(output)"
psql_as postgres -q -f "$MIGRATION"
assert_equal 'a replay is a no-op' "$NEW_SHA:$AFTER" "$(body_sha):$(output)"

# 4. Rollback, twice, then re-apply.
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'rollback restores the reviewed body' "$OLD_SHA" "$(body_sha)"
assert_equal 'rollback restores the output byte for byte' "$BEFORE" "$(output)"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'a second rollback is a no-op' "$OLD_SHA:$BEFORE" "$(body_sha):$(output)"
psql_as postgres -q -f "$MIGRATION"
assert_equal 're-applied after the rollback' "$NEW_SHA:$AFTER" "$(body_sha):$(output)"

echo "source-capabilities-public-source.pg17: ok"
