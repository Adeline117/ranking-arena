#!/usr/bin/env bash

# Isolated PostgreSQL 17 proof for 20261215012620: arena_exchange_rankings
# returns the precomputed payload, equal to the unchanged live computation.
# Covers the preflight pin, equality per timeframe, the live fallback, refresh,
# grants, cron, refusal on replay and the idempotent rollback. Stub relations.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261215012620_exchange_rankings_precomputed.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261215012620_exchange_rankings_precomputed.rollback.sql"
# Production body before this migration, as restated by 20261214205040.
LIVE="$ROOT_DIR/supabase/migrations/20261214205040_promote_bitget_bots_window_rank_serving.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
OLD_BODY='90888d37fe02ce7a2d579dc30d53834d47d9ea7dc7f069641094caf93eb83ea5'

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

TMP_ROOT="$(mktemp -d /tmp/exchange-rankings-precomputed-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((55000 + ($$ % 3000)))}"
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

body_sha() {
  psql_db -Atqc "SELECT coalesce(encode(sha256(convert_to(prosrc, 'UTF8')), 'hex'), '-')
    FROM (SELECT 1) one LEFT JOIN pg_proc ON oid = to_regprocedure('$1')"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobname text NOT NULL, schedule text NOT NULL, command text NOT NULL);
CREATE FUNCTION cron.unschedule(p_name text) RETURNS boolean LANGUAGE sql AS
  $$ DELETE FROM cron.job WHERE jobname = p_name RETURNING true $$;
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint
  LANGUAGE sql AS $$ INSERT INTO cron.job VALUES (p_name, p_schedule, p_command) RETURNING 1::bigint $$;

CREATE SCHEMA arena;
CREATE TABLE arena.exchanges (id integer PRIMARY KEY, slug text, name text);
CREATE TABLE arena.sources (id integer PRIMARY KEY, slug text, exchange_id integer, product_type text,
  currency text, timeframes_derived integer[], serving_mode text, status text, meta jsonb);
CREATE TABLE arena.leaderboard_snapshots (id bigint PRIMARY KEY, source_id integer, timeframe integer,
  scraped_at timestamptz, count_check_passed boolean, actual_count integer);
CREATE TABLE arena.leaderboard_entries (snapshot_id bigint, trader_id bigint, headline_roi numeric);
CREATE TABLE arena.traders (id bigint PRIMARY KEY, trader_kind text);
CREATE TABLE arena.trader_stats (trader_id bigint, timeframe integer, copier_pnl numeric,
  PRIMARY KEY (trader_id, timeframe));
CREATE TABLE arena.sealed_stub (season_id text, filter_source text, source_as_of timestamptz);
CREATE FUNCTION arena.public_sealed_rank_sources()
  RETURNS TABLE (season_id text, filter_source text, source_as_of timestamptz)
  LANGUAGE sql STABLE AS $$ SELECT season_id, filter_source, source_as_of FROM arena.sealed_stub $$;

INSERT INTO arena.exchanges VALUES (1, 'binance', 'Binance'), (2, 'bitget', 'Bitget');
INSERT INTO arena.sources VALUES
  (10, 'binance_futures', 1, 'futures', 'USDT', '{}', 'serving', 'active', '{}'),
  (20, 'bitget_bots_futures', 2, 'futures', 'USDT', '{7}', 'serving', 'active', '{}'),
  (30, 'retired_source', 2, 'spot', 'USDT', '{}', 'legacy', 'active', '{}');
INSERT INTO arena.traders VALUES (1, 'human'), (2, 'human'), (3, 'bot'), (4, 'bot');
INSERT INTO arena.trader_stats VALUES (1, 30, 100), (2, 30, NULL), (3, 7, 5), (4, 7, 7);
INSERT INTO arena.sealed_stub
  SELECT tf || 'D', src, now()
  FROM unnest(ARRAY[7, 30, 90]) tf, unnest(ARRAY['binance_futures', 'bitget_bots_futures']) src;
INSERT INTO arena.leaderboard_snapshots VALUES
  (100, 10, 30, now() - interval '1 hour', true, 2),
  (101, 10, 7, now() - interval '1 hour', true, 2),
  (200, 20, 7, now() - interval '2 hours', true, 2),
  (201, 20, 7, now() - interval '3 hours', true, 1);
INSERT INTO arena.leaderboard_entries VALUES
  (100, 1, 12.5), (100, 2, -3), (101, 1, 4), (101, 2, NULL), (200, 3, 50), (200, 4, 60), (201, 3, 1);
SQL

# The production body, verbatim from 20261214205040, with the production grants.
{
  awk '/^CREATE OR REPLACE FUNCTION public.arena_exchange_rankings\(/,/^\$function\$;$/' "$LIVE"
  echo "GRANT EXECUTE ON FUNCTION public.arena_exchange_rankings(integer) TO anon, authenticated, service_role;"
} | psql_db -q >/dev/null
assert_equal "pre-migration body is the pinned production body" "$OLD_BODY" \
  "$(body_sha 'public.arena_exchange_rankings(integer)')"
LIVE_7="$(psql_db -Atqc "SELECT public.arena_exchange_rankings(7)::text")"
LIVE_30="$(psql_db -Atqc "SELECT public.arena_exchange_rankings(30)::text")"
LIVE_90="$(psql_db -Atqc "SELECT public.arena_exchange_rankings(90)::text")"
LIVE_14="$(psql_db -Atqc "SELECT public.arena_exchange_rankings(14)::text")"
assert_equal "fixture has two sources on 7D" "2" \
  "$(psql_db -Atqc "SELECT jsonb_array_length(public.arena_exchange_rankings(7)->'rows')")"

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "live body kept verbatim as the compute function" "$OLD_BODY" \
  "$(body_sha 'public.arena_exchange_rankings_compute(integer)')"
assert_equal "7D precomputed equals live" "$LIVE_7" "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(7)::text")"
assert_equal "30D precomputed equals live" "$LIVE_30" "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(30)::text")"
assert_equal "90D precomputed equals live" "$LIVE_90" "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(90)::text")"
assert_equal "other timeframe falls back to the live computation" "$LIVE_14" \
  "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(14)::text")"
assert_equal "three precomputed rows" "7,30,90" \
  "$(psql_db -Atqc "SELECT string_agg(timeframe::text, ',' ORDER BY timeframe) FROM public.exchange_rankings_precomputed")"

psql_db -qc "INSERT INTO arena.leaderboard_entries VALUES (101, 3, 9)" >/dev/null
assert_equal "served value is stable until refresh" "$LIVE_7" "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(7)::text")"
psql_db -qc "SELECT public.refresh_exchange_rankings_precomputed()" >/dev/null
assert_equal "refresh picks up the change" \
  "$(psql_db -Atqc "SELECT public.arena_exchange_rankings_compute(7)::text")" \
  "$(psql_db -Atqc "SELECT public.arena_exchange_rankings(7)::text")"
assert_equal "binance 7D now counts three traders" "3" "$(psql_db -Atqc "
  SELECT r->>'rankedTraders' FROM jsonb_array_elements(public.arena_exchange_rankings(7)->'rows') r
  WHERE r->>'source' = 'binance_futures'")"
assert_equal "refresh scheduled at :45 of odd hours" \
  "refresh-exchange-rankings-precomputed|45 1-23/2 * * *|SET statement_timeout = '5min'; SELECT public.refresh_exchange_rankings_precomputed();" \
  "$(psql_db -Atqc "SELECT string_agg(jobname || '|' || schedule || '|' || command, ';') FROM cron.job")"

assert_equal "anon reads the rankings" "2" \
  "$(psql_db -Atqc "SET ROLE anon; SELECT jsonb_array_length(public.arena_exchange_rankings(7)->'rows')")"
assert_equal "API roles keep EXECUTE on the public function" "t|t|t" "$(psql_db -Atqc "
  SELECT concat_ws('|', has_function_privilege('anon', 'public.arena_exchange_rankings(integer)', 'EXECUTE'),
    has_function_privilege('authenticated', 'public.arena_exchange_rankings(integer)', 'EXECUTE'),
    has_function_privilege('service_role', 'public.arena_exchange_rankings(integer)', 'EXECUTE'))")"
assert_equal "API roles may not call compute or refresh, nor read the view" "f|f|f|f" "$(psql_db -Atqc "
  SELECT concat_ws('|', has_function_privilege('anon', 'public.arena_exchange_rankings_compute(integer)', 'EXECUTE'),
    has_function_privilege('authenticated', 'public.refresh_exchange_rankings_precomputed()', 'EXECUTE'),
    has_table_privilege('anon', 'public.exchange_rankings_precomputed', 'SELECT'),
    has_table_privilege('service_role', 'public.exchange_rankings_precomputed', 'SELECT'))")"

if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse to run twice" >&2
  exit 1
fi
assert_equal "refused replay leaves the compute body" "$OLD_BODY" \
  "$(body_sha 'public.arena_exchange_rankings_compute(integer)')"

psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the production body" "$OLD_BODY" "$(body_sha 'public.arena_exchange_rankings(integer)')"
assert_equal "rollback removes compute, view, refresh function and job" "-|-|-|0" "$(psql_db -Atqc "
  SELECT concat_ws('|', coalesce(to_regprocedure('public.arena_exchange_rankings_compute(integer)')::text, '-'),
    coalesce(to_regclass('public.exchange_rankings_precomputed')::text, '-'),
    coalesce(to_regprocedure('public.refresh_exchange_rankings_precomputed()')::text, '-'),
    (SELECT count(*) FROM cron.job)::text)")"
assert_equal "anon still executes after rollback" "t" "$(psql_db -Atqc "
  SELECT has_function_privilege('anon', 'public.arena_exchange_rankings(integer)', 'EXECUTE')")"
psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "second rollback is a no-op" "$OLD_BODY" "$(body_sha 'public.arena_exchange_rankings(integer)')"
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply after rollback" "$OLD_BODY" "$(body_sha 'public.arena_exchange_rankings_compute(integer)')"

echo 'exchange rankings precomputed PostgreSQL 17 proof passed'
