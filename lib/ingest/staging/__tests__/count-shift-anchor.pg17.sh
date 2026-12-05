#!/usr/bin/env bash

# PostgreSQL 17 proof that an adopted count level-shift anchors the baseline
# (lib/ingest/staging/count-check.ts), run on the real baseline statements.
#
# The observed binance_web3_bsc 30D sequence of 2026-11-26/27 (237 -> 341 ->
# 293) is replayed through getCountBaseline + evaluateCount, each snapshot
# written the way publish.ts writes it:
#   + 341 is adopted after three independent cycles and becomes the anchor;
#     the next two cycles (333, 334) pass against it
#   - the drop to ~293 is judged against the new level (-12%) and fails; once
#     three cycles agree it is a downward shift pending acknowledgement, never
#     an "upward" shift over the overturned 237
#   + with count_shift_ack.30 = 293 the drop is adopted and becomes the anchor
#   = BullMQ retries of one cycle still count once
#   + when every crawl of the confirming quorum proved its board exhausted
#     (snapshot meta count_population_proof), the drop is adopted without an
#     acknowledgement; one unproven crawl in the quorum keeps it pending
#   = crawls older than SHIFT_QUORUM_MAX_AGE_DAYS never confirm a shift
#   + the kucoin_futures 30D slide 204 -> 93 -> 58, each crawl matching the
#     exchange-reported total, is adopted once three cycles agree; one
#     unproven crawl in the quorum keeps it pending
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
DRIVER="$ROOT_DIR/lib/ingest/staging/__tests__/count-shift-anchor.pg17-replay.mts"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/count-shift-anchor-pg17.XXXXXX)"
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

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

DATABASE_URL="postgresql://postgres@localhost/postgres?host=$SOCKET_DIR&port=$PORT"

reset_fixture() {
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres <<SQL
DROP SCHEMA IF EXISTS arena CASCADE;
CREATE SCHEMA arena;
CREATE TABLE arena.sources (id smallint PRIMARY KEY, meta jsonb NOT NULL DEFAULT '{}');
INSERT INTO arena.sources VALUES (1, '${1:-{\}}');
CREATE TABLE arena.leaderboard_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id smallint NOT NULL,
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count integer NOT NULL,
  baseline_used integer,
  count_check_passed boolean NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'
);
-- Seven earlier passing cycles at the level production reported as 237.
INSERT INTO arena.leaderboard_snapshots
  (source_id, timeframe, scraped_at, actual_count, baseline_used, count_check_passed, meta)
SELECT 1, 30, '2026-11-20 00:00+00'::timestamptz + n * interval '5 hours', 237, 237, true,
       jsonb_build_object('observation_cycle_id', 'old-' || n)
  FROM generate_series(1, 7) AS n;
${2:-}
SQL
}

replay() {
  (cd "$ROOT_DIR" && npx tsx "$DRIVER" "$DATABASE_URL" "$1")
}

assert_replay() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$actual" != "$expected" ]]; then
    echo "$label: replay differs" >&2
    diff <(echo "$expected") <(echo "$actual") >&2 || true
    exit 1
  fi
  echo "ok: $label"
}

# Observed 11-26/27 (retries of one cycle share its id), then the board
# staying at ~293 for three more cycles.
SEQUENCE='[
  {"t":"11-26T17:11","cycle":"A","count":341},
  {"t":"11-26T17:16","cycle":"B","count":341},
  {"t":"11-26T21:58","cycle":"C","count":342},
  {"t":"11-27T02:58","cycle":"D","count":333},
  {"t":"11-27T07:58","cycle":"E","count":334},
  {"t":"11-27T12:58","cycle":"F","count":294},
  {"t":"11-27T13:11","cycle":"F","count":293},
  {"t":"11-27T13:14","cycle":"F","count":293},
  {"t":"next-1","cycle":"G","count":293},
  {"t":"next-2","cycle":"H","count":292},
  {"t":"next-3","cycle":"I","count":293}
]'

reset_fixture '{}'
assert_replay "an adopted shift anchors the baseline; the later drop waits for acknowledgement" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 237 fail
11-26T21:58 342 base 341 PASS shift adopted
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 334 fail
11-27T13:11 293 base 334 fail
11-27T13:14 293 base 334 fail
next-1 293 base 334 fail
next-2 292 base 334 fail down-shift 293 pending ack
next-3 293 base 334 fail down-shift 293 pending ack" \
  "$(replay "$SEQUENCE")"

reset_fixture '{"count_shift_ack": {"30": 293}}'
assert_replay "with the drop acknowledged it is adopted and becomes the anchor" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 237 fail
11-26T21:58 342 base 341 PASS shift adopted
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 334 fail
11-27T13:11 293 base 334 fail
11-27T13:14 293 base 334 fail
next-1 293 base 334 fail
next-2 292 base 293 PASS shift adopted
next-3 293 base 293 PASS" \
  "$(replay "$SEQUENCE")"

# The same sequence where every crawl proved its board exhausted, then where
# cycle H did not: its presence in the quorum keeps the drop pending.
PROVEN_SEQUENCE="$(echo "$SEQUENCE" | sed 's/"count":\([0-9]*\)}/"count":\1,"proof":"exhausted"}/')"
H_UNPROVEN_SEQUENCE="$(echo "$PROVEN_SEQUENCE" | sed 's/"cycle":"H","count":292,"proof":"exhausted"}/"cycle":"H","count":292}/')"

reset_fixture '{}'
assert_replay "a drop proven exhausted by the whole quorum is adopted without acknowledgement" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 237 fail
11-26T21:58 342 base 341 PASS shift adopted
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 334 fail
11-27T13:11 293 base 334 fail
11-27T13:14 293 base 334 fail
next-1 293 base 334 fail
next-2 292 base 293 PASS shift adopted proven exhausted
next-3 293 base 293 PASS" \
  "$(replay "$PROVEN_SEQUENCE")"

# #893, #938: the same proven sequence where the exchange-reported total
# checked every exhaustion proof. Both shifts are adopted on the second
# independent cycle instead of the third: the rise at B (with A before it) and
# the drop at G (with F before it). The retries of cycle F only ever see cycle
# E before them, so a retry can never be the confirming crawl.
CORROBORATED_SEQUENCE="$(echo "$PROVEN_SEQUENCE" | sed 's/"proof":"exhausted"}/"proof":"exhausted","corroborated":true}/')"
G_UNCORROBORATED_SEQUENCE="$(echo "$CORROBORATED_SEQUENCE" | sed 's/"cycle":"G","count":293,"proof":"exhausted","corroborated":true}/"cycle":"G","count":293,"proof":"exhausted"}/')"

reset_fixture '{}'
assert_replay "corroborated exhausted shifts, up and down, are adopted on the second independent cycle" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 341 PASS shift adopted corroborated quorum
11-26T21:58 342 base 341 PASS
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 338 fail
11-27T13:11 293 base 338 fail
11-27T13:14 293 base 338 fail
next-1 293 base 293 PASS shift adopted proven exhausted corroborated quorum
next-2 292 base 293 PASS
next-3 293 base 293 PASS" \
  "$(replay "$CORROBORATED_SEQUENCE")"

reset_fixture '{}'
assert_replay "an uncorroborated crawl waits for the full three-cycle quorum" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 341 PASS shift adopted corroborated quorum
11-26T21:58 342 base 341 PASS
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 338 fail
11-27T13:11 293 base 338 fail
11-27T13:14 293 base 338 fail
next-1 293 base 338 fail
next-2 292 base 293 PASS shift adopted proven exhausted
next-3 293 base 293 PASS" \
  "$(replay "$G_UNCORROBORATED_SEQUENCE")"

reset_fixture '{}'
assert_replay "one unproven crawl in the quorum keeps the drop pending" \
"11-26T17:11 341 base 237 fail
11-26T17:16 341 base 237 fail
11-26T21:58 342 base 341 PASS shift adopted
11-27T02:58 333 base 341 PASS
11-27T07:58 334 base 341 PASS
11-27T12:58 294 base 334 fail
11-27T13:11 293 base 334 fail
11-27T13:14 293 base 334 fail
next-1 293 base 334 fail
next-2 292 base 334 fail down-shift 293 pending ack
next-3 293 base 334 fail down-shift 293 pending ack" \
  "$(replay "$H_UNPROVEN_SEQUENCE")"

# Stale quorum members (phemex_futures: last crawls 2026-08-16, next
# 2026-11-30). Two proven crawls at the new level, newer than the passing
# baseline but 8 days old, would with the current one form a "sustained"
# quorum; they are older than SHIFT_QUORUM_MAX_AGE_DAYS (7), so the drop
# needs three fresh cycles.
STALE_QUORUM_SQL="INSERT INTO arena.leaderboard_snapshots
  (source_id, timeframe, scraped_at, actual_count, baseline_used, count_check_passed, meta)
SELECT 1, 30, statement_timestamp() - interval '8 days' + n * interval '5 minutes', 205, 237, false,
       jsonb_build_object('observation_cycle_id', 'stale-' || n, 'count_population_proof', 'exhausted')
  FROM generate_series(1, 2) AS n;"
STALE_SEQUENCE='[
  {"t":"fresh-1","cycle":"S1","count":205,"proof":"exhausted"},
  {"t":"fresh-2","cycle":"S2","count":205,"proof":"exhausted"},
  {"t":"fresh-3","cycle":"S3","count":204,"proof":"exhausted"}
]'

reset_fixture '{}' "$STALE_QUORUM_SQL"
assert_replay "observations older than the quorum window never confirm a shift" \
"fresh-1 205 base 237 fail
fresh-2 205 base 237 fail
fresh-3 204 base 205 PASS shift adopted proven exhausted" \
  "$(replay "$STALE_SEQUENCE")"

# kucoin_futures 30D shape (2026-11-30): the exchange-reported total slid
# 204 -> 93 -> 58 and then held. Every crawl read exactly the reported total
# (reported_population_verified): the slide fails until two consecutive
# cycles agree (#938), then the drop is adopted without an acknowledgement.
# The same shape with one pre-deploy (unproven) crawl in between stays pending
# until two proven cycles follow it.
REPORTED_SEQUENCE='[
  {"t":"16:16","cycle":"K1","count":93,"proof":"reported_population_verified"},
  {"t":"18:20","cycle":"K2","count":58,"proof":"reported_population_verified"},
  {"t":"18:23","cycle":"K2","count":58,"proof":"reported_population_verified"},
  {"t":"next-1","cycle":"K3","count":58,"proof":"reported_population_verified"},
  {"t":"next-2","cycle":"K4","count":58,"proof":"reported_population_verified"},
  {"t":"next-3","cycle":"K5","count":59,"proof":"reported_population_verified"}
]'
K2_UNPROVEN_SEQUENCE="$(echo "$REPORTED_SEQUENCE" | sed 's/"cycle":"K3","count":58,"proof":"reported_population_verified"}/"cycle":"K3","count":58}/')"

reset_fixture '{}'
assert_replay "a drop the exchange-reported total proves on every quorum crawl is adopted" \
"16:16 93 base 237 fail
18:20 58 base 237 fail
18:23 58 base 237 fail
next-1 58 base 58 PASS shift adopted corroborated quorum proven reported population
next-2 58 base 58 PASS
next-3 59 base 58 PASS" \
  "$(replay "$REPORTED_SEQUENCE")"

reset_fixture '{}'
assert_replay "a crawl without a population proof holds the reported drop until two proven cycles follow" \
"16:16 93 base 237 fail
18:20 58 base 237 fail
18:23 58 base 237 fail
next-1 58 base 237 fail
next-2 58 base 237 fail down-shift 58 pending ack
next-3 59 base 59 PASS shift adopted corroborated quorum proven reported population" \
  "$(replay "$K2_UNPROVEN_SEQUENCE")"

echo "count shift anchor PostgreSQL 17 proof passed"
