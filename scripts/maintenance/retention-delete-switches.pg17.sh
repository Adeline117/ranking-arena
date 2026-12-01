#!/usr/bin/env bash

# PostgreSQL 17 proof for scripts/maintenance/retention-delete-switches.sh on a
# stub catalog: status is read-only, enable needs a backup reference, disable
# always works, drain-trust stops when nothing is left and halves its row cap
# after a failed batch. The stub retain_trust_evidence keeps the real
# function's two guards (db switch on, statement_timeout <= 3 min).

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/maintenance/retention-delete-switches.sh"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done

TMP_ROOT="$(mktemp -d /tmp/retention-switches-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
PORT="${PGPORT_OVERRIDE:-$((50000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

psql_db() { "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"; }
assert_equal() { [[ "$2" == "$3" ]] || { echo "$1: expected '$2', got '$3'" >&2; exit 1; }; }
switches() {
  DATABASE_URL="postgresql://postgres@/postgres?host=$SOCKET_DIR&port=$PORT" \
    RETENTION_SWITCHES_FIXTURE_ANY_TIME=1 PSQL="$PG_BIN/psql" bash "$SCRIPT" "$@"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$TMP_ROOT/postgres.log" -w start >/dev/null

psql_db -q <<'SQL'
CREATE SCHEMA arena;
CREATE TABLE arena.trust_evidence_retention_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  delete_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
INSERT INTO arena.trust_evidence_retention_settings DEFAULT VALUES;
CREATE TABLE arena.raw_retention_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  delete_enabled boolean NOT NULL DEFAULT false,
  last_completed_pointer_pass jsonb,
  pointer_pass_started_at timestamptz,
  pointer_pass_rows bigint NOT NULL DEFAULT 0,
  pointer_pass_eligible_rows bigint NOT NULL DEFAULT 0,
  pointer_pass_eligible_bytes bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
INSERT INTO arena.raw_retention_settings DEFAULT VALUES;
CREATE TABLE arena.raw_object_gc_queue (id bigint);
CREATE TABLE arena.raw_orphan_gc_queue (id bigint);
CREATE TABLE arena.metric_trust_observations (id bigint);
CREATE TABLE arena.metric_trust_artifacts (id bigint);
CREATE TABLE arena.metric_trust_runs (id bigint);
CREATE TABLE arena.raw_objects (id bigint);
CREATE TABLE arena.leaderboard_snapshots (id bigint);
CREATE TABLE arena.trust_evidence_retention_purges (
  state text, disposition text, deleted_entries bigint, deleted_observations bigint,
  deleted_artifacts bigint
);
-- 250,000 rows left; the first call with a cap above 100,000 times out once.
-- State that must survive the rolled-back batch lives in a sequence.
CREATE TABLE arena.stub_backlog (rows_left bigint);
INSERT INTO arena.stub_backlog VALUES (250000);
CREATE TABLE arena.stub_calls (row_cap integer);
CREATE SEQUENCE arena.stub_timeouts;

CREATE FUNCTION arena.retain_trust_evidence(p_delete boolean, p_row_cap integer)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_used bigint;
BEGIN
  IF NOT p_delete THEN
    RETURN jsonb_build_object('mode', 'count', 'eligible_snapshots_total', 3, 'would_delete', '{}'::jsonb);
  END IF;
  IF current_setting('statement_timeout') IN ('0', '0ms')
     OR (SELECT setting::bigint FROM pg_settings WHERE name = 'statement_timeout') > 180000 THEN
    RAISE EXCEPTION 'trust evidence retention delete batches require statement_timeout <= 3min';
  END IF;
  IF NOT (SELECT delete_enabled FROM arena.trust_evidence_retention_settings) THEN
    RAISE EXCEPTION 'trust evidence retention delete switch is off';
  END IF;
  INSERT INTO arena.stub_calls VALUES (p_row_cap);
  IF p_row_cap > 100000 AND nextval('arena.stub_timeouts') = 1 THEN
    RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = '57014';
  END IF;
  SELECT LEAST(rows_left, p_row_cap) INTO v_used FROM arena.stub_backlog;
  UPDATE arena.stub_backlog SET rows_left = rows_left - v_used;
  RETURN jsonb_build_object('mode', 'delete', 'deleted', jsonb_build_object('rows', v_used));
END $$;
SQL

# status: read-only, reports both switches off.
status_out="$(switches status)"
grep -q '^trust | f' <<<"$status_out" || { echo "status did not report trust off" >&2; exit 1; }
grep -q '^raw | f' <<<"$status_out" || { echo "status did not report raw off" >&2; exit 1; }

# drain refuses while the db key is off.
if switches drain-trust --max-minutes 1 >/dev/null 2>&1; then echo "drain ran with the key off" >&2; exit 1; fi
assert_equal "no batch ran with the switch off" "0" "$(psql_db -Atqc "SELECT count(*) FROM arena.stub_calls")"

# enable needs a backup reference.
if switches enable trust >/dev/null 2>&1; then echo "enable without --backup-ref was accepted" >&2; exit 1; fi
switches enable trust --backup-ref fixture-backup >/dev/null
assert_equal "trust key on" "t" "$(psql_db -Atqc "SELECT delete_enabled FROM arena.trust_evidence_retention_settings")"
assert_equal "raw key untouched" "f" "$(psql_db -Atqc "SELECT delete_enabled FROM arena.raw_retention_settings")"

# The first 200,000-row batch times out and rolls back; the cap halves; the
# backlog drains in 100,000-row batches and the loop stops on rows = 0.
switches drain-trust --max-minutes 2 --row-cap 200000 >/dev/null 2>&1
assert_equal "backlog drained" "0" "$(psql_db -Atqc "SELECT rows_left FROM arena.stub_backlog")"
assert_equal "one batch timed out and rolled back" "1" \
  "$(psql_db -Atqc "SELECT last_value FROM arena.stub_timeouts")"
assert_equal "cap halved after the timeout, loop stopped on rows = 0" "100000 100000 100000 100000" \
  "$(psql_db -Atqc "SELECT string_agg(row_cap::text, ' ' ORDER BY ctid) FROM arena.stub_calls")"

# disable all: the kill switch.
switches disable all >/dev/null
assert_equal "both keys off" "f f" "$(psql_db -Atqc "
  SELECT (SELECT delete_enabled FROM arena.trust_evidence_retention_settings)::text || ' ' ||
         (SELECT delete_enabled FROM arena.raw_retention_settings)::text" | tr -d '\n' | sed 's/false/f/g; s/true/t/g')"

echo "retention delete switches PG17 proof passed"
