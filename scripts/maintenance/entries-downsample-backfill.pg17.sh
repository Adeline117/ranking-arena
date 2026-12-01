#!/usr/bin/env bash

# PostgreSQL 17 proof for scripts/maintenance/entries-downsample-backfill.mjs:
# count mode deletes nothing; delete mode removes exactly the entries of
# superseded intra-day and failed crawls, in capped batches, and keeps every
# pinned board (daily representative, publication proof, freshness row,
# publication source evidence, generation plan, metric-trust run/observation,
# Tier-A receipt, derived-board cohort) and everything inside the worker's
# own window. Snapshot rows are never deleted. Isolated cluster, private socket.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/maintenance/entries-downsample-backfill.mjs"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/entries-backfill-pg17.XXXXXX)"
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
backfill() {
  (cd "$TMP_ROOT" && DATABASE_URL="postgresql://postgres@/postgres?host=$SOCKET_DIR&port=$PORT" \
    node "$SCRIPT" --fixture-allow-any-time --pause-ms 0 "$@")
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$TMP_ROOT/postgres.log" -w start >/dev/null

psql_db -q <<'SQL'
CREATE SCHEMA arena;
CREATE TABLE arena.sources (id smallint PRIMARY KEY, slug text NOT NULL, meta jsonb NOT NULL DEFAULT '{}');
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL, scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
) PARTITION BY RANGE (scraped_at);
CREATE TABLE arena.leaderboard_entries_y2026m06 PARTITION OF arena.leaderboard_entries
  FOR VALUES FROM ('2026-06-01 00:00:00+00') TO ('2026-07-01 00:00:00+00');
CREATE TABLE arena.leaderboard_entries_y2026m07 PARTITION OF arena.leaderboard_entries
  FOR VALUES FROM ('2026-07-01 00:00:00+00') TO ('2026-08-01 00:00:00+00');
CREATE TABLE arena.leaderboard_entries_other PARTITION OF arena.leaderboard_entries DEFAULT;
CREATE INDEX ON arena.leaderboard_entries (snapshot_id);
CREATE TABLE arena.metric_trust_runs (source_run_id text PRIMARY KEY, snapshot_id bigint NOT NULL);
CREATE TABLE arena.metric_trust_observations (
  id bigint PRIMARY KEY, trader_id bigint NOT NULL, snapshot_id bigint NOT NULL,
  snapshot_scraped_at timestamptz NOT NULL,
  FOREIGN KEY (snapshot_scraped_at, snapshot_id, trader_id)
    REFERENCES arena.leaderboard_entries (scraped_at, snapshot_id, trader_id) ON DELETE RESTRICT
);
CREATE TABLE arena.tier_a_execution_window_receipts (snapshot_id bigint NOT NULL);
CREATE TABLE arena.leaderboard_rank_publications (id uuid PRIMARY KEY, proofs jsonb NOT NULL);
CREATE TABLE public.leaderboard_source_freshness (source text, source_as_of timestamptz);
CREATE TABLE arena.leaderboard_rank_publication_source_evidence (snapshot_ids bigint[] NOT NULL);
CREATE TABLE arena.leaderboard_rank_generation_publication_plan_sources (snapshot_ids jsonb NOT NULL);
CREATE TABLE arena.derived_leaderboard_evidence (snapshot_id bigint PRIMARY KEY, cohort_snapshot_ids bigint[] NOT NULL);

INSERT INTO arena.sources VALUES
  (1, 'binance_futures', '{}'), (2, 'bybit', '{"legacy_platform":"bybit_legacy"}'), (3, 'okx_futures', '{}');

-- Source 1 / 90D on 2026-06-10. Victims: 101 (superseded, 1,200 entries),
-- 102 (failed crawl). 103 is the day's representative; 104-111 are pinned.
INSERT INTO arena.leaderboard_snapshots VALUES
  (101, 1, 90, '2026-06-10 02:00+00', true),
  (102, 1, 90, '2026-06-10 03:00+00', false),
  (103, 1, 90, '2026-06-10 20:00+00', true),
  (104, 1, 90, '2026-06-10 10:00+00', true),
  (105, 1, 90, '2026-06-10 11:00+00', true),
  (106, 1, 90, '2026-06-10 12:00+00', true),
  (107, 1, 90, '2026-06-10 13:00+00', true),
  (108, 1, 90, '2026-06-10 14:00+00', true),
  (109, 1, 90, '2026-06-10 15:00+00', true),
  (110, 1, 90, '2026-06-10 16:00+00', false),
  (111, 1, 90, '2026-06-10 17:00+00', true),
-- Source 2 / 7D on 2026-07-02: 201 superseded by 202 (victim); 203 failed
-- after the representative (victim); 204 is matched by the legacy alias.
  (201, 2, 7, '2026-07-02 05:00+00', true),
  (202, 2, 7, '2026-07-02 06:00+00', true),
  (203, 2, 7, '2026-07-02 23:00+00', false),
  (204, 2, 7, '2026-07-02 04:00+00', true),
-- Source 3 / 30D: two passed crawls tied at the day's last instant (both kept).
  (301, 3, 30, '2026-07-03 08:00+00', true),
  (302, 3, 30, '2026-07-03 08:00+00', true),
-- Inside the worker's window and newer: never examined by the backfill.
  (901, 1, 90, now() - interval '8 days', false),
  (902, 1, 90, now() - interval '1 day', true);

INSERT INTO arena.leaderboard_entries
SELECT snapshot.scraped_at, snapshot.id, trader
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN LATERAL pg_catalog.generate_series(1, CASE WHEN snapshot.id = 101 THEN 1200 ELSE 3 END) AS trader;

INSERT INTO arena.metric_trust_runs VALUES ('run-104', 104);
INSERT INTO arena.tier_a_execution_window_receipts VALUES (105);
INSERT INTO arena.leaderboard_rank_publications VALUES
  ('00000000-0000-0000-0000-000000000001',
   '[{"source":"binance_futures","source_as_of":"2026-06-10T12:00:00+00:00"},
     {"source":"bybit_legacy","source_as_of":"2026-07-02T04:00:00+00:00"}]');
INSERT INTO arena.leaderboard_rank_publication_source_evidence VALUES ('{107}');
INSERT INTO arena.leaderboard_rank_generation_publication_plan_sources VALUES ('["108"]');
INSERT INTO arena.derived_leaderboard_evidence VALUES (999, '{109}');
INSERT INTO public.leaderboard_source_freshness VALUES ('binance_futures', '2026-06-10 16:00+00');
INSERT INTO arena.metric_trust_observations VALUES (1, 2, 111, '2026-06-10 17:00+00');
SQL

total_entries() { psql_db -Atqc "SELECT count(*) FROM arena.leaderboard_entries"; }
before="$(total_entries)"
assert_equal "fixture entries" "1254" "$before"

# Count mode: reports the victims, deletes nothing.
count_report="$(backfill | sed -n '/^{/,$p')"
assert_equal "count mode deletes nothing" "$before" "$(total_entries)"
counted="$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(r.totals.counted_entries))" <<<"$count_report")"
assert_equal "count mode counts the victims" "1209" "$counted"

# Delete mode with the minimum batch: 1,200 entries need several batches.
delete_report="$(backfill --delete --batch 500 | sed -n '/^{/,$p')"
batches="$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(r.totals.batches))" <<<"$delete_report")"
[[ "$batches" -ge 4 ]] || { echo "expected at least 4 batches, got $batches" >&2; exit 1; }
assert_equal "deleted exactly the victims" "45" "$(total_entries)"
assert_equal "victim snapshots have no entries" "0" "$(psql_db -Atqc "
  SELECT count(*) FROM arena.leaderboard_entries WHERE snapshot_id IN (101, 102, 201, 203)")"
assert_equal "every pinned board keeps all entries" "103:3 104:3 105:3 106:3 107:3 108:3 109:3 110:3 111:3 202:3 204:3 301:3 302:3 901:3 902:3" \
  "$(psql_db -Atqc "SELECT string_agg(snapshot_id || ':' || n, ' ' ORDER BY snapshot_id)
    FROM (SELECT snapshot_id, count(*) n FROM arena.leaderboard_entries GROUP BY 1) AS x")"
assert_equal "snapshot rows are never deleted" "19" "$(psql_db -Atqc "SELECT count(*) FROM arena.leaderboard_snapshots")"

# Rerun: the cursor says complete; a fresh cursor finds nothing left.
backfill --delete --batch 500 >/dev/null
fresh="$(backfill --delete --batch 500 --cursor fresh.json | sed -n '/^{/,$p')"
assert_equal "a fresh pass deletes nothing" "0" \
  "$(node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(r.totals.deleted_entries))" <<<"$fresh")"

# A cursor written in count mode is refused by a delete run.
if backfill --delete --cursor entries-downsample-backfill.count.cursor.json >/dev/null 2>&1; then
  echo "a count-mode cursor was accepted by a delete run" >&2; exit 1
fi

# --partition limits the pass; an unknown one is refused.
if backfill --partition leaderboard_entries_y2025m01 --cursor p.json >/dev/null 2>&1; then
  echo "an unknown partition was accepted" >&2; exit 1
fi

echo "entries downsample backfill PG17 proof passed"
