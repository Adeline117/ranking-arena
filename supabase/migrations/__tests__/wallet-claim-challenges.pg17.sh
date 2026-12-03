#!/usr/bin/env bash

# PostgreSQL 17 proof for public.wallet_claim_challenges (#786): the table is
# created with RLS on, browser roles cannot read or write it, and the
# conditional UPDATE used by lib/services/wallet-verification.ts consumes a
# challenge exactly once (no replay, no other user, no expired row), with
# owner-only release and finalize.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261130182537_wallet_claim_challenges_table.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ "$($PG_BIN/psql --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This integration proof requires PostgreSQL 17" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d /tmp/wallet-claim-challenges-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT=$((56300 + RANDOM % 500))
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -200 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -d postgres "$@"
}

assert_query() {
  local expected="$1"
  local sql="$2"
  local label="$3"
  local actual
  actual="$(psql_cmd -Atqc "$sql")"
  if [[ "$actual" != "$expected" ]]; then
    echo "$label: expected '$expected', got '$actual'" >&2
    return 1
  fi
}

expect_sql_failure() {
  local sql="$1"
  local needle="$2"
  local label="$3"
  local failure_log="$TMP_ROOT/${label// /-}.log"
  if psql_cmd -c "$sql" >"$failure_log" 2>&1; then
    echo "Expected SQL failure: $label" >&2
    return 1
  fi
  if ! grep -Fq "$needle" "$failure_log"; then
    cat "$failure_log" >&2
    echo "Missing failure evidence '$needle': $label" >&2
    return 1
  fi
}

repeat_char() {
  local char="$1"
  local out=''
  for _ in $(seq 1 64); do out+="$char"; done
  printf '%s' "$out"
}

# One conditional UPDATE: the exact consumption predicate the service uses.
reserve_sql() {
  local nonce="$1" user_id="$2" token="$3"
  printf "WITH r AS (UPDATE public.wallet_claim_challenges SET consumed_at = now(), reservation_token = '%s' WHERE nonce = '%s' AND user_id = '%s' AND consumed_at IS NULL AND expires_at > now() RETURNING 1) SELECT count(*) FROM r" \
    "$token" "$nonce" "$user_id"
}

release_sql() {
  local nonce="$1" token="$2"
  printf "WITH r AS (UPDATE public.wallet_claim_challenges SET consumed_at = NULL, reservation_token = NULL WHERE nonce = '%s' AND reservation_token = '%s' RETURNING 1) SELECT count(*) FROM r" \
    "$nonce" "$token"
}

finalize_sql() {
  local nonce="$1" token="$2"
  printf "WITH r AS (UPDATE public.wallet_claim_challenges SET reservation_token = NULL WHERE nonce = '%s' AND reservation_token = '%s' AND consumed_at IS NOT NULL RETURNING 1) SELECT count(*) FROM r" \
    "$nonce" "$token"
}

as_service() {
  printf 'SET ROLE service_role; %s' "$1"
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

# Hosted Supabase roles: service_role bypasses RLS, browser roles do not, and
# default privileges hand every new public table to all three roles.
psql_cmd -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO anon, authenticated, service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
INSERT INTO auth.users (id) VALUES
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');
SQL

psql_cmd -q -f "$MIGRATION" >/dev/null
# A replay is a no-op.
psql_cmd -q -f "$MIGRATION" >/dev/null

assert_query 't' \
  "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.wallet_claim_challenges'::regclass" \
  'RLS enabled'
assert_query '0' \
  "SELECT count(*) FROM pg_policy WHERE polrelid = 'public.wallet_claim_challenges'::regclass" \
  'no RLS policy'
assert_query 'f|f|f|f|t|t' \
  "SELECT has_table_privilege('anon', 'public.wallet_claim_challenges', 'SELECT'),
          has_table_privilege('anon', 'public.wallet_claim_challenges', 'INSERT'),
          has_table_privilege('authenticated', 'public.wallet_claim_challenges', 'SELECT'),
          has_table_privilege('authenticated', 'public.wallet_claim_challenges', 'UPDATE'),
          has_table_privilege('service_role', 'public.wallet_claim_challenges', 'SELECT'),
          has_table_privilege('service_role', 'public.wallet_claim_challenges', 'UPDATE')" \
  'only service_role has table privileges'

NONCE_A="$(repeat_char a)"
NONCE_B="$(repeat_char b)"
NONCE_C="$(repeat_char c)"
NONCE_D="$(repeat_char d)"
USER_1='00000000-0000-0000-0000-000000000001'
USER_2='00000000-0000-0000-0000-000000000002'

psql_cmd -q <<SQL
SET ROLE service_role;
INSERT INTO public.wallet_claim_challenges
  (user_id, source, trader_key, nonce, domain, message, issued_at, expires_at)
VALUES
  ('$USER_1', 'gmx', '0xabc', '$NONCE_A', 'www.arenafi.org', 'm',
   now(), now() + interval '5 minutes'),
  ('$USER_1', 'gmx', '0xabc', '$NONCE_B', 'www.arenafi.org', 'm',
   now() - interval '6 minutes', now() - interval '1 minute');
SQL

expect_sql_failure \
  "SET ROLE anon; SELECT count(*) FROM public.wallet_claim_challenges" \
  'permission denied' 'anon read'
expect_sql_failure \
  "SET ROLE authenticated; SELECT count(*) FROM public.wallet_claim_challenges" \
  'permission denied' 'authenticated read'
expect_sql_failure \
  "$(as_service "INSERT INTO public.wallet_claim_challenges
     (user_id, source, trader_key, nonce, domain, message, issued_at, expires_at)
   VALUES ('$USER_1', 'gmx', '0xabc', '$NONCE_A', 'd', 'm', now(), now() + interval '1 minute')")" \
  'wallet_claim_challenges_nonce_key' 'duplicate nonce'
expect_sql_failure \
  "$(as_service "INSERT INTO public.wallet_claim_challenges
     (user_id, source, trader_key, nonce, domain, message, issued_at, expires_at)
   VALUES ('$USER_1', 'gmx', '0xabc', '$NONCE_C', 'd', 'm', now(), now() + interval '6 minutes')")" \
  'wallet_claim_challenges_ttl' 'ttl over five minutes'
expect_sql_failure \
  "$(as_service "INSERT INTO public.wallet_claim_challenges
     (user_id, source, trader_key, nonce, domain, message, issued_at, expires_at)
   VALUES ('$USER_1', 'gmx', '0xabc', 'not-a-nonce', 'd', 'm', now(), now() + interval '1 minute')")" \
  'wallet_claim_challenges_nonce_shape' 'nonce shape'

assert_query '0' "$(as_service "$(reserve_sql "$NONCE_A" "$USER_2" t-other)")" \
  'another user cannot consume'
assert_query '0' "$(as_service "$(reserve_sql "$NONCE_B" "$USER_1" t-expired)")" \
  'expired challenge cannot be consumed'
assert_query '1' "$(as_service "$(reserve_sql "$NONCE_A" "$USER_1" t-1)")" \
  'first consume succeeds'
assert_query '0' "$(as_service "$(reserve_sql "$NONCE_A" "$USER_1" t-2)")" \
  'replay is refused'

# Only the reservation owner may release; a release re-opens the challenge.
assert_query '0' "$(as_service "$(release_sql "$NONCE_A" t-2)")" 'non-owner release refused'
assert_query '1' "$(as_service "$(release_sql "$NONCE_A" t-1)")" 'owner release succeeds'
assert_query '1' "$(as_service "$(reserve_sql "$NONCE_A" "$USER_1" t-3)")" \
  'released challenge can be consumed again'

# Finalizing clears the token; afterwards neither release nor reuse is possible.
assert_query '1' "$(as_service "$(finalize_sql "$NONCE_A" t-3)")" 'owner finalize succeeds'
assert_query '0' "$(as_service "$(release_sql "$NONCE_A" t-3)")" 'release after finalize refused'
assert_query '0' "$(as_service "$(reserve_sql "$NONCE_A" "$USER_1" t-4)")" \
  'finalized challenge cannot be reused'

# Two sessions race on one fresh challenge: the second blocks on the row lock,
# re-checks consumed_at IS NULL after the first commits, and updates nothing.
psql_cmd -q -c "$(as_service "INSERT INTO public.wallet_claim_challenges
  (user_id, source, trader_key, nonce, domain, message, issued_at, expires_at)
  VALUES ('$USER_1', 'hyperliquid', '0xabc', '$NONCE_D', 'www.arenafi.org', 'm', now(), now() + interval '5 minutes')")"
psql_cmd -Atq >"$TMP_ROOT/race-a.out" <<SQL &
BEGIN;
SET LOCAL ROLE service_role;
$(reserve_sql "$NONCE_D" "$USER_1" race-a);
SELECT pg_sleep(1);
COMMIT;
SQL
RACE_A_PID=$!
sleep 0.3
RACE_B="$(psql_cmd -Atqc "$(as_service "$(reserve_sql "$NONCE_D" "$USER_1" race-b)")")"
wait "$RACE_A_PID"
RACE_A="$(grep -E '^[01]$' "$TMP_ROOT/race-a.out" | head -1)"
if [[ "$RACE_A$RACE_B" != '10' ]]; then
  echo "concurrent consume: expected exactly one winner (a=1, b=0), got a=$RACE_A b=$RACE_B" >&2
  exit 1
fi
assert_query 'race-a' \
  "SELECT reservation_token FROM public.wallet_claim_challenges WHERE nonce = '$NONCE_D'" \
  'race winner owns the reservation'

# Deleting the auth user cascades.
psql_cmd -q -c "DELETE FROM auth.users WHERE id = '$USER_1'"
assert_query '0' 'SELECT count(*) FROM public.wallet_claim_challenges' 'cascade on user delete'

echo 'wallet-claim-challenges PG17 proof passed'
