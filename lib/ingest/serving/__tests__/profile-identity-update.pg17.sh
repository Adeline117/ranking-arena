#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for PROFILE_IDENTITY_UPDATE_SQL
# (lib/ingest/serving/profile-identity-sql.ts), the identity refresh of a
# profile crawl. It owns an isolated temporary cluster and never connects to
# a developer or remote DB. arena.traders comes verbatim from
# 20260610223752; the statement is executed exactly as the module exports it.
#
# Proves:
#   1. a changed nickname or avatar is written (and last_seen_at moves); a
#      NULL keeps the stored value; an unchanged identity writes nothing;
#   2. while another transaction holds the trader's row (a board publication
#      upserting it), an unchanged identity returns at once instead of
#      waiting, and the previous statement waited;
#   3. a changed identity still waits for that row and is applied after the
#      holder commits (no update is lost).

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
SQL_MODULE="$ROOT_DIR/lib/ingest/serving/profile-identity-sql.ts"
IDENTITY_MIGRATION="$ROOT_DIR/supabase/migrations/20260610223752_arena_identity_and_cache.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/profile-identity-update-pg17.XXXXXX)"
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
  if (( exit_code != 0 )) && [[ -f "$LOG_FILE" ]]; then
    tail -80 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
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

"$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

UPDATE_SQL="$(node -e '
const s = require("fs").readFileSync(process.argv[1], "utf8")
const m = s.match(/PROFILE_IDENTITY_UPDATE_SQL = `([\s\S]*?)`\s*$/)
if (!m) { console.error("PROFILE_IDENTITY_UPDATE_SQL not found"); process.exit(1) }
process.stdout.write(m[1])
' "$SQL_MODULE")"
# The statement this replaces (lib/ingest/serving/publish.ts before 2026-11-29).
OLD_SQL='UPDATE arena.traders SET
           nickname = COALESCE($2, nickname),
           avatar_url_origin = COALESCE($3, avatar_url_origin),
           last_seen_at = now()
         WHERE id = $1'

TRADERS_DDL="$(awk 'index($0, "CREATE TABLE arena.traders (") == 1 { on = 1 } on { print } on && /^\);/ { exit }' "$IDENTITY_MIGRATION")"
[[ -n "$TRADERS_DDL" ]] || { echo "arena.traders DDL not found" >&2; exit 1; }
psql_cmd <<SQL
CREATE SCHEMA arena;
CREATE TABLE arena.sources (id smallint PRIMARY KEY);
$TRADERS_DDL
INSERT INTO arena.sources VALUES (1);
INSERT INTO arena.traders (source_id, exchange_trader_id, nickname, avatar_url_origin, last_seen_at)
VALUES (1, 'a', 'Alice', 'https://img/a.png', timestamptz '2026-11-28 00:00:00+00');
SQL

# run SQL id nickname avatar [extra settings]: executes the statement as a
# prepared statement with real parameters, like node-postgres does.
run() {
  local sql="$1" id="$2" nick="$3" avatar="$4" settings="${5:-}"
  psql_cmd <<SQL
$settings
PREPARE p(bigint, text, text) AS $sql;
EXECUTE p($id, $nick, $avatar);
SQL
}
row() { psql_cmd -Atc "SELECT nickname || '|' || avatar_url_origin || '|' || (last_seen_at > timestamptz '2026-11-28 00:00:00+00') || '|' || xmin::text FROM arena.traders WHERE id = 1"; }

# ── 1 ──
BEFORE="$(row)"
run "$UPDATE_SQL" 1 "'Alice'" "'https://img/a.png'"
assert_equal "an unchanged identity writes nothing" "$BEFORE" "$(row)"
run "$UPDATE_SQL" 1 "'Alice'" "NULL"
assert_equal "an unchanged nickname with no avatar writes nothing" "$BEFORE" "$(row)"
run "$UPDATE_SQL" 1 "NULL" "NULL"
assert_equal "no nickname and no avatar writes nothing" "$BEFORE" "$(row)"
run "$UPDATE_SQL" 1 "'Alicia'" "NULL"
AFTER="$(row)"
assert_equal "a changed nickname is written, the avatar kept and last_seen_at moved" \
  "Alicia|https://img/a.png|true" "$(cut -d'|' -f1-3 <<<"$AFTER")"
run "$UPDATE_SQL" 1 "NULL" "'https://img/b.png'"
assert_equal "a changed avatar is written and the nickname kept" \
  "Alicia|https://img/b.png" "$(row | cut -d'|' -f1-2)"

# ── 2, 3: a board publication holds the row ──
# The holder updates the row and then sleeps inside its transaction. The test
# waits until the holder is confirmed to be sleeping (so the row lock is
# taken), runs its checks, and only then ends the holder by cancelling the
# sleep, which rolls the holder back and releases the row. Nothing depends on
# how long a step takes.
hold_row() {
  psql_cmd -c "BEGIN; UPDATE arena.traders SET last_seen_at = now() WHERE id = 1; SELECT pg_catalog.pg_sleep(120); COMMIT;" >/dev/null 2>&1 &
  HOLDER=$!
  for _ in $(seq 1 200); do
    HOLDER_PID="$(psql_cmd -Atc "SELECT pid FROM pg_catalog.pg_stat_activity WHERE state = 'active' AND query LIKE 'BEGIN; UPDATE arena.traders SET last_seen_at = now()%' AND wait_event = 'PgSleep'")"
    [[ -n "$HOLDER_PID" ]] && return 0
    sleep 0.1
  done
  echo "FAIL: the holder never took the row lock" >&2
  exit 1
}
release_row() {
  psql_cmd -Atc "SELECT pg_catalog.pg_cancel_backend($HOLDER_PID)" >/dev/null
  wait "$HOLDER" || true
}

hold_row
# lock_timeout 100ms: any wait for the held row at all makes this fail.
run "$UPDATE_SQL" 1 "'Alicia'" "'https://img/b.png'" "SET lock_timeout = '100ms';"
echo "ok: while a publication holds the row, an unchanged identity does not wait for it"
if run "$OLD_SQL" 1 "'Alicia'" "'https://img/b.png'" "SET lock_timeout = '100ms';" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: the previous statement did not wait for the held row" >&2; exit 1
fi
grep -q "lock timeout" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
echo "ok: the previous statement waited for the held row (lock timeout)"
if run "$UPDATE_SQL" 1 "'Alicia 2'" "NULL" "SET lock_timeout = '100ms';" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a changed identity did not wait for the held row" >&2; exit 1
fi
grep -q "lock timeout" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
echo "ok: a changed identity still waits for the held row"

# A changed identity started while the row is held is applied once it is free.
run "$UPDATE_SQL" 1 "'Alicia 3'" "NULL" >/dev/null &
WAITER=$!
for _ in $(seq 1 200); do
  [[ -n "$(psql_cmd -Atc "SELECT pid FROM pg_catalog.pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%EXECUTE p(1, %Alicia 3%'")" ]] && break
  sleep 0.1
done
release_row
wait "$WAITER"
assert_equal "a changed identity waits for the held row and is applied once it is free" "Alicia 3" "$(row | cut -d'|' -f1)"

echo "profile identity update PostgreSQL 17 proof passed"
