#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204195344: the trader_stats rows of the two
# bitget_bots sources at timeframe 90 are deleted, and nothing else changes.
#
#   - while the newest 90D row is as new as the newest 7D row (the old parser
#     is still writing both), the migration refuses and deletes nothing
#   + once 7D rows are newer (the worker of #977 is live), every 90D row of
#     bitget_bots_futures and bitget_bots_spot is deleted
#   = their 0 / 7 / 30 rows, and every row of another source (including a
#     timeframe 90 row of bitget_futures), are unchanged
#   = a replay deletes nothing and succeeds
#   - a missing or re-adaptered source, or more rows than the reviewed bound,
#     refuses with no write
# The migration is applied by a non-superuser owner. Isolated cluster on a
# private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
NEW_MIGRATION="$ROOT_DIR/supabase/migrations/20261204195344_drop_bitget_bots_cumulative_90d_stats.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/bots-90d-cleanup-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((53000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -40 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_as() {
  local role="$1"
  shift
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon NOSUPERUSER;
CREATE ROLE authenticated NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
SQL


ERROR_FILE="$TMP_ROOT/error.log"

# reset <newest 90D age> <newest 7D age> [bot rows per source]
reset_fixture() {
  psql_as postgres -q -v age90="$1" -v age7="$2" -v bots="${3:-3}" <<'SQL'
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS arena CASCADE;
CREATE SCHEMA arena;
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY, slug text NOT NULL UNIQUE, adapter_slug text NOT NULL
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id)
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL REFERENCES arena.traders(id) ON DELETE CASCADE,
  timeframe smallint NOT NULL CHECK (timeframe IN (0, 7, 30, 90)),
  as_of timestamptz NOT NULL,
  currency text NOT NULL,
  roi numeric,
  pnl numeric,
  PRIMARY KEY (trader_id, timeframe)
);
INSERT INTO arena.sources VALUES
  (3, 'bitget_futures', 'bitget'),
  (4, 'bitget_bots_futures', 'bitget_bots'),
  (5, 'bitget_bots_spot', 'bitget_bots');
-- One human trader with a genuine 90D row, and :bots bots per bots source.
INSERT INTO arena.traders VALUES (1, 3);
INSERT INTO arena.traders
SELECT source_id * 100000 + n, source_id
  FROM (VALUES (4), (5)) AS source(source_id), generate_series(1, :bots) AS n;
INSERT INTO arena.trader_stats
SELECT trader.id, tf.timeframe,
       now() - CASE tf.timeframe WHEN 90 THEN :'age90'::interval WHEN 7 THEN :'age7'::interval
                                 ELSE interval '1 hour' END
             - (trader.id % 7) * interval '1 second',
       'USDT', tf.timeframe + 0.5, trader.id
  FROM arena.traders AS trader, (VALUES (0), (7), (30), (90)) AS tf(timeframe);
SQL
}

digest() { # rows not at (bots source, timeframe 90)
  psql_as postgres -Atqc "
    SELECT pg_catalog.md5(pg_catalog.string_agg(stats::text, '|' ORDER BY stats.trader_id, stats.timeframe))
      FROM arena.trader_stats AS stats JOIN arena.traders AS trader ON trader.id = stats.trader_id
     WHERE NOT (trader.source_id IN (4, 5) AND stats.timeframe = 90)"
}
bot_90d_rows() {
  psql_as postgres -Atqc "
    SELECT pg_catalog.count(*) FROM arena.trader_stats AS stats
      JOIN arena.traders AS trader ON trader.id = stats.trader_id
     WHERE trader.source_id IN (4, 5) AND stats.timeframe = 90"
}
total_rows() { psql_as postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_stats"; }

expect_refusal() {
  local label="$1" expected="$2" before
  before="$(total_rows)"
  if psql_as postgres -q -f "$NEW_MIGRATION" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label unexpectedly succeeded" >&2
    exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "FAIL: $label failed for the wrong reason" >&2
    cat "$ERROR_FILE" >&2
    exit 1
  fi
  echo "ok: $label refused"
  assert_equal "$label writes nothing" "$before" "$(total_rows)"
}

# ── The old parser is still live: 7D and 90D rows are equally new ──
reset_fixture '5 minutes' '5 minutes'
expect_refusal "cleanup while 90D rows are as new as 7D rows" \
  "deploy the worker that no longer writes 90D first"
reset_fixture '30 minutes' '25 minutes'
expect_refusal "cleanup with 7D only five minutes newer" \
  "deploy the worker that no longer writes 90D first"

# ── The new parser is live: 7D rows keep coming, 90D rows stopped ──
reset_fixture '3 hours' '5 minutes'
BEFORE="$(digest)"
assert_equal "six bot 90D rows before" "6" "$(bot_90d_rows)"
psql_as postgres -q -f "$NEW_MIGRATION" 2>/dev/null
echo "ok: cleanup applies as a non-superuser"
assert_equal "no bot 90D row remains" "0" "$(bot_90d_rows)"
assert_equal "every other row is unchanged" "$BEFORE" "$(digest)"
assert_equal "the human trader keeps its 90D row" "1" "$(psql_as postgres -Atqc "
  SELECT pg_catalog.count(*) FROM arena.trader_stats WHERE trader_id = 1 AND timeframe = 90")"
assert_equal "22 rows remain (4 human + 18 bot)" "22" "$(total_rows)"

psql_as postgres -q -f "$NEW_MIGRATION" 2>/dev/null
assert_equal "a replay deletes nothing" "22" "$(total_rows)"

# ── Refusals ──
reset_fixture '3 hours' '5 minutes'
psql_as postgres -q -c "UPDATE arena.sources SET adapter_slug = 'bitget_bots_v2' WHERE slug = 'bitget_bots_spot'"
expect_refusal "cleanup for a re-adaptered source" "source drift"

reset_fixture '3 hours' '5 minutes'
psql_as postgres -q -c "DELETE FROM arena.trader_stats WHERE trader_id IN (SELECT id FROM arena.traders WHERE source_id = 5); DELETE FROM arena.traders WHERE source_id = 5; DELETE FROM arena.sources WHERE id = 5"
expect_refusal "cleanup with a source missing" "source drift"

reset_fixture '3 hours' '5 minutes' 1251
expect_refusal "cleanup above the reviewed bound (2,502 rows)" "more than the reviewed bound 2500"

echo "bitget_bots 90D cleanup PG17 proof passed"
