#!/usr/bin/env bash
# PG17 proof for 20261215020055_small_board_tier_a_cadence_two_hours.sql (#1230).
#
# Proves on a throwaway PostgreSQL 17 cluster:
#   - a missing listed source, or a listed source whose cadence is neither the
#     reviewed 5 hours nor 2 hours, refuses the migration and changes nothing;
#   - the migration moves exactly the ten listed sources to 2 hours and leaves
#     every other source and every other column as it was;
#   - a replay is a no-op, and a mix of 5 hour and 2 hour rows converges;
#   - the rollback puts the ten back to 5 hours, leaves a cadence that was
#     changed to something else afterwards alone, and is a no-op when repeated.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
NAME=20261215020055_small_board_tier_a_cadence_two_hours
MIGRATION="$ROOT_DIR/supabase/migrations/$NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$NAME.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/small-board-cadence-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((40000 + ($$ % 8000)))}"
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
state() { scalar "SELECT md5(string_agg(s::text, E'\n' ORDER BY s.id)) FROM arena.sources AS s"; }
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
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

psql_as postgres -q >/dev/null <<'SQL'
CREATE SCHEMA arena;
-- The columns of 20260610223356 this migration can reach, with their defaults.
CREATE TABLE arena.sources (
  id int PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active',
  fetch_region text NOT NULL DEFAULT 'local',
  cadence_tier_a interval NOT NULL DEFAULT '5 hours',
  cadence_tier_b interval NOT NULL DEFAULT '5 hours',
  cadence_tier_d interval NOT NULL DEFAULT '2 hours',
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);
INSERT INTO arena.sources (id, slug) VALUES
  (1, 'kucoin_futures'), (2, 'okx_futures'), (3, 'okx_spot'), (4, 'lbank_futures'),
  (5, 'phemex_futures'), (6, 'bitget_cfd'), (7, 'blofin_futures'), (8, 'blofin_spot'),
  (9, 'htx_futures'), (10, 'gate_cfd'),
  -- Not listed: large boards and one with its own cadence.
  (11, 'bybit_mt5'), (12, 'binance_futures'), (13, 'htx_spot'), (14, 'gate_futures');
INSERT INTO arena.sources (id, slug, cadence_tier_a) VALUES (15, 'bitfinex', '12 hours');
SQL

LISTED="'kucoin_futures','okx_futures','okx_spot','lbank_futures','phemex_futures','bitget_cfd','blofin_futures','blofin_spot','htx_futures','gate_cfd'"
ORIGINAL="$(state)"
OTHERS="SELECT md5(string_agg(s::text, E'\n' ORDER BY s.id)) FROM arena.sources AS s WHERE s.slug NOT IN ($LISTED)"
OTHERS_BEFORE="$(scalar "$OTHERS")"

# 1. A listed source is missing.
psql_as postgres -q -c "UPDATE arena.sources SET slug = 'kucoin_futures_x' WHERE slug = 'kucoin_futures'"
refused_with 'a listed source is missing' 'missing sources {kucoin_futures}'
psql_as postgres -q -c "UPDATE arena.sources SET slug = 'kucoin_futures' WHERE slug = 'kucoin_futures_x'"

# 2. A listed source has a cadence someone set on purpose.
psql_as postgres -q -c "UPDATE arena.sources SET cadence_tier_a = '12 hours' WHERE slug = 'gate_cfd'"
refused_with 'a listed source has another cadence' 'unexpected cadence_tier_a (gate_cfd=12:00:00)'
psql_as postgres -q -c "UPDATE arena.sources SET cadence_tier_a = '5 hours' WHERE slug = 'gate_cfd'"
assert_equal 'fixture restored after the refusals' "$ORIGINAL" "$(state)"

# 3. Apply, from a mix: one listed source is already at 2 hours.
psql_as postgres -q -c "UPDATE arena.sources SET cadence_tier_a = '2 hours' WHERE slug = 'okx_spot'"
psql_as postgres -q -f "$MIGRATION"
assert_equal 'the ten listed sources are at 2 hours' '10' \
  "$(scalar "SELECT count(*) FROM arena.sources WHERE slug IN ($LISTED) AND cadence_tier_a = interval '2 hours'")"
assert_equal 'no other source changed' "$OTHERS_BEFORE" "$(scalar "$OTHERS")"
assert_equal 'only cadence_tier_a changed on the listed sources' '10' \
  "$(scalar "SELECT count(*) FROM arena.sources WHERE slug IN ($LISTED)
              AND cadence_tier_b = interval '5 hours' AND cadence_tier_d = interval '2 hours'
              AND status = 'active' AND fetch_region = 'local' AND meta = '{}'::jsonb")"
assert_equal 'unlisted cadences are as they were' 'binance_futures=05:00:00,bitfinex=12:00:00,bybit_mt5=05:00:00,gate_futures=05:00:00,htx_spot=05:00:00' \
  "$(scalar "SELECT string_agg(slug || '=' || cadence_tier_a, ',' ORDER BY slug) FROM arena.sources WHERE slug NOT IN ($LISTED)")"

# 4. Replay.
APPLIED="$(state)"
psql_as postgres -q -f "$MIGRATION"
assert_equal 'a replay is a no-op' "$APPLIED" "$(state)"

# 5. Rollback: back to 5 hours, except a cadence changed afterwards.
psql_as postgres -q -c "UPDATE arena.sources SET cadence_tier_a = '1 hour' WHERE slug = 'htx_futures'"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'rollback puts nine back to 5 hours' '9' \
  "$(scalar "SELECT count(*) FROM arena.sources WHERE slug IN ($LISTED) AND cadence_tier_a = interval '5 hours'")"
assert_equal 'rollback leaves a later cadence alone' '01:00:00' \
  "$(scalar "SELECT cadence_tier_a FROM arena.sources WHERE slug = 'htx_futures'")"
assert_equal 'rollback did not touch the other sources' "$OTHERS_BEFORE" "$(scalar "$OTHERS")"
ROLLED="$(state)"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'a second rollback is a no-op' "$ROLLED" "$(state)"

# 6. The migration refuses that later cadence rather than overwrite it.
refused_with 'a cadence changed after the rollback' 'unexpected cadence_tier_a (htx_futures=01:00:00)'
psql_as postgres -q -c "UPDATE arena.sources SET cadence_tier_a = '5 hours' WHERE slug = 'htx_futures'"
assert_equal 'back to the original state' "$ORIGINAL" "$(state)"
psql_as postgres -q -f "$MIGRATION"
assert_equal 're-applied after the rollback' '10' \
  "$(scalar "SELECT count(*) FROM arena.sources WHERE slug IN ($LISTED) AND cadence_tier_a = interval '2 hours'")"

echo "small-board-tier-a-cadence-two-hours.pg17: ok"
