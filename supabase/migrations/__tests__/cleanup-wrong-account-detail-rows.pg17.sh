#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261227202100_cleanup_wrong_account_detail_rows_per_trader
# (#1676), on a minimal fixture of the five relations it reads or writes.
#   delete   - positions, position history and copier records of bitget_spot,
#              bitget_cfd and blofin_spot are deleted; rows of other sources,
#              the traders and the sources stay.
#   replay   - a second run deletes nothing and does not fail.
#   verified - one verified position-history row of these sources: the
#              migration fails and no row of any table is deleted.
#   bound    - more than 25,000 selected rows: fails, nothing deleted.
#   absent   - none of the three sources exists: no-op.
# The fixture carries the production row guard of position_history (a DELETE
# of a verified row raises), so the refusal is not the only protection tested.
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql"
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

TMP_ROOT="$(mktemp -d /tmp/cleanup-wrong-account-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((42000 + ($$ % 4000)))}"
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
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

# positions|history|copiers for the three sources, then for the control source.
counts() {
  psql_cmd -Atqc "
    SELECT pg_catalog.string_agg(n::text, '|' ORDER BY ord) FROM (
      SELECT 1 AS ord, pg_catalog.count(*) AS n FROM arena.positions_current p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id IN (2, 3, 22)
      UNION ALL SELECT 2, pg_catalog.count(*) FROM arena.position_history p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id IN (2, 3, 22)
      UNION ALL SELECT 3, pg_catalog.count(*) FROM arena.copier_records p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id IN (2, 3, 22)
      UNION ALL SELECT 4, pg_catalog.count(*) FROM arena.positions_current p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id = 1
      UNION ALL SELECT 5, pg_catalog.count(*) FROM arena.position_history p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id = 1
      UNION ALL SELECT 6, pg_catalog.count(*) FROM arena.copier_records p JOIN arena.traders t ON t.id = p.trader_id WHERE t.source_id = 1
    ) AS c"
}

seed() {
  psql_cmd -q <<'SQL'
TRUNCATE arena.positions_current, arena.copier_records;
ALTER TABLE arena.position_history DISABLE TRIGGER USER;
DELETE FROM arena.position_history;
ALTER TABLE arena.position_history ENABLE TRIGGER USER;
DELETE FROM arena.traders;
DELETE FROM arena.sources;
INSERT INTO arena.sources (id, slug) VALUES
  (1, 'bitget_futures'), (2, 'bitget_spot'), (3, 'bitget_cfd'), (22, 'blofin_spot');
INSERT INTO arena.traders (id, source_id) VALUES (10, 1), (20, 2), (21, 2), (30, 3), (40, 22);
INSERT INTO arena.positions_current (trader_id, symbol, side)
  SELECT t, 'BTCUSDT_UMCBL', s FROM unnest(ARRAY[10, 20, 21]) AS t, unnest(ARRAY['long', 'short']) AS s;
ALTER TABLE arena.position_history DISABLE TRIGGER USER;
INSERT INTO arena.position_history (trader_id, closed_at, dedupe_hash)
  SELECT t, now() - make_interval(days => g), 'h-' || t || '-' || g
    FROM unnest(ARRAY[10, 20, 21, 30, 40]) AS t, generate_series(1, 5) AS g;
ALTER TABLE arena.position_history ENABLE TRIGGER USER;
INSERT INTO arena.copier_records (trader_id, ts, dedupe_hash)
  SELECT t, now() - make_interval(days => g), 'c-' || t || '-' || g
    FROM unnest(ARRAY[10, 20, 30, 40]) AS t, generate_series(1, 3) AS g;
SQL
}

"$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth=trust --encoding=UTF8 --locale=C >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" -o "-k $SOCKET_DIR -p $PORT -c listen_addresses=''" -w start >/dev/null

psql_cmd -q <<'SQL'
CREATE SCHEMA arena;
-- smallint as in production (20260610223356, 20260610223752).
CREATE TABLE arena.sources (id smallint PRIMARY KEY, slug text NOT NULL UNIQUE);
CREATE TABLE arena.traders (id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources (id));
CREATE TABLE arena.positions_current (
  trader_id bigint NOT NULL, symbol text NOT NULL, side text NOT NULL,
  PRIMARY KEY (trader_id, symbol, side));
CREATE TABLE arena.position_history (
  trader_id bigint NOT NULL, closed_at timestamptz NOT NULL, dedupe_hash text NOT NULL,
  verified_publication_id bigint);
CREATE INDEX ON arena.position_history (trader_id, closed_at DESC);
CREATE TABLE arena.copier_records (trader_id bigint NOT NULL, ts timestamptz NOT NULL, dedupe_hash text NOT NULL);
CREATE INDEX ON arena.copier_records (trader_id, ts DESC);
-- The DELETE branch of the production guard (20260804041000).
CREATE FUNCTION arena.protect_verified_position_history_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $guard$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.verified_publication_id IS NOT NULL THEN
      RAISE EXCEPTION 'verified position-history rows are immutable' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'position-history write refused: %', TG_OP USING ERRCODE = '55000';
END
$guard$;
CREATE TRIGGER protect_verified_position_history_before_write
BEFORE INSERT OR UPDATE OR DELETE ON arena.position_history
FOR EACH ROW EXECUTE FUNCTION arena.protect_verified_position_history_row();
SQL

# delete
seed
assert_equal 'fixture before' '4|20|9|2|5|3' "$(counts)"
psql_cmd -q -f "$MIGRATION"
assert_equal 'three sources emptied, control source kept' '0|0|0|2|5|3' "$(counts)"
assert_equal 'traders and sources kept' '5|4' \
  "$(psql_cmd -Atqc "SELECT (SELECT count(*) FROM arena.traders) || '|' || (SELECT count(*) FROM arena.sources)")"

# replay
psql_cmd -q -f "$MIGRATION"
assert_equal 'second run deletes nothing' '0|0|0|2|5|3' "$(counts)"

# verified
seed
psql_cmd -q -c "ALTER TABLE arena.position_history DISABLE TRIGGER USER" \
  -c "UPDATE arena.position_history SET verified_publication_id = 7 WHERE dedupe_hash = 'h-30-2'" \
  -c "ALTER TABLE arena.position_history ENABLE TRIGGER USER"
if output="$(psql_cmd -q -f "$MIGRATION" 2>&1)"; then
  echo 'verified row: expected the migration to fail' >&2
  exit 1
fi
[[ "$output" == *'1 verified position-history row(s)'* ]] || { echo "verified row: unexpected error: $output" >&2; exit 1; }
echo 'ok: verified row refuses the migration'
assert_equal 'refusal deleted nothing' '4|20|9|2|5|3' "$(counts)"

# bound
seed
psql_cmd -q -c "INSERT INTO arena.copier_records (trader_id, ts, dedupe_hash)
  SELECT 20, now(), 'bulk-' || g FROM generate_series(1, 25000) AS g"
if output="$(psql_cmd -q -f "$MIGRATION" 2>&1)"; then
  echo 'bound: expected the migration to fail' >&2
  exit 1
fi
[[ "$output" == *'more than the 25000 expected'* ]] || { echo "bound: unexpected error: $output" >&2; exit 1; }
echo 'ok: more than 25,000 rows refuses the migration'
assert_equal 'bound refusal deleted nothing' '4|20|25009|2|5|3' "$(counts)"

# absent
seed
psql_cmd -q -c "TRUNCATE arena.positions_current, arena.copier_records" \
  -c "ALTER TABLE arena.position_history DISABLE TRIGGER USER" \
  -c "DELETE FROM arena.position_history WHERE trader_id <> 10" \
  -c "ALTER TABLE arena.position_history ENABLE TRIGGER USER" \
  -c "DELETE FROM arena.traders WHERE source_id <> 1" \
  -c "DELETE FROM arena.sources WHERE id <> 1"
psql_cmd -q -f "$MIGRATION"
assert_equal 'no source: control history kept' '5' \
  "$(psql_cmd -Atqc 'SELECT count(*) FROM arena.position_history')"

echo 'PASS cleanup-wrong-account-detail-rows.pg17'
