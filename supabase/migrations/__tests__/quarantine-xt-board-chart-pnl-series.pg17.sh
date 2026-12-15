#!/usr/bin/env bash
# PG17 proof for 20261214210313_quarantine_xt_board_chart_pnl_series.sql (#1053).
#
# Proves, on a throwaway PostgreSQL 17 cluster with a fixture shaped like the
# production evidence (about 252k daily and 1.5k weekly XT pnl rows):
#   - every guard refuses and leaves both tables untouched: no XT roi series
#     yet, a row count outside the reviewed range, a value that is not a
#     decimal return, a currency other than USDT;
#   - the migration archives exactly the XT pnl rows of both tables, deletes
#     them, and changes nothing else (other metrics of XT, pnl of other
#     sources);
#   - a replay is a no-op; rows written back by an old parser after the batch
#     was archived are refused, not silently archived twice;
#   - the rollback restores both tables byte for byte and empties the batch,
#     a second rollback is a no-op, and the migration applies again.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
NAME=20261214210313_quarantine_xt_board_chart_pnl_series
MIGRATION="$ROOT_DIR/supabase/migrations/$NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$NAME.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
BATCH=20261214_xt_board_chart_pnl

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/xt-pnl-quarantine-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  if ((code != 0)) && [[ -f "$LOG_FILE" ]]; then tail -40 "$LOG_FILE" >&2 || true; fi
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

psql_as() {
  local role="$1"
  shift
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}
scalar() { psql_as postgres -Atqc "$1"; }
assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}
# md5 of both serving tables, and whether the quarantine table exists.
state() { scalar "SELECT fixture.state()"; }
refused_with() {
  local label="$1" needle="$2" before output
  before="$(state)"
  if output="$(psql_as postgres -q -f "$MIGRATION" 2>&1)"; then
    echo "$label: the migration was accepted" >&2
    exit 1
  fi
  grep -q "$needle" <<<"$output" || { echo "$label: unexpected refusal: $output" >&2; exit 1; }
  assert_equal "$label: refused and nothing changed" "$before" "$(state)"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated LOGIN NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

psql_as postgres -q >/dev/null <<'SQL'
CREATE SCHEMA arena;
CREATE SCHEMA fixture;

CREATE TABLE arena.sources (id int PRIMARY KEY, slug text NOT NULL UNIQUE);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id int NOT NULL REFERENCES arena.sources(id)
);
-- Column shapes and keys of 20260610223901. Production partitions the daily
-- table by month; two half-year partitions exercise the same code path.
CREATE TABLE arena.trader_series (
  trader_id bigint NOT NULL,
  timeframe smallint NOT NULL CHECK (timeframe IN (0, 7, 30, 90)),
  metric text NOT NULL,
  ts timestamptz NOT NULL,
  value numeric NOT NULL,
  currency text NOT NULL,
  PRIMARY KEY (trader_id, timeframe, metric, ts)
) PARTITION BY RANGE (ts);
CREATE TABLE arena.trader_series_y2026h2 PARTITION OF arena.trader_series
  FOR VALUES FROM ('2026-07-01') TO ('2027-01-01');
CREATE TABLE arena.trader_series_y2026h1 PARTITION OF arena.trader_series
  FOR VALUES FROM ('2026-01-01') TO ('2026-07-01');
CREATE TABLE arena.trader_series_weekly (
  trader_id bigint NOT NULL,
  timeframe smallint NOT NULL,
  metric text NOT NULL,
  week_start date NOT NULL,
  value numeric NOT NULL,
  currency text NOT NULL,
  PRIMARY KEY (trader_id, timeframe, metric, week_start)
);

INSERT INTO arena.sources VALUES (1, 'xt_futures'), (2, 'xt_spot'), (3, 'toobit_futures');
-- 2,000 xt_futures traders (1..2000), 80 xt_spot (3001..3080), 5 toobit.
INSERT INTO arena.traders SELECT g, 1 FROM generate_series(1, 2000) AS g;
INSERT INTO arena.traders SELECT 3000 + g, 2 FROM generate_series(1, 80) AS g;
INSERT INTO arena.traders SELECT 9000 + g, 3 FROM generate_series(1, 5) AS g;

-- Daily XT pnl: 2,000 traders x (7 + 30 + 89) points = 252,000 rows, decimal
-- returns between -1 and about 21.
INSERT INTO arena.trader_series
SELECT trader.id, tf.timeframe, 'pnl',
       timestamptz '2026-12-15 00:00+00' - make_interval(days => day.n),
       round((((trader.id * 31 + day.n * 7 + tf.timeframe) % 2242) / 100.0 - 1)::numeric, 4),
       'USDT'
FROM generate_series(1, 2000) AS trader(id)
CROSS JOIN (VALUES (7, 7), (30, 30), (90, 89)) AS tf(timeframe, points)
CROSS JOIN LATERAL generate_series(0, tf.points - 1) AS day(n);

-- Weekly XT pnl, June-July: 18 futures and 70 spot traders.
INSERT INTO arena.trader_series_weekly
SELECT trader.id, tf.timeframe, 'pnl', date '2026-06-01' + week.n * 7,
       round((((trader.id + week.n) % 300) / 100.0 - 0.99)::numeric, 4), 'USDT'
FROM (SELECT g AS id FROM generate_series(1, 18) AS g
      UNION ALL SELECT 3000 + g FROM generate_series(1, 70) AS g) AS trader
CROSS JOIN (VALUES (7), (30), (90)) AS tf(timeframe)
CROSS JOIN generate_series(0, 5) AS week(n);

-- Rows that must survive: another metric of XT, and pnl of another source
-- (real amounts in the thousands).
INSERT INTO arena.trader_series
SELECT g, 30, 'equity', timestamptz '2026-12-14 00:00+00', 1000 + g, 'USDT'
FROM generate_series(1, 50) AS g;
INSERT INTO arena.trader_series
SELECT 9000 + g, 30, 'pnl', timestamptz '2026-12-14 00:00+00', 12345.67 * g, 'USDT'
FROM generate_series(1, 5) AS g;
INSERT INTO arena.trader_series_weekly
SELECT 9000 + g, 30, 'pnl', date '2026-06-01', 9876.5 * g, 'USDT'
FROM generate_series(1, 5) AS g;

CREATE FUNCTION fixture.table_md5(p_table text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  EXECUTE format(
    'SELECT md5(COALESCE(string_agg(t::text, E''\n'' ORDER BY t::text), '''')) FROM %s AS t',
    p_table) INTO v;
  RETURN v;
END $$;
CREATE FUNCTION fixture.state() RETURNS text
LANGUAGE sql AS $$
  SELECT fixture.table_md5('arena.trader_series') || '/'
      || fixture.table_md5('arena.trader_series_weekly') || '/'
      || (to_regclass('arena.trader_series_quarantine') IS NOT NULL)::text
$$;
SQL

XT_PNL_DAILY="SELECT count(*) FROM arena.trader_series s JOIN arena.traders t ON t.id = s.trader_id
              WHERE t.source_id IN (1, 2) AND s.metric = 'pnl'"
XT_PNL_WEEKLY="SELECT count(*) FROM arena.trader_series_weekly s JOIN arena.traders t ON t.id = s.trader_id
               WHERE t.source_id IN (1, 2) AND s.metric = 'pnl'"
assert_equal 'fixture: daily xt pnl rows' 252000 "$(scalar "$XT_PNL_DAILY")"
assert_equal 'fixture: weekly xt pnl rows' 1584 "$(scalar "$XT_PNL_WEEKLY")"
ORIGINAL_WEEKLY="$(scalar "SELECT fixture.table_md5('arena.trader_series_weekly')")"

# 1. The new parser is not live: no XT roi series.
refused_with 'no xt roi series' 'parser is not live yet'

# From here the new parser has written roi rows (percent) for XT.
psql_as postgres -q <<'SQL'
INSERT INTO arena.trader_series
SELECT g, 7, 'roi', timestamptz '2026-12-15 00:00+00', 12.98, 'USDT'
FROM generate_series(1, 40) AS g;
SQL
WITH_ROI_DAILY="$(scalar "SELECT fixture.table_md5('arena.trader_series')")"

# 2. A value that is a real amount, in either table.
psql_as postgres -q -c "UPDATE arena.trader_series SET value = 2452.44
  WHERE trader_id = 7 AND timeframe = 7 AND metric = 'pnl' AND ts = '2026-12-15 00:00+00'"
refused_with 'a daily amount' 'a daily row is not a USDT-labelled decimal return'
psql_as postgres -q -c "UPDATE arena.trader_series AS s SET value = b.value
  FROM (SELECT round((((7 * 31 + 0 * 7 + 7) % 2242) / 100.0 - 1)::numeric, 4) AS value) AS b
  WHERE s.trader_id = 7 AND s.timeframe = 7 AND s.metric = 'pnl' AND s.ts = '2026-12-15 00:00+00'"
psql_as postgres -q -c "CREATE TABLE fixture.one AS SELECT * FROM arena.trader_series_weekly
  WHERE trader_id = 3001 AND timeframe = 30 AND week_start = '2026-06-01'"
psql_as postgres -q -c "UPDATE arena.trader_series_weekly SET value = -350
  WHERE trader_id = 3001 AND timeframe = 30 AND week_start = '2026-06-01'"
refused_with 'a weekly amount' 'a weekly row is not a USDT-labelled decimal return'
psql_as postgres -q -c "UPDATE arena.trader_series_weekly AS w SET value = o.value FROM fixture.one AS o
  WHERE w.trader_id = 3001 AND w.timeframe = 30 AND w.week_start = '2026-06-01'"

# 3. Another currency.
psql_as postgres -q -c "UPDATE arena.trader_series SET currency = 'USD'
  WHERE trader_id = 8 AND timeframe = 30 AND metric = 'pnl' AND ts = '2026-12-15 00:00+00'"
refused_with 'another currency' 'a daily row is not a USDT-labelled decimal return'
psql_as postgres -q -c "UPDATE arena.trader_series SET currency = 'USDT'
  WHERE trader_id = 8 AND timeframe = 30 AND metric = 'pnl' AND ts = '2026-12-15 00:00+00'"

# 4. Row counts outside the reviewed ranges.
psql_as postgres -q <<'SQL'
CREATE TABLE fixture.parked AS
  SELECT * FROM arena.trader_series WHERE metric = 'pnl' AND trader_id BETWEEN 1 AND 500;
DELETE FROM arena.trader_series WHERE metric = 'pnl' AND trader_id BETWEEN 1 AND 500;
SQL
refused_with 'too few daily rows' 'unexpected daily row count 189000'
psql_as postgres -q <<'SQL'
INSERT INTO arena.trader_series SELECT * FROM fixture.parked;
DROP TABLE fixture.parked;
CREATE TABLE fixture.parked AS
  SELECT * FROM arena.trader_series_weekly WHERE metric = 'pnl' AND trader_id > 3020 AND trader_id < 9000;
DELETE FROM arena.trader_series_weekly WHERE metric = 'pnl' AND trader_id > 3020 AND trader_id < 9000;
SQL
refused_with 'too few weekly rows' 'unexpected weekly row count 684'
psql_as postgres -q <<'SQL'
INSERT INTO arena.trader_series_weekly SELECT * FROM fixture.parked;
DROP TABLE fixture.parked;
SQL
assert_equal 'fixture restored after the refusals (daily)' "$WITH_ROI_DAILY" \
  "$(scalar "SELECT fixture.table_md5('arena.trader_series')")"
assert_equal 'fixture restored after the refusals (weekly)' "$ORIGINAL_WEEKLY" \
  "$(scalar "SELECT fixture.table_md5('arena.trader_series_weekly')")"

# 5. Apply.
psql_as postgres -q <<'SQL'
CREATE TABLE fixture.daily_before AS SELECT * FROM arena.trader_series;
CREATE TABLE fixture.weekly_before AS SELECT * FROM arena.trader_series_weekly;
SQL
psql_as postgres -q -f "$MIGRATION"
assert_equal 'no xt pnl row is left in the daily table' 0 "$(scalar "$XT_PNL_DAILY")"
assert_equal 'no xt pnl row is left in the weekly table' 0 "$(scalar "$XT_PNL_WEEKLY")"
assert_equal 'archived daily rows' 252000 \
  "$(scalar "SELECT count(*) FROM arena.trader_series_quarantine WHERE batch_id = '$BATCH' AND original_table = 'trader_series'")"
assert_equal 'archived weekly rows' 1584 \
  "$(scalar "SELECT count(*) FROM arena.trader_series_quarantine WHERE batch_id = '$BATCH' AND original_table = 'trader_series_weekly'")"
assert_equal 'archived rows carry their source' 'xt_futures:252324,xt_spot:1260' \
  "$(scalar "SELECT string_agg(slug || ':' || n, ',' ORDER BY slug) FROM (
       SELECT source_slug AS slug, count(*) AS n FROM arena.trader_series_quarantine
       WHERE batch_id = '$BATCH' GROUP BY 1) AS s")"
assert_equal 'what is left in the daily table is exactly the non-target rows' 0 \
  "$(scalar "SELECT count(*) FROM (
       (SELECT * FROM arena.trader_series EXCEPT
        SELECT b.* FROM fixture.daily_before b JOIN arena.traders t ON t.id = b.trader_id
         WHERE NOT (b.metric = 'pnl' AND t.source_id IN (1, 2)))
       UNION ALL
       (SELECT b.* FROM fixture.daily_before b JOIN arena.traders t ON t.id = b.trader_id
         WHERE NOT (b.metric = 'pnl' AND t.source_id IN (1, 2))
        EXCEPT SELECT * FROM arena.trader_series)) AS d")"
assert_equal 'kept: xt equity, xt roi and toobit pnl in the daily table' '50/40/5' \
  "$(scalar "SELECT (SELECT count(*) FROM arena.trader_series WHERE metric = 'equity') || '/' ||
                    (SELECT count(*) FROM arena.trader_series WHERE metric = 'roi') || '/' ||
                    (SELECT count(*) FROM arena.trader_series WHERE metric = 'pnl')")"
assert_equal 'kept: toobit pnl in the weekly table' 5 \
  "$(scalar "SELECT count(*) FROM arena.trader_series_weekly")"
assert_equal 'the archive is the deleted rows, value for value (daily)' 0 \
  "$(scalar "SELECT count(*) FROM (
       SELECT trader_id, timeframe, metric, point_at, value, currency FROM arena.trader_series_quarantine
        WHERE batch_id = '$BATCH' AND original_table = 'trader_series'
       EXCEPT
       SELECT b.trader_id, b.timeframe, b.metric, b.ts, b.value, b.currency FROM fixture.daily_before b) AS d")"
assert_equal 'the quarantine is closed to anon and authenticated' 'false/false/true' \
  "$(scalar "SELECT has_table_privilege('anon', 'arena.trader_series_quarantine', 'SELECT') || '/' ||
                    has_table_privilege('authenticated', 'arena.trader_series_quarantine', 'SELECT') || '/' ||
                    (SELECT relrowsecurity FROM pg_class WHERE oid = 'arena.trader_series_quarantine'::regclass)")"

# 6. Replay: nothing left to do.
AFTER="$(state)$(scalar "SELECT fixture.table_md5('arena.trader_series_quarantine')")"
psql_as postgres -q -f "$MIGRATION"
assert_equal 'a replay is a no-op' "$AFTER" \
  "$(state)$(scalar "SELECT fixture.table_md5('arena.trader_series_quarantine')")"

# 7. An old parser writes a pnl row back after the batch was archived.
psql_as postgres -q -c "INSERT INTO arena.trader_series VALUES (1, 7, 'pnl', '2026-12-16 00:00+00', 0.2, 'USDT')"
refused_with 'rows written back by an old parser' 'an old parser is still writing'
psql_as postgres -q -c "DELETE FROM arena.trader_series WHERE trader_id = 1 AND metric = 'pnl'"

# 8. Rollback restores both tables and empties the batch.
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'rollback restores the daily table' "$WITH_ROI_DAILY" \
  "$(scalar "SELECT fixture.table_md5('arena.trader_series')")"
assert_equal 'rollback restores the weekly table' "$ORIGINAL_WEEKLY" \
  "$(scalar "SELECT fixture.table_md5('arena.trader_series_weekly')")"
assert_equal 'rollback empties the batch' 0 \
  "$(scalar "SELECT count(*) FROM arena.trader_series_quarantine WHERE batch_id = '$BATCH'")"
BEFORE_SECOND="$(state)"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'a second rollback is a no-op' "$BEFORE_SECOND" "$(state)"

# 9. The migration applies again after the rollback.
psql_as postgres -q -f "$MIGRATION"
assert_equal 're-applied: no xt pnl row is left' '0/0' "$(scalar "$XT_PNL_DAILY")/$(scalar "$XT_PNL_WEEKLY")"
assert_equal 're-applied: archived rows' 253584 \
  "$(scalar "SELECT count(*) FROM arena.trader_series_quarantine WHERE batch_id = '$BATCH'")"

echo "quarantine-xt-board-chart-pnl-series.pg17: ok"
