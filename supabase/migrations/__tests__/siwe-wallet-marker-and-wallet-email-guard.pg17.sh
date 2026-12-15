#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for 20261215021253 (#1255):
# - the siwe_wallet marker is backfilled only onto wallet-only accounts bound to
#   their own address (fixture shaped like production 2026-12-15: bound,
#   raw_app_meta_data = provider/providers only), idempotently;
# - the deferred guard lets GoTrue's admin createUser shape through (INSERT
#   without app_metadata, then UPDATE raw_app_meta_data in the same transaction)
#   and refuses ordinary sign-up / email change into the wallet.arena domain.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261215021253_siwe_wallet_marker_and_wallet_email_guard.sql"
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

TMP_ROOT="$(mktemp -d /tmp/siwe-wallet-guard-pg17.XXXXXX)"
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

A=0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=0xcccccccccccccccccccccccccccccccccccccccc
D=0xdddddddddddddddddddddddddddddddddddddddd
E=0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee

psql_cmd -q <<SQL
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email character varying(255),
  email_change character varying(255) DEFAULT '',
  encrypted_password character varying(255),
  raw_app_meta_data jsonb
);
CREATE TABLE public.user_profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  wallet_address text
);
INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES
  ('10000000-0000-4000-8000-000000000001', '$A@wallet.arena', '{"provider":"email","providers":["email"]}'),
  ('10000000-0000-4000-8000-000000000002', '$B@wallet.arena', '{"provider":"email","providers":["email"]}'),
  ('10000000-0000-4000-8000-000000000003', '$C@wallet.arena', '{"provider":"email","providers":["email"]}'),
  ('10000000-0000-4000-8000-000000000004', 'alice@example.com', '{"provider":"email","providers":["email"]}');
INSERT INTO public.user_profiles (id, email, wallet_address) VALUES
  -- bound to its own address (checksummed case in the profile)
  ('10000000-0000-4000-8000-000000000001', '$A@wallet.arena', '0xAaAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
  -- pre-registered squatter: not bound
  ('10000000-0000-4000-8000-000000000002', '$B@wallet.arena', NULL),
  -- bound to a different wallet
  ('10000000-0000-4000-8000-000000000003', '$C@wallet.arena', '$D'),
  ('10000000-0000-4000-8000-000000000004', 'alice@example.com', NULL);
SQL

psql_cmd -q -f "$MIGRATION"

expect() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$3', got '$2'" >&2
    exit 1
  fi
}
marker() {
  psql_cmd -Atqc "SELECT COALESCE(raw_app_meta_data ->> 'siwe_wallet', '<none>') FROM auth.users WHERE id = '$1'"
}
expect_refused() {
  local label="$1"
  shift
  if psql_cmd -q "$@" >/dev/null 2>"$TMP_ROOT/err"; then
    echo "$label: expected the wallet.arena guard to refuse, but it committed" >&2
    exit 1
  fi
  if ! grep -q 'reserved for wallet sign-in' "$TMP_ROOT/err"; then
    echo "$label: refused for an unexpected reason:" >&2
    cat "$TMP_ROOT/err" >&2
    exit 1
  fi
}

# 1. Backfill: only the account bound to its own address gets the marker, and
#    the existing provider/providers keys are kept.
expect "bound wallet account marked" "$(marker 10000000-0000-4000-8000-000000000001)" "$A"
expect "existing keys kept" \
  "$(psql_cmd -Atqc "SELECT raw_app_meta_data ->> 'provider' FROM auth.users WHERE id = '10000000-0000-4000-8000-000000000001'")" \
  "email"
expect "unbound squatter not marked" "$(marker 10000000-0000-4000-8000-000000000002)" "<none>"
expect "account bound elsewhere not marked" "$(marker 10000000-0000-4000-8000-000000000003)" "<none>"
expect "ordinary account untouched" "$(marker 10000000-0000-4000-8000-000000000004)" "<none>"

# 2. Idempotent re-apply changes nothing.
before="$(psql_cmd -Atqc "SELECT md5(string_agg(id::text || raw_app_meta_data::text, ',' ORDER BY id)) FROM auth.users")"
psql_cmd -q -f "$MIGRATION"
after="$(psql_cmd -Atqc "SELECT md5(string_agg(id::text || raw_app_meta_data::text, ',' ORDER BY id)) FROM auth.users")"
expect "idempotent re-apply" "$after" "$before"
expect "single guard trigger" \
  "$(psql_cmd -Atqc "SELECT count(*) FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND tgname = 'guard_wallet_arena_email' AND tgdeferrable AND tginitdeferred")" \
  "1"

# 3. GoTrue admin createUser shape: INSERT with provider/providers only, then
#    UPDATE raw_app_meta_data in the same transaction -> committed.
psql_cmd -q <<SQL
BEGIN;
INSERT INTO auth.users (id, email, raw_app_meta_data)
VALUES ('20000000-0000-4000-8000-000000000001', '$E@wallet.arena', '{"provider":"email","providers":["email"]}');
UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{"siwe_wallet":"$E"}'
WHERE id = '20000000-0000-4000-8000-000000000001';
COMMIT;
SQL
expect "admin create committed" "$(marker 20000000-0000-4000-8000-000000000001)" "$E"

# 4. Ordinary sign-up of an address-shaped email (no marker) is refused at
#    commit, and leaves no row behind.
expect_refused "sign-up without marker" -c \
  "INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES ('20000000-0000-4000-8000-000000000002', '$D@wallet.arena', '{\"provider\":\"email\",\"providers\":[\"email\"]}')"
expect "refused sign-up left no row" \
  "$(psql_cmd -Atqc "SELECT count(*) FROM auth.users WHERE id = '20000000-0000-4000-8000-000000000002'")" "0"

# 5. A marker for another address, a non-address local part, or mixed case
#    outside the exact shape are all refused.
expect_refused "marker for another address" <<SQL
BEGIN;
INSERT INTO auth.users (id, email, raw_app_meta_data)
VALUES ('20000000-0000-4000-8000-000000000003', '$D@wallet.arena', '{"siwe_wallet":"$E"}');
COMMIT;
SQL
expect_refused "non-address wallet.arena email" -c \
  "INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES ('20000000-0000-4000-8000-000000000004', 'Admin@WALLET.ARENA', '{\"siwe_wallet\":\"admin\"}')"

# 6. Email change into the domain: confirmed change and pending email_change.
expect_refused "confirmed email change" -c \
  "UPDATE auth.users SET email = '$D@wallet.arena' WHERE id = '10000000-0000-4000-8000-000000000004'"
expect_refused "pending email change" -c \
  "UPDATE auth.users SET email_change = '$D@wallet.arena' WHERE id = '10000000-0000-4000-8000-000000000004'"
expect "ordinary account email unchanged" \
  "$(psql_cmd -Atqc "SELECT email || '|' || email_change FROM auth.users WHERE id = '10000000-0000-4000-8000-000000000004'")" \
  "alice@example.com|"

# 7. Ordinary traffic still works: a normal sign-up and email change, and
#    unrelated or same-value updates to legacy unmarked wallet rows.
psql_cmd -q -c "INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES ('20000000-0000-4000-8000-000000000005', 'bob@example.com', '{}')"
psql_cmd -q -c "UPDATE auth.users SET email = 'alice2@example.com', email_change = '' WHERE id = '10000000-0000-4000-8000-000000000004'"
psql_cmd -q -c "UPDATE auth.users SET encrypted_password = 'x' WHERE id = '10000000-0000-4000-8000-000000000002'"
psql_cmd -q -c "UPDATE auth.users SET email = email, email_change = email_change WHERE id = '10000000-0000-4000-8000-000000000002'"
# The legacy squatter can still move OUT of the domain.
psql_cmd -q -c "UPDATE auth.users SET email = 'squatter@example.com' WHERE id = '10000000-0000-4000-8000-000000000002'"

# 8. Preflight refuses a marker that names another address.
psql_cmd -q -c "ALTER TABLE auth.users DISABLE TRIGGER guard_wallet_arena_email"
psql_cmd -q -c "UPDATE auth.users SET raw_app_meta_data = raw_app_meta_data || '{\"siwe_wallet\":\"$B\"}' WHERE id = '10000000-0000-4000-8000-000000000003'"
psql_cmd -q -c "ALTER TABLE auth.users ENABLE TRIGGER guard_wallet_arena_email"
if psql_cmd -q -f "$MIGRATION" >/dev/null 2>"$TMP_ROOT/err"; then
  echo "preflight: expected refusal on a mismatched marker" >&2
  exit 1
fi
grep -q 'siwe_wallet marker for another address' "$TMP_ROOT/err"

# 9. Rollback drops the guard (twice is a no-op) and keeps the markers.
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261215021253_siwe_wallet_marker_and_wallet_email_guard.rollback.sql"
psql_cmd -q -f "$ROLLBACK"
psql_cmd -q -f "$ROLLBACK" 2>/dev/null
expect "guard function dropped" \
  "$(psql_cmd -Atqc "SELECT count(*) FROM pg_proc WHERE proname = 'guard_wallet_arena_email'")" "0"
psql_cmd -q -c "INSERT INTO auth.users (id, email) VALUES ('20000000-0000-4000-8000-000000000006', '$D@wallet.arena')"
expect "markers kept after rollback" "$(marker 10000000-0000-4000-8000-000000000001)" "$A"

echo "siwe wallet marker and wallet.arena guard PostgreSQL 17 proof passed"
