#!/usr/bin/env bash

# Isolated PostgreSQL 17 proof for 20261214214314: the search RPCs read the
# published identities (public.search_published_identities) with
# extensions.similarity qualified. Covers the preflight pin, the old bodies'
# production failure, ordering, filters, did-you-mean, refresh, grants, cron,
# refusal on replay and the verbatim rollback. Stub relations only.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261214214314_search_reads_published_identities.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261214214314_search_reads_published_identities.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
OLD_FUZZY='9c898d7eb9d2c039f98ff00e08256577bb58cdb35c8d2c2ec0eb3bedd3d63a5c'
OLD_DYM='b863e7c0cd79a422a493dcec0e97fed12175cb6dfe0c2257e04361feb6c00f13'
NEW_FUZZY='fd90c1d326c81a2adee432920dd5a8ca319b645935a4aff321bc2e99793d7d11'
NEW_DYM='52793ebfd1dbe18088011a491de2c17160d2de831bf342f11a49b201e2d3a89c'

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

TMP_ROOT="$(mktemp -d /tmp/search-published-identities-pg17.XXXXXX)"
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

shas() {
  psql_db -Atqc "SELECT string_agg(encode(sha256(convert_to(prosrc, 'UTF8')), 'hex'), ',' ORDER BY proname DESC)
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('search_traders_fuzzy', 'search_did_you_mean')"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
-- As in production: pg_trgm lives in the extensions schema.
CREATE SCHEMA extensions;
CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
-- pg_cron stand-in.
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobname text NOT NULL, schedule text NOT NULL, command text NOT NULL);
CREATE FUNCTION cron.unschedule(p_name text) RETURNS boolean LANGUAGE sql AS
  $$ DELETE FROM cron.job WHERE jobname = p_name RETURNING true $$;
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint
  LANGUAGE sql AS $$ INSERT INTO cron.job VALUES (p_name, p_schedule, p_command) RETURNING 1::bigint $$;
-- Relations the old bodies read.
CREATE TABLE public.trader_sources (source text, source_trader_id text, handle text, avatar_url text);
CREATE TABLE public.leaderboard_ranks (season_id text, source text, source_trader_id text, arena_score numeric,
  roi numeric, pnl numeric, rank integer, followers integer, trader_type text);
INSERT INTO public.trader_sources VALUES ('binance_futures', 'old1', 'FrozenOnly', NULL);
-- Published leaderboard stand-in (a view in production).
CREATE TABLE public.public_ranked_leaderboard (season_id text, source text, source_trader_id text, handle text,
  avatar_url text, trader_type text, arena_score numeric, roi numeric, pnl numeric, rank integer,
  followers integer, computed_at timestamptz);
INSERT INTO public.public_ranked_leaderboard VALUES
  ('7D',  'binance_futures', 'b1', 'Paddy Bell', 'https://a/b1', NULL, 10, 900, 50, 285, 3, '2026-12-15 04:00Z'),
  ('90D', 'binance_futures', 'b1', 'Paddy Bell', 'https://a/b1', NULL, 77, 120, 4000, 12, 40, '2026-12-15 02:00Z'),
  ('30D', 'binance_futures', 'b2', 'Padfoot', NULL, NULL, 20, 5, 5, 900, 0, '2026-12-15 04:00Z'),
  ('7D',  'xt', 'x9', 'Paddy Belle', NULL, 'bot', 5, 1, 1, 50, 0, '2026-12-15 04:00Z'),
  ('90D', 'gmx', '0xabc', NULL, NULL, NULL, 40, 1, 1, 7, 0, '2026-12-15 04:00Z');
SQL

# concat_ws skips NULLs (non-90D identities carry no 90D fields).
# Production bodies before this migration, verbatim from the rollback file.
sed -n '/^CREATE OR REPLACE FUNCTION public.search_traders_fuzzy/,/^\$function\$;$/p;/^CREATE OR REPLACE FUNCTION public.search_did_you_mean/,/^\$function\$;$/p' "$ROLLBACK" | psql_db -q >/dev/null
assert_equal "pre-migration bodies are the pinned production bodies" "$OLD_FUZZY,$OLD_DYM" "$(shas)"
if psql_db -qc "SELECT * FROM public.search_traders_fuzzy('paddy', 5, NULL)" >/dev/null 2>&1; then
  echo "the old body must fail as in production (similarity is not on its search_path)" >&2
  exit 1
fi

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "migration installs the reviewed bodies" "$NEW_FUZZY,$NEW_DYM" "$(shas)"
assert_equal "one row per published identity, 90D values preferred" \
  "binance_futures|b1|Paddy Bell|77|120|4000|12|40;binance_futures|b2|Padfoot ;gmx|0xabc|40|1|1|7|0;xt|x9|Paddy Belle" \
  "$(psql_db -Atqc "SELECT string_agg(concat_ws('|', source, source_trader_id, handle, arena_score_90d, roi_90d, pnl_90d, rank_90d, followers_90d)
     || CASE WHEN source_trader_id = 'b2' THEN ' ' ELSE '' END, ';' ORDER BY source, source_trader_id)
     FROM public.search_published_identities")"

assert_equal "exact handle first, frozen-only identity absent, 90D fields returned" \
  "b1|Paddy Bell|binance_futures|77|120|4000|12;x9|Paddy Belle|xt" \
  "$(psql_db -Atqc "SELECT string_agg(concat_ws('|', source_trader_id, handle, source, arena_score, roi, pnl, rank), ';' ORDER BY relevance_score DESC)
     FROM public.search_traders_fuzzy('Paddy Bell', 2, NULL)")"
assert_equal "platform filter" "x9" "$(psql_db -Atqc "
  SELECT string_agg(source_trader_id, ',') FROM public.search_traders_fuzzy('paddy', 5, 'xt')")"
assert_equal "id search" "0xabc" "$(psql_db -Atqc "
  SELECT string_agg(source_trader_id, ',') FROM public.search_traders_fuzzy('0xab', 5, NULL)")"
assert_equal "frozen identity is not a candidate" "" "$(psql_db -Atqc "
  SELECT coalesce(string_agg(source_trader_id, ','), '') FROM public.search_traders_fuzzy('FrozenOnly', 5, NULL)")"
assert_equal "did you mean suggests published handles, not the query itself" "Paddy Bell" "$(psql_db -Atqc "
  SELECT suggested_query FROM public.search_did_you_mean('Pady Bel', 1)")"
assert_equal "did you mean skips the exact query" "Paddy Belle" "$(psql_db -Atqc "
  SELECT suggested_query FROM public.search_did_you_mean('Paddy Bell', 1)")"

psql_db -qc "INSERT INTO public.public_ranked_leaderboard VALUES
  ('7D', 'mexc', 'm1', 'Newcomer', NULL, NULL, 30, 2, 2, 9, 0, '2026-12-15 06:00Z')" >/dev/null
assert_equal "not visible before refresh" "0" "$(psql_db -Atqc "SELECT count(*) FROM public.search_traders_fuzzy('Newcomer', 5, NULL)")"
psql_db -qc "SELECT public.refresh_search_published_identities()" >/dev/null
assert_equal "visible after concurrent refresh" "m1" "$(psql_db -Atqc "SELECT string_agg(source_trader_id, ',') FROM public.search_traders_fuzzy('Newcomer', 5, NULL)")"
assert_equal "refresh scheduled every two hours at :25" \
  "refresh-search-published-identities|25 */2 * * *|SELECT public.refresh_search_published_identities()" \
  "$(psql_db -Atqc "SELECT string_agg(jobname || '|' || schedule || '|' || command, ';') FROM cron.job")"

assert_equal "anon searches" "1" "$(psql_db -Atqc "SET ROLE anon; SELECT count(*) FROM public.search_traders_fuzzy('Newcomer', 5, NULL)")"
assert_equal "anon may not refresh" "f" "$(psql_db -Atqc "
  SELECT has_function_privilege('anon', 'public.refresh_search_published_identities()', 'EXECUTE')")"
assert_equal "anon may not write the view" "f" "$(psql_db -Atqc "
  SELECT has_table_privilege('anon', 'public.search_published_identities', 'INSERT')")"

if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse to run twice" >&2
  exit 1
fi
assert_equal "refused replay leaves the bodies" "$NEW_FUZZY,$NEW_DYM" "$(shas)"

psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the production bodies verbatim" "$OLD_FUZZY,$OLD_DYM" "$(shas)"
assert_equal "rollback removes view, refresh function and job" "-|-|0" "$(psql_db -Atqc "
  SELECT concat_ws('|', coalesce(to_regclass('public.search_published_identities')::text, '-'),
    coalesce(to_regprocedure('public.refresh_search_published_identities()')::text, '-'), (SELECT count(*) FROM cron.job)::text)")"
psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "second rollback is a no-op" "$OLD_FUZZY,$OLD_DYM" "$(shas)"
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply after rollback" "$NEW_FUZZY,$NEW_DYM" "$(shas)"

echo 'search reads published identities PostgreSQL 17 proof passed'
