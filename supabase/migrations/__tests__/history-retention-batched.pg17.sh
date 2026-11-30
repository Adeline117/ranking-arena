#!/usr/bin/env bash
# PostgreSQL 17 proof for the bounded long-tail history retention (#685).
#
# Runs the exact SQL that lib/ingest/serving/series.ts sends (printed by tsx)
# against monthly-partitioned history tables:
#   + the partition list holds only partitions whose lower bound is past the
#     cutoff (a newer partition is never read), oldest first, with block counts
#   + walking a partition in block ranges deletes exactly the expired rows of
#     traders without a leaderboard entry in the last 30 days; expired rows of
#     ranked traders and rows newer than the cutoff stay
#   + a block range past the end of the heap is a no-op
#   + the ranked check reads leaderboard_entries through its trader index
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/history-retention-pg17.XXXXXX)"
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
    tail -40 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -d postgres "$@"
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

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses= -c TimeZone=UTC" -w start >/dev/null

# The SQL exactly as the worker sends it.
SQL_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { HISTORY_RETENTION_PARTITIONS_SQL, historyRetentionBatchSql } from "./lib/ingest/serving/series"
console.log(JSON.stringify({
  partitions: HISTORY_RETENTION_PARTITIONS_SQL,
  oldBatch: historyRetentionBatchSql("order_records_old"),
  straddleBatch: historyRetentionBatchSql("order_records_straddle"),
}))
')"
sql_of() { node -e 'console.log(JSON.parse(process.argv[1])[process.argv[2]])' "$SQL_JSON" "$1"; }

# Production shapes: arena.order_records RANGE (ts) partitioned, no primary key;
# arena.leaderboard_entries RANGE (scraped_at) with idx_arena_lb_entries_trader.
psql_cmd -q <<'SQL'
CREATE SCHEMA arena;
CREATE TABLE arena.order_records (
  trader_id bigint NOT NULL, ts timestamptz NOT NULL, kind text, symbol text,
  side text, price numeric, qty numeric, currency text, dedupe_hash text, raw jsonb
) PARTITION BY RANGE (ts);
-- old: wholly past the 180-day cutoff; straddle: crosses it; recent: newer.
-- Bounds relative to the 180-day cutoff, so the test does not depend on the date.
DO $parts$
DECLARE
  v_cut timestamptz := now() - interval '180 days';
BEGIN
  EXECUTE format(
    'CREATE TABLE arena.order_records_old PARTITION OF arena.order_records FOR VALUES FROM (%L) TO (%L)',
    v_cut - interval '365 days', v_cut - interval '30 days');
  EXECUTE format(
    'CREATE TABLE arena.order_records_straddle PARTITION OF arena.order_records FOR VALUES FROM (%L) TO (%L)',
    v_cut - interval '30 days', v_cut + interval '30 days');
  EXECUTE format(
    'CREATE TABLE arena.order_records_recent PARTITION OF arena.order_records FOR VALUES FROM (%L) TO (%L)',
    v_cut + interval '30 days', now() + interval '30 days');
END
$parts$;

CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  timeframe smallint NOT NULL CHECK (timeframe = ANY (ARRAY[7, 30, 90])), rank int NOT NULL,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
) PARTITION BY RANGE (scraped_at);
CREATE TABLE arena.leaderboard_entries_all PARTITION OF arena.leaderboard_entries
  FOR VALUES FROM ('2000-01-01') TO ('2100-01-01');
CREATE INDEX idx_arena_lb_entries_trader
  ON arena.leaderboard_entries (trader_id, timeframe, scraped_at DESC);

-- Trader 1 ranked 3 days ago (exempt); trader 2 ranked only 40 days ago
-- (not exempt); trader 3 never ranked. Each has 2,000 old, 500 straddling-old,
-- 500 straddling-new and 500 recent rows, wide enough to span many blocks.
INSERT INTO arena.leaderboard_entries VALUES
  (now() - interval '3 days', 1, 1, 30, 1),
  (now() - interval '40 days', 2, 2, 7, 1);
INSERT INTO arena.order_records (trader_id, ts, kind, raw)
SELECT t, now() - interval '9 months' - make_interval(secs => g), 'fill', jsonb_build_object('pad', repeat('x', 200))
  FROM generate_series(1, 3) AS t, generate_series(1, 2000) AS g;
INSERT INTO arena.order_records (trader_id, ts, kind, raw)
SELECT t, now() - interval '190 days' - make_interval(secs => g), 'fill', jsonb_build_object('pad', repeat('x', 200))
  FROM generate_series(1, 3) AS t, generate_series(1, 500) AS g;
INSERT INTO arena.order_records (trader_id, ts, kind, raw)
SELECT t, now() - interval '170 days' - make_interval(secs => g), 'fill', jsonb_build_object('pad', repeat('x', 200))
  FROM generate_series(1, 3) AS t, generate_series(1, 500) AS g;
INSERT INTO arena.order_records (trader_id, ts, kind, raw)
SELECT t, now() - interval '10 days' - make_interval(secs => g), 'fill', jsonb_build_object('pad', repeat('x', 200))
  FROM generate_series(1, 3) AS t, generate_series(1, 500) AS g;
ANALYZE;
SQL

# ── Partition list ──
# Prepared statements live per session: prepare and execute in one call.
prepared() { psql_cmd -Atq -c "PREPARE s($1) AS $2" -c "EXECUTE s($3)"; }
PARTS="$(prepared "text, int" "$(sql_of partitions)" "'order_records', 180" | cut -d'|' -f1 | paste -sd, -)"
assert_equal "only partitions past the cutoff are listed, oldest first" \
  "order_records_old,order_records_straddle" "$PARTS"

# ── Walk both listed partitions in 8-block ranges, as the worker does ──
walk() {
  local stmt="$1" partition="$2" blocks block=0 deleted=0 out
  blocks="$(psql_cmd -Atqc "SELECT pg_relation_size('arena.$partition') / current_setting('block_size')::int")"
  while ((block < blocks)); do
    out="$(prepared "bigint, bigint, int" "$(sql_of "$stmt")" "$block, $((block + 8)), 180")"
    deleted=$((deleted + ${out#*|}))
    block=$((block + 8))
  done
  # One more range past the end of the heap is a no-op.
  out="$(prepared "bigint, bigint, int" "$(sql_of "$stmt")" "$block, $((block + 8)), 180")"
  assert_equal "a range past the end of $partition touches nothing" "0|0" "$out"
  echo "$deleted"
}
OLD_DELETED="$(walk oldBatch order_records_old | tail -1)"
STRADDLE_DELETED="$(walk straddleBatch order_records_straddle | tail -1)"
assert_equal "old partition: traders 2 and 3 lose their 2,000 expired rows each" "4000" "$OLD_DELETED"
assert_equal "straddling partition: only the expired 500 of traders 2 and 3 go" "1000" "$STRADDLE_DELETED"

assert_equal "what is left per trader: ranked trader 1 keeps everything" \
  "1:3500|2:1000|3:1000" \
  "$(psql_cmd -Atqc "SELECT string_agg(trader_id || ':' || n, '|' ORDER BY trader_id)
      FROM (SELECT trader_id, count(*) AS n FROM arena.order_records GROUP BY trader_id) AS c")"
assert_equal "no row newer than the cutoff was deleted" "1500:1500" \
  "$(psql_cmd -Atqc "SELECT (SELECT count(*) FROM arena.order_records_recent) || ':' ||
      (SELECT count(*) FROM arena.order_records_straddle WHERE ts >= now() - interval '180 days')")"
assert_equal "no expired row of a trader without a recent entry is left" "0" \
  "$(psql_cmd -Atqc "SELECT count(*) FROM arena.order_records
      WHERE trader_id IN (2, 3) AND ts < now() - interval '180 days'")"

# ── The ranked check probes the trader index per batch trader; it never
#    hash-joins every entry of the last 30 days (the old statement's cost) ──
PLAN="$(psql_cmd -Atq -c "SET enable_seqscan = off" -c "PREPARE s(bigint, bigint, int) AS $(sql_of oldBatch)" -c "EXPLAIN (COSTS OFF) EXECUTE s(0, 8, 180)")"
if [[ "$PLAN" != *"leaderboard_entries_all_trader_id_timeframe_scraped_at_idx"* || "$PLAN" == *"Hash Semi Join"* ]]; then
  echo "FAIL: ranked check does not use the trader index:" >&2;
  echo "$PLAN" >&2
  exit 1
fi
if [[ "$PLAN" != *"Tid Range Scan"* ]]; then
  echo "FAIL: the batch does not read its partition by block range:" >&2
  echo "$PLAN" >&2
  exit 1
fi
echo "ok: the batch reads its block range by TID range and checks ranked traders through the trader index"

echo "history retention batched PG17 proof passed"
