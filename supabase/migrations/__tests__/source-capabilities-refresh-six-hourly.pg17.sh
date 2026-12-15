#!/usr/bin/env bash

# Isolated PostgreSQL 17 proof that 20261214210352 moves the pg_cron job
# refresh-mv-source-capabilities from hourly at :17 (20261117204557) to every
# six hours at :37 of 01/07/13/19 UTC, refuses any other starting state, and
# that its rollback restores the hourly job and is idempotent. Uses a pg_cron
# stand-in; this cluster never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261214210352_source_capabilities_refresh_six_hourly.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261214210352_source_capabilities_refresh_six_hourly.rollback.sql"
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

TMP_ROOT="$(mktemp -d /tmp/source-capabilities-six-hourly-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((52000 + ($$ % 3000)))}"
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
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
}

jobs() {
  psql_db -Atqc "SELECT coalesce(string_agg(jobname || '|' || schedule || '|' || command, ';' ORDER BY jobname, schedule), '') FROM cron.job"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_db -q <<'SQL'
-- pg_cron stand-in: the two entry points the migration and rollback call.
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobname text NOT NULL, schedule text NOT NULL, command text NOT NULL);
CREATE FUNCTION cron.unschedule(p_name text) RETURNS boolean LANGUAGE sql AS
  $$ DELETE FROM cron.job WHERE jobname = p_name RETURNING true $$;
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint
  LANGUAGE sql AS $$ INSERT INTO cron.job VALUES (p_name, p_schedule, p_command) RETURNING 1::bigint $$;
-- An unrelated job must survive untouched.
INSERT INTO cron.job VALUES ('refresh-mv-popular-tokens', '*/30 * * * *', 'SELECT public.refresh_popular_tokens_mv();');
SQL

HOURLY='refresh-mv-source-capabilities|17 * * * *|SELECT public.refresh_source_capabilities_mv()'
SIX='refresh-mv-source-capabilities|37 1,7,13,19 * * *|SELECT public.refresh_source_capabilities_mv()'
OTHER='refresh-mv-popular-tokens|*/30 * * * *|SELECT public.refresh_popular_tokens_mv();'

# 1. Missing job: refuses, nothing changes.
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse when the hourly job is missing" >&2
  exit 1
fi
assert_equal "refusal leaves cron untouched" "$OTHER" "$(jobs)"

# 2. The state 20261117204557 leaves: moved to six-hourly.
psql_db -qc "SELECT cron.schedule('refresh-mv-source-capabilities', '17 * * * *', 'SELECT public.refresh_source_capabilities_mv()')" >/dev/null
assert_equal "starting state" "$OTHER;$HOURLY" "$(jobs)"
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "six-hourly at :37 of odd hours, same command" "$OTHER;$SIX" "$(jobs)"

# 3. Re-running the migration refuses (not hourly any more) and changes nothing.
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse a second run" >&2
  exit 1
fi
assert_equal "second run leaves the six-hourly job" "$OTHER;$SIX" "$(jobs)"

# 4. Rollback restores hourly; a second rollback is a no-op.
psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores hourly :17" "$OTHER;$HOURLY" "$(jobs)"
psql_db -q -f "$ROLLBACK" >/dev/null 2>&1
assert_equal "second rollback is a no-op" "$OTHER;$HOURLY" "$(jobs)"

# 5. Re-apply after rollback.
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply after rollback" "$OTHER;$SIX" "$(jobs)"

# 6. A drifted schedule: migration and rollback both refuse.
psql_db -qc "UPDATE cron.job SET schedule = '5 * * * *' WHERE jobname = 'refresh-mv-source-capabilities'" >/dev/null
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse a drifted schedule" >&2
  exit 1
fi
if psql_db -q -f "$ROLLBACK" >/dev/null 2>&1; then
  echo "rollback must refuse a drifted schedule" >&2
  exit 1
fi
assert_equal "drifted schedule left alone" \
  "$OTHER;refresh-mv-source-capabilities|5 * * * *|SELECT public.refresh_source_capabilities_mv()" "$(jobs)"

echo 'source capabilities six-hourly refresh PostgreSQL 17 proof passed'
