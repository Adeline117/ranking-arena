#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for 20261130143128_hero_stats_by_rank_board:
# public.get_hero_stats_by_rank_board() returns the get_hero_stats() counts per
# public_ranked_leaderboard.rank_board (#728).
#
#   1. The fixture installs get_hero_stats() with the body 20261124225312
#      installs (digest checked) over a stand-in public_ranked_leaderboard
#      that has the columns the two functions read (season_id, source,
#      idle_window, rank_board). The view's row policy is not what this proof
#      is about; both functions read the same view.
#   2. The migration runs as a NOSUPERUSER postgres role (as on Supabase).
#   3. Split off (every rank_board NULL): exactly one row, NULL board, equal to
#      get_hero_stats(); idle rows and other seasons are not counted.
#   4. Split on: one 'usd' and one 'usdx' row; trader counts add up to
#      get_hero_stats().trader_count, each board counts only its own sources.
#   5. Owner, SECURITY DEFINER, STABLE, configuration (search_path plus
#      statement_timeout=5s), result type, ACL and comment are the reviewed
#      ones; anon can execute it and cannot read the table under the view;
#      get_hero_stats() is untouched.
#   6. Replay changes nothing.
#   7. Drift (no rank_board column, no idle_window column, an unreviewed
#      existing body, an extra grant, another owner) makes the whole migration
#      refuse and leaves everything as it was.
#   8. An empty board returns no row.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261130143128_hero_stats_by_rank_board.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

HERO_BODY_SHA256='9cfaca2859c780d4ae0b2c886a4f1c0f5cf48accb5341ff3308710a132528b4b'
NEW_BODY_SHA256='f758b4b8a6f63506a121071bb5b22d88d097943d1207e723e3f432a5d03f8260'
REVIEWED_ACL='{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
CONFIG_5S='{"search_path=pg_catalog, pg_temp",statement_timeout=5s}'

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

TMP_ROOT="$(mktemp -d /tmp/hero-stats-by-board-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -60 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

DB=postgres
psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U postgres -d "$DB" "$@"
}
psql_admin() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d postgres "$@"
}

expect_eq() {
  local label="$1" actual="$2" expected="$3"
  if [[ "$actual" != "$expected" ]]; then
    echo "$label drifted:" >&2
    echo "  expected: $expected" >&2
    echo "  actual:   $actual" >&2
    exit 1
  fi
}

proc_field() {
  local signature="$1" expression="$2"
  psql_cmd -Atqc "
    SELECT $expression
    FROM pg_catalog.pg_proc AS procedure_row
    WHERE procedure_row.oid = pg_catalog.to_regprocedure('$signature');
  "
}
body_sha256() {
  proc_field "$1" "pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(procedure_row.prosrc, 'UTF8')), 'hex')"
}
# Everything about a function, body digest included.
function_state() {
  proc_field "$1" "pg_catalog.concat_ws('|',
      procedure_row.oid::pg_catalog.text,
      pg_catalog.pg_get_userbyid(procedure_row.proowner),
      (SELECT lanname FROM pg_catalog.pg_language WHERE oid = procedure_row.prolang),
      procedure_row.prokind, procedure_row.prosecdef, procedure_row.provolatile,
      procedure_row.proparallel, procedure_row.proisstrict, procedure_row.proleakproof,
      pg_catalog.pg_get_function_result(procedure_row.oid),
      procedure_row.proconfig::pg_catalog.text,
      procedure_row.proacl::pg_catalog.text,
      COALESCE(pg_catalog.obj_description(procedure_row.oid, 'pg_proc'), '<no comment>'),
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(procedure_row.prosrc, 'UTF8')), 'hex'))"
}

# The functions as the website calls them.
hero_stats() {
  psql_cmd -Atqc "SET ROLE anon; SELECT exchange_count || '|' || trader_count FROM public.get_hero_stats()" | tail -1
}
hero_stats_by_board() {
  psql_cmd -Atqc "
    SET ROLE anon;
    SELECT pg_catalog.string_agg(
      COALESCE(rank_board, '<null>') || ':' || exchange_count || '|' || trader_count, ',')
    FROM public.get_hero_stats_by_rank_board();
  " | tail -1
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" \
  -D "$DATA_DIR" \
  -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" \
  -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE CREATEDB NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
CREATE ROLE other_owner NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role, other_owner TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL
if [[ "$(psql_cmd -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# 1. The stand-in view (before 20261130114329: no rank_board) and
#    get_hero_stats() exactly as 20261124225312 installs it.
psql_cmd -q <<'SQL'
GRANT CREATE ON SCHEMA public TO other_owner;
CREATE TABLE public.served_rows (
  id integer PRIMARY KEY,
  season_id text NOT NULL,
  source text NOT NULL,
  idle_window boolean NOT NULL,
  rank_board text
);
REVOKE ALL ON TABLE public.served_rows FROM PUBLIC, anon, authenticated, service_role;

CREATE VIEW public.public_ranked_leaderboard WITH (security_barrier = true) AS
  SELECT served.season_id, served.source, served.idle_window
  FROM public.served_rows AS served;
REVOKE ALL ON TABLE public.public_ranked_leaderboard
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.public_ranked_leaderboard TO anon, authenticated, service_role;

CREATE FUNCTION public.get_hero_stats()
RETURNS TABLE(exchange_count bigint, trader_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '5s'
AS $function$
  SELECT pg_catalog.count(DISTINCT ranked.source), pg_catalog.count(*)
  FROM public.public_ranked_leaderboard AS ranked
  WHERE ranked.season_id = '90D'
    AND NOT ranked.idle_window;
$function$;
REVOKE ALL ON FUNCTION public.get_hero_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hero_stats() TO anon, authenticated, service_role;
SQL
expect_eq "get_hero_stats() is the body 20261124225312 installs" \
  "$(body_sha256 'public.get_hero_stats()')" "$HERO_BODY_SHA256"

# Databases for the drift cases, copied before the view gains rank_board.
for drift_db in drift_no_rank_board drift_no_idle drift_body drift_acl drift_owner; do
  psql_admin -q -c "CREATE DATABASE $drift_db TEMPLATE postgres OWNER postgres"
done

# The view gains rank_board as its last column (as 20261130114329 does).
add_rank_board() {
  psql_cmd -q <<'SQL'
CREATE OR REPLACE VIEW public.public_ranked_leaderboard WITH (security_barrier = true) AS
  SELECT served.season_id, served.source, served.idle_window, served.rank_board
  FROM public.served_rows AS served;
SQL
}
add_rank_board
HERO_BEFORE="$(function_state 'public.get_hero_stats()')"

# Served rows: 90D on four sources (two of them USDx), with idle rows, and a
# 7D row that must not be counted.
psql_cmd -q <<'SQL'
INSERT INTO public.served_rows (id, season_id, source, idle_window) VALUES
  (1,  '90D', 'bybit',     false),
  (2,  '90D', 'bybit',     false),
  (3,  '90D', 'okx',       false),
  (4,  '90D', 'okx',       false),
  (5,  '90D', 'okx',       true),
  (6,  '90D', 'gate_cfd',  false),
  (7,  '90D', 'bybit_mt5', false),
  (8,  '90D', 'bybit_mt5', false),
  (9,  '90D', 'bybit_mt5', true),
  -- a source served through idle rows only is not a board
  (10, '90D', 'xt',        true),
  (11, '7D',  'gateio',    false),
  (12, '7D',  'gate_cfd',  false);
SQL

# 2. The migration, as the non-superuser postgres role.
psql_cmd -q -f "$MIGRATION"

# 3. Split off: one NULL row equal to get_hero_stats().
expect_eq "split off: get_hero_stats()" "$(hero_stats)" "4|7"
expect_eq "split off: one row, NULL board, equal to get_hero_stats()" \
  "$(hero_stats_by_board)" "<null>:4|7"

# 4. Split on: the rerank stamps every row of the season.
psql_cmd -q <<'SQL'
UPDATE public.served_rows
SET rank_board = CASE WHEN source IN ('gate_cfd', 'bybit_mt5') THEN 'usdx' ELSE 'usd' END;
SQL
expect_eq "split on: get_hero_stats() still counts both boards" "$(hero_stats)" "4|7"
expect_eq "split on: one row per board" "$(hero_stats_by_board)" "usd:2|4,usdx:2|3"
expect_eq "split on: board trader counts add up to get_hero_stats()" \
  "$(psql_cmd -Atqc "SET ROLE anon; SELECT (SELECT pg_catalog.sum(trader_count) FROM public.get_hero_stats_by_rank_board()) = (SELECT trader_count FROM public.get_hero_stats())" | tail -1)" \
  "t"

# 5. The reviewed definition; get_hero_stats() untouched.
expect_eq "body digest" "$(body_sha256 'public.get_hero_stats_by_rank_board()')" "$NEW_BODY_SHA256"
expect_eq "owner, language, kind, security definer, volatility" \
  "$(proc_field 'public.get_hero_stats_by_rank_board()' "pg_catalog.concat_ws('|', pg_catalog.pg_get_userbyid(proowner), (SELECT lanname FROM pg_catalog.pg_language WHERE oid = prolang), prokind, prosecdef, provolatile, proretset)")" \
  "postgres|sql|f|t|s|t"
expect_eq "result type" \
  "$(proc_field 'public.get_hero_stats_by_rank_board()' "pg_catalog.pg_get_function_result(oid)")" \
  "TABLE(rank_board text, exchange_count bigint, trader_count bigint)"
expect_eq "configuration" \
  "$(proc_field 'public.get_hero_stats_by_rank_board()' "proconfig::pg_catalog.text")" "$CONFIG_5S"
expect_eq "ACL" \
  "$(proc_field 'public.get_hero_stats_by_rank_board()' "proacl::pg_catalog.text")" "$REVIEWED_ACL"
expect_eq "comment" \
  "$(proc_field 'public.get_hero_stats_by_rank_board()' "pg_catalog.obj_description(oid, 'pg_proc') IS NOT NULL")" "t"
expect_eq "anon, authenticated and service_role can execute it; PUBLIC cannot" \
  "$(psql_cmd -Atqc "SELECT pg_catalog.string_agg(role_name || '=' || pg_catalog.has_function_privilege(role_name, 'public.get_hero_stats_by_rank_board()', 'EXECUTE'), ',' ORDER BY role_name) FROM pg_catalog.unnest(ARRAY['anon','authenticated','service_role','other_owner']) AS role_name")" \
  "anon=true,authenticated=true,other_owner=false,service_role=true"
if psql_cmd -Atqc "SET ROLE anon; SELECT pg_catalog.count(*) FROM public.served_rows" >/dev/null 2>&1; then
  echo "anon can read the table under the view directly" >&2
  exit 1
fi
expect_eq "get_hero_stats() is untouched" "$(function_state 'public.get_hero_stats()')" "$HERO_BEFORE"

# 6. Replay changes nothing.
NEW_STATE="$(function_state 'public.get_hero_stats_by_rank_board()')"
psql_cmd -q -f "$MIGRATION"
expect_eq "replay" "$(function_state 'public.get_hero_stats_by_rank_board()')" "$NEW_STATE"
expect_eq "replay: get_hero_stats() untouched" "$(function_state 'public.get_hero_stats()')" "$HERO_BEFORE"

# 8. An empty board returns no row (the website then shows no percentile).
psql_cmd -q -c "DELETE FROM public.served_rows WHERE season_id = '90D'"
expect_eq "empty board" "$(hero_stats_by_board)" ""

# 7. Drift: each case must refuse and leave the database as it was.
refuses() {
  local label="$1" expected_message="$2" output state_before
  state_before="$(function_state 'public.get_hero_stats_by_rank_board()')"
  if output="$(psql_cmd -q -f "$MIGRATION" 2>&1)"; then
    echo "$label: the migration ran against a drifted database" >&2
    exit 1
  fi
  if [[ "$output" != *"$expected_message"* ]]; then
    echo "$label: refused for an unexpected reason:" >&2
    echo "$output" >&2
    exit 1
  fi
  expect_eq "$label left get_hero_stats_by_rank_board() as it was" \
    "$(function_state 'public.get_hero_stats_by_rank_board()')" "$state_before"
  expect_eq "$label left get_hero_stats() alone" \
    "$(function_state 'public.get_hero_stats()')" "$(HERO_DB_STATE)"
}
HERO_DB_STATE() { function_state 'public.get_hero_stats()'; }

# 7a. 20261130114329 not applied: the view has no rank_board.
DB=drift_no_rank_board
refuses "no rank_board column" "has no text rank_board column"
expect_eq "no rank_board column: nothing created" \
  "$(psql_cmd -Atqc "SELECT pg_catalog.to_regprocedure('public.get_hero_stats_by_rank_board()') IS NULL")" "t"

# 7b. The view without idle_window.
DB=drift_no_idle
psql_cmd -q <<'SQL'
DROP FUNCTION public.get_hero_stats();
DROP VIEW public.public_ranked_leaderboard;
CREATE VIEW public.public_ranked_leaderboard WITH (security_barrier = true) AS
  SELECT served.season_id, served.source, served.rank_board
  FROM public.served_rows AS served;
SQL
HERO_DB_STATE() { echo ""; }
refuses "no idle_window column" "has no boolean idle_window column"
HERO_DB_STATE() { function_state 'public.get_hero_stats()'; }

# 7c. A function of that name with an unreviewed body (counts every season).
DB=drift_body
add_rank_board
psql_cmd -q <<'SQL'
CREATE FUNCTION public.get_hero_stats_by_rank_board()
RETURNS TABLE(rank_board text, exchange_count bigint, trader_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET statement_timeout = '5s'
AS $function$
  SELECT ranked.rank_board, pg_catalog.count(DISTINCT ranked.source), pg_catalog.count(*)
  FROM public.public_ranked_leaderboard AS ranked
  GROUP BY ranked.rank_board;
$function$;
REVOKE ALL ON FUNCTION public.get_hero_stats_by_rank_board() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hero_stats_by_rank_board() TO anon, authenticated, service_role;
SQL
refuses "unreviewed body" "is not the reviewed definition"

# 7d. The reviewed function with an extra grant to PUBLIC.
DB=drift_acl
add_rank_board
psql_cmd -q -f "$MIGRATION"
psql_cmd -q -c "GRANT EXECUTE ON FUNCTION public.get_hero_stats_by_rank_board() TO PUBLIC"
refuses "extra grant" "is not the reviewed definition"

# 7e. The reviewed function owned by another role.
DB=drift_owner
add_rank_board
psql_cmd -q -f "$MIGRATION"
psql_cmd -q -c "ALTER FUNCTION public.get_hero_stats_by_rank_board() OWNER TO other_owner"
refuses "another owner" "is not the reviewed definition"

echo "hero_stats_by_rank_board PG17 proof passed"
