#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for 20261215021901 (#1255 High 2): SIWE nonces
# are issued server-side, consumed exactly once (DELETE ... RETURNING), refused
# after expiry, swept when expired, and invisible to anon/authenticated even
# under Supabase-style default privileges.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261215021901_siwe_nonces_server_single_use.sql"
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

TMP_ROOT="$(mktemp -d /tmp/siwe-nonces-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -160 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -d postgres "$@"
}

"$PG_BIN/initdb" \
  -D "$DATA_DIR" \
  --auth-local=trust \
  --auth-host=trust \
  --encoding=UTF8 \
  --no-locale >/dev/null
"$PG_BIN/pg_ctl" \
  -D "$DATA_DIR" \
  -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" \
  -w start >/dev/null

psql_cmd -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
-- Supabase grants every new public table and function to the API roles by
-- default; the migration must take those grants back.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
SQL

psql_cmd -q -f "$MIGRATION"
psql_cmd -q -f "$MIGRATION" 2>/dev/null

expect() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$3', got '$2'" >&2
    exit 1
  fi
}
as_role() {
  local role="$1"
  shift
  psql_cmd -Atq -c "SET ROLE $role" -c "$*"
}
expect_denied() {
  local label="$1" role="$2"
  shift 2
  if as_role "$role" "$*" >/dev/null 2>"$TMP_ROOT/err"; then
    echo "$label: expected permission denied for $role" >&2
    exit 1
  fi
  grep -q 'permission denied' "$TMP_ROOT/err"
}

N1=$(printf 'a%.0s' {1..64})
N2=$(printf 'b%.0s' {1..64})
N3=$(printf 'c%.0s' {1..64})
N4=$(printf 'd%.0s' {1..64})

# 1. Issue then consume once: first consume true, replay false.
as_role service_role "SELECT public.issue_siwe_nonce('$N1')" >/dev/null
expect "first consume" "$(as_role service_role "SELECT public.consume_siwe_nonce('$N1')")" "t"
expect "replayed consume" "$(as_role service_role "SELECT public.consume_siwe_nonce('$N1')")" "f"
expect "never-issued nonce" "$(as_role service_role "SELECT public.consume_siwe_nonce('$N4')")" "f"

# 2. Expired nonce is refused and removed.
as_role service_role "SELECT public.issue_siwe_nonce('$N2')" >/dev/null
psql_cmd -q -c "UPDATE public.siwe_nonces SET created_at = now() - interval '10 minutes', expires_at = now() - interval '5 minutes' WHERE nonce = '$N2'"
expect "expired consume" "$(as_role service_role "SELECT public.consume_siwe_nonce('$N2')")" "f"
expect "expired row removed" "$(psql_cmd -Atqc "SELECT count(*) FROM public.siwe_nonces WHERE nonce = '$N2'")" "0"

# 3. Issuing sweeps other expired rows; live rows stay.
psql_cmd -q -c "INSERT INTO public.siwe_nonces (nonce, created_at, expires_at) VALUES ('$N3', now() - interval '10 minutes', now() - interval '6 minutes')"
as_role service_role "SELECT public.issue_siwe_nonce('$N4')" >/dev/null
expect "issue sweeps expired" "$(psql_cmd -Atqc "SELECT string_agg(left(nonce, 1), ',' ORDER BY nonce) FROM public.siwe_nonces")" "d"

# 4. Shape: malformed nonce, duplicate nonce and a lifetime over five minutes are refused.
if as_role service_role "SELECT public.issue_siwe_nonce('not-hex')" >/dev/null 2>&1; then
  echo "malformed nonce accepted" >&2; exit 1
fi
if as_role service_role "SELECT public.issue_siwe_nonce('$N4')" >/dev/null 2>&1; then
  echo "duplicate nonce accepted" >&2; exit 1
fi
if psql_cmd -q -c "INSERT INTO public.siwe_nonces (nonce, expires_at) VALUES ('$N1', now() + interval '1 hour')" >/dev/null 2>&1; then
  echo "over-long lifetime accepted" >&2; exit 1
fi

# 5. API roles have no access at all, despite default privileges.
for role in anon authenticated; do
  expect_denied "$role select" "$role" "SELECT count(*) FROM public.siwe_nonces"
  expect_denied "$role insert" "$role" "INSERT INTO public.siwe_nonces (nonce) VALUES ('$N1')"
  expect_denied "$role delete" "$role" "DELETE FROM public.siwe_nonces"
  expect_denied "$role issue" "$role" "SELECT public.issue_siwe_nonce('$N1')"
  expect_denied "$role consume" "$role" "SELECT public.consume_siwe_nonce('$N4')"
done
expect "RLS enabled" "$(psql_cmd -Atqc "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.siwe_nonces'::regclass")" "t"
expect "live nonce survived the API-role attempts" "$(psql_cmd -Atqc "SELECT count(*) FROM public.siwe_nonces WHERE nonce = '$N4'")" "1"

# 6. Concurrent consumers: exactly one wins.
as_role service_role "SELECT public.issue_siwe_nonce('$N1')" >/dev/null
( as_role service_role "SELECT public.consume_siwe_nonce('$N1')" >"$TMP_ROOT/c1" ) &
( as_role service_role "SELECT public.consume_siwe_nonce('$N1')" >"$TMP_ROOT/c2" ) &
wait
expect "exactly one concurrent winner" "$(sort "$TMP_ROOT/c1" "$TMP_ROOT/c2" | tr '\n' ' ')" "f t "

# 7. Preflight refuses a pre-existing table of another shape.
psql_cmd -q -c "DROP TABLE public.siwe_nonces CASCADE; CREATE TABLE public.siwe_nonces (nonce text PRIMARY KEY)"
if psql_cmd -q -f "$MIGRATION" >/dev/null 2>"$TMP_ROOT/err"; then
  echo "preflight: expected refusal on an unexpected table shape" >&2
  exit 1
fi
grep -q 'unexpected shape' "$TMP_ROOT/err"

# 8. Rollback removes everything and a second run is a no-op.
psql_cmd -q -c "DROP TABLE public.siwe_nonces CASCADE"
psql_cmd -q -f "$MIGRATION"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261215021901_siwe_nonces_server_single_use.rollback.sql"
psql_cmd -q -f "$ROLLBACK"
psql_cmd -q -f "$ROLLBACK" 2>/dev/null
expect "rollback removed table and functions" \
  "$(psql_cmd -Atqc "SELECT (to_regclass('public.siwe_nonces') IS NULL)::text || (SELECT count(*) FROM pg_proc WHERE proname IN ('issue_siwe_nonce', 'consume_siwe_nonce'))")" \
  "true0"

echo "SIWE nonce single-use PostgreSQL 17 proof passed"
