#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for
#   20261128174534_retire_leaderboard_count_cache.sql
# and its rollback. It owns an isolated temporary cluster and never connects
# to a developer or remote DB.
#
# The three refresh functions are installed by the real 20260729224000
# migration and get_expected_platform_counts by the real 20260519130926, so
# what is dropped (and what the rollback must restore) is what those
# migrations actually define. The table carries the policies of 20260403c and
# the constraint of 20261111135302.
#
# Proves:
#   1. it drops exactly the table and the four functions; leaderboard_ranks,
#      the rerank functions and the arena.leaderboard_count_cache_quarantine
#      archive (and a function that reads only that archive) are untouched;
#   2. a replay is a no-op;
#   3. it refuses, and leaves every object in place, when the live catalog
#      still holds a caller the repository does not know about: a plpgsql or
#      SQL function reading the table (also through dynamic SQL), a function
#      calling a refresh function or get_expected_platform_counts, a
#      BEGIN ATOMIC function, a view, a materialized view, a row policy on
#      another table, a trigger on the cache, an overload of a retired
#      function, a pg_cron job, a cron.job it may not read, or a
#      leaderboard_count_cache that is not an ordinary table;
#   4. while another transaction holds the table it gives up after
#      lock_timeout (3 s) and changes nothing; a retry succeeds;
#   5. the rollback restores the four functions with the same definition and
#      owner (and, for the refresh functions, the same ACL), the table with
#      its key, RLS, policies and constraint, and the same counts; a second
#      rollback run is refused; the migration then applies again.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
MIGRATION="$MIGRATIONS/20261128174534_retire_leaderboard_count_cache.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261128174534_retire_leaderboard_count_cache.rollback.sql"
REFRESH_MIGRATION="$MIGRATIONS/20260729224000_rank_eligible_leaderboard_count_cache.sql"
EXPECTED_COUNTS_MIGRATION="$MIGRATIONS/20260519130926_atomic_leaderboard_cleanup.sql"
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

TMP_ROOT="$(mktemp -d /tmp/retire-count-cache-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((51000 + ($$ % 5000)))}"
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

# Every fixture object and migration runs as the non-superuser postgres role.
psql_db() {
  local db="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d "$db" "$@"
}

psql_admin() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d postgres "$@"
}

clone_db() {
  psql_admin -qc "CREATE DATABASE $2 TEMPLATE $1 OWNER postgres;"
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

# t/f for the table and each of the four functions, in a fixed order.
retired_state() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.concat_ws(',',
      pg_catalog.to_regclass('public.leaderboard_count_cache') IS NOT NULL,
      pg_catalog.to_regprocedure('public.refresh_public_rank_count_cache_for_seasons(text[])') IS NOT NULL,
      pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache_for_seasons(text[])') IS NOT NULL,
      pg_catalog.to_regprocedure('public.refresh_leaderboard_count_cache()') IS NOT NULL,
      pg_catalog.to_regprocedure('public.get_expected_platform_counts(text)') IS NOT NULL
    );"
}

# Definition and owner of the four functions, and the ACL of the three
# refresh functions (20260729224000 closes it; the reader's ACL was only ever
# narrowed by 20260611190924, so the rollback's is asserted separately).
function_fingerprint() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.string_agg(
      pg_catalog.pg_get_functiondef(p.oid) || '|' || p.proowner::regrole::text || '|' ||
      CASE WHEN p.proname = 'get_expected_platform_counts' THEN '-' ELSE COALESCE((
        SELECT pg_catalog.string_agg(
                 pg_catalog.format('%s=%s', a.grantee::regrole, a.privilege_type), ','
                 ORDER BY a.grantee::regrole::text, a.privilege_type)
          FROM pg_catalog.aclexplode(p.proacl) AS a
      ), 'default') END,
      E'\n' ORDER BY p.oid::regprocedure::text))
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid IN (
       'public.refresh_public_rank_count_cache_for_seasons(text[])'::regprocedure,
       'public.refresh_leaderboard_count_cache_for_seasons(text[])'::regprocedure,
       'public.refresh_leaderboard_count_cache()'::regprocedure,
       'public.get_expected_platform_counts(text)'::regprocedure
     );"
}

cache_rows() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.string_agg(
             c.season_id || ':' || c.source || ':' || c.total_count, ','
             ORDER BY c.season_id, c.source)
      FROM public.leaderboard_count_cache AS c;"
}

kept_state() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.concat_ws(',',
      (SELECT pg_catalog.count(*) FROM public.leaderboard_ranks),
      (SELECT pg_catalog.count(*) FROM arena.leaderboard_count_cache_quarantine),
      pg_catalog.to_regprocedure('public.rerank_leaderboard(text)') IS NOT NULL,
      pg_catalog.to_regprocedure('public.rerank_public_eligible_leaderboard(text)') IS NOT NULL,
      pg_catalog.to_regprocedure('public.cleanup_stale_platform_rows(text,text,text[])') IS NOT NULL,
      arena.count_cache_archive_rows()
    );"
}

# $1 label, $2 SQL (run as supabase_admin in the clone) that adds a leftover
# caller, $3 the error the migration must raise.
expect_refusal() {
  local label="$1" setup="$2" expected="$3" db="refuse_$REFUSALS"
  REFUSALS=$((REFUSALS + 1))
  clone_db template_cache "$db"
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" \
    -U supabase_admin -d "$db" -c "$setup"
  if psql_db "$db" -q -f "$MIGRATION" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label: the migration applied" >&2
    exit 1
  fi
  grep -qF "$expected" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
  assert_equal "$label: refused, nothing dropped" "t,t,t,t,t" "$(retired_state "$db")"
}
REFUSALS=0

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT anon, authenticated, service_role TO postgres;
CREATE DATABASE template_cache OWNER postgres;
SQL
"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" \
  -U supabase_admin -d template_cache -c 'ALTER SCHEMA public OWNER TO postgres;'
if [[ "$(psql_db template_cache -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

psql_db template_cache -q <<'SQL'
CREATE TABLE public.leaderboard_ranks (
  id bigint PRIMARY KEY,
  season_id text NOT NULL,
  source text NOT NULL,
  source_trader_id text NOT NULL DEFAULT '',
  arena_score numeric,
  is_outlier boolean,
  rank integer
);

CREATE TABLE public.leaderboard_count_cache (
  season_id text NOT NULL,
  source text NOT NULL DEFAULT '_all',
  total_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, source)
);
ALTER TABLE public.leaderboard_count_cache ENABLE ROW LEVEL SECURITY;
-- 20260403c_rls_performance_audit.sql
CREATE POLICY "leaderboard_count_cache_public_read" ON public.leaderboard_count_cache FOR SELECT USING (true);
CREATE POLICY "leaderboard_count_cache_service_write" ON public.leaderboard_count_cache FOR ALL TO service_role USING (true) WITH CHECK (true);
-- 20261111135302_quarantine_bingx_rank_authority_blocked_spot.sql
ALTER TABLE public.leaderboard_count_cache
  ADD CONSTRAINT leaderboard_count_cache_block_unverified_bingx
  CHECK (
    source <> ALL (
      ARRAY[
        'bingx',
        'bingx_futures',
        'bingx_spot',
        'bingx_gt0',
        'bingx_futures_gt0',
        'bingx_spot_gt0'
      ]::pg_catalog.text[]
    )
  );
GRANT SELECT ON public.leaderboard_count_cache TO anon, authenticated;
GRANT ALL ON public.leaderboard_count_cache TO service_role;

-- Stand-ins for what 20260729224000 requires to exist before it replaces them.
CREATE FUNCTION public.rerank_public_eligible_leaderboard(p_season_id text)
RETURNS integer LANGUAGE plpgsql AS 'BEGIN RETURN 0; END';
CREATE FUNCTION public.rerank_leaderboard(text)
RETURNS integer LANGUAGE plpgsql AS 'BEGIN RETURN 0; END';
CREATE FUNCTION public.refresh_leaderboard_count_cache()
RETURNS void LANGUAGE plpgsql AS 'BEGIN NULL; END';
CREATE FUNCTION public.refresh_leaderboard_count_cache_for_seasons(text[])
RETURNS void LANGUAGE plpgsql AS 'BEGIN NULL; END';

INSERT INTO public.leaderboard_ranks (id, season_id, source, arena_score, is_outlier, rank) VALUES
  (1, '7D', 'alpha', 90, false, 1),
  (2, '7D', 'alpha', 80, false, NULL),
  (3, '7D', 'beta', 5, false, 2),
  (4, '7D', 'gamma', 20, false, NULL),
  (5, '7D', 'alpha', 50, true, 3),
  (6, '30D', 'alpha', 70, false, 1),
  (7, '90D', 'beta', 30, false, 1);

-- The GMX cutover archive (20261111194845) and a function that reads only it:
-- neither is the cache, and neither may be touched or refused.
CREATE SCHEMA arena;
CREATE TABLE arena.leaderboard_count_cache_quarantine (
  batch_id uuid NOT NULL,
  season_id text NOT NULL,
  cache_source text NOT NULL,
  row_data jsonb NOT NULL
);
INSERT INTO arena.leaderboard_count_cache_quarantine
VALUES ('00000000-0000-0000-0000-000000000001', '90D', 'gmx_gt0', '{}');
CREATE FUNCTION arena.count_cache_archive_rows()
RETURNS bigint LANGUAGE sql STABLE AS
'SELECT count(*) FROM arena.leaderboard_count_cache_quarantine';

-- Tables the refusal cases hang a leftover caller on.
CREATE TABLE public.other_table (id integer PRIMARY KEY, source text);
ALTER TABLE public.other_table ENABLE ROW LEVEL SECURITY;
SQL

psql_db template_cache -q -f "$EXPECTED_COUNTS_MIGRATION"
psql_db template_cache -q -f "$REFRESH_MIGRATION" >/dev/null

EXPECTED_ROWS="30D:_all:1,30D:_all_gt0:1,30D:alpha:1,30D:alpha_gt0:1,7D:_all:3,7D:_all_gt0:2,7D:alpha:2,7D:alpha_gt0:1,7D:beta_gt0:1,7D:gamma:1,90D:_all:1,90D:_all_gt0:1,90D:beta:1,90D:beta_gt0:1"
assert_equal "fixture: the real refresh function filled the cache" "$EXPECTED_ROWS" "$(cache_rows template_cache)"
assert_equal "fixture: the real reader returns per-source counts" "_all_gt0:2,alpha:2,alpha_gt0:1,beta_gt0:1,gamma:1" \
  "$(psql_db template_cache -Atqc "SELECT pg_catalog.string_agg(source || ':' || expected_count, ',' ORDER BY source) FROM public.get_expected_platform_counts('7D')")"
assert_equal "fixture: table and four functions exist" "t,t,t,t,t" "$(retired_state template_cache)"
FINGERPRINT_BEFORE="$(function_fingerprint template_cache)"
KEPT_BEFORE="$(kept_state template_cache)"
assert_equal "fixture: kept objects" "7,1,t,t,t,1" "$KEPT_BEFORE"

# ── 1: clean apply ──
clone_db template_cache applied
psql_db applied -q -f "$MIGRATION"
assert_equal "apply: table and four functions are gone" "f,f,f,f,f" "$(retired_state applied)"
assert_equal "apply: ranks, rerank functions, cleanup function and the quarantine archive are untouched" \
  "$KEPT_BEFORE" "$(kept_state applied)"
assert_equal "apply: no policy or constraint of the cache survives" "0,0" \
  "$(psql_db applied -Atqc "
    SELECT pg_catalog.concat_ws(',',
      (SELECT pg_catalog.count(*) FROM pg_catalog.pg_policies WHERE tablename = 'leaderboard_count_cache'),
      (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint WHERE conname = 'leaderboard_count_cache_block_unverified_bingx'));")"

# ── 2: replay ──
psql_db applied -q -f "$MIGRATION"
assert_equal "replay: a second run is a no-op" "f,f,f,f,f,$KEPT_BEFORE" \
  "$(retired_state applied),$(kept_state applied)"

# ── 3: refusals on a live catalog the repository does not describe ──
expect_refusal "plpgsql function reading the table through dynamic SQL" \
  "CREATE FUNCTION public.leftover_dynamic() RETURNS bigint LANGUAGE plpgsql AS \$f\$
   DECLARE v bigint; BEGIN EXECUTE 'SELECT count(*) FROM public.LEADERBOARD_COUNT_CACHE' INTO v; RETURN v; END \$f\$;" \
  "function still references the count cache: public.leftover_dynamic()"
expect_refusal "function in another schema reading the table" \
  "CREATE FUNCTION arena.leftover_reader() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM public.leaderboard_count_cache';" \
  "function still references the count cache: arena.leftover_reader()"
expect_refusal "publication function calling the refresh function" \
  "CREATE FUNCTION public.leftover_publish() RETURNS void LANGUAGE plpgsql AS \$f\$
   BEGIN PERFORM public.refresh_public_rank_count_cache_for_seasons(ARRAY['7D']); END \$f\$;" \
  "function still references the count cache: public.leftover_publish()"
expect_refusal "function calling the legacy refresh wrapper" \
  "CREATE FUNCTION public.leftover_legacy() RETURNS void LANGUAGE plpgsql AS \$f\$
   BEGIN PERFORM public.refresh_leaderboard_count_cache(); END \$f\$;" \
  "function still references the count cache: public.leftover_legacy()"
expect_refusal "function calling get_expected_platform_counts" \
  "CREATE FUNCTION public.leftover_guard() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM public.get_expected_platform_counts(''7D'')';" \
  "function still references the count cache: public.leftover_guard()"
expect_refusal "BEGIN ATOMIC function reading the table" \
  "CREATE FUNCTION public.leftover_atomic() RETURNS bigint LANGUAGE sql BEGIN ATOMIC SELECT count(*) FROM public.leaderboard_count_cache; END;" \
  "function still references the count cache: public.leftover_atomic()"
expect_refusal "view over the table" \
  "CREATE VIEW public.leftover_view AS SELECT season_id, total_count FROM public.leaderboard_count_cache;" \
  "view still references the count cache: public.leftover_view"
expect_refusal "materialized view over the table" \
  "CREATE MATERIALIZED VIEW public.leftover_matview AS SELECT season_id, total_count FROM public.leaderboard_count_cache;" \
  "view still references the count cache: public.leftover_matview"
expect_refusal "row policy on another table" \
  "CREATE POLICY leftover_policy ON public.other_table FOR SELECT USING (
     EXISTS (SELECT 1 FROM public.leaderboard_count_cache AS c WHERE c.source = other_table.source));" \
  "row policy still references the count cache: public.other_table.leftover_policy"
expect_refusal "trigger on the cache table" \
  "CREATE FUNCTION public.leftover_trigger_fn() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
   CREATE TRIGGER leftover_trigger AFTER INSERT ON public.leaderboard_count_cache
     FOR EACH ROW EXECUTE FUNCTION public.leftover_trigger_fn();" \
  "trigger uses the count cache or a retired function: public.leaderboard_count_cache.leftover_trigger"
expect_refusal "overload of a retired function" \
  "CREATE FUNCTION public.refresh_leaderboard_count_cache(integer) RETURNS void LANGUAGE plpgsql AS 'BEGIN NULL; END';" \
  "unexpected overload of a retired function: public.refresh_leaderboard_count_cache(integer)"
expect_refusal "pg_cron job calling the refresh function" \
  "CREATE SCHEMA cron;
   CREATE TABLE cron.job (jobid bigint PRIMARY KEY, jobname text, command text);
   GRANT USAGE ON SCHEMA cron TO postgres; GRANT SELECT ON cron.job TO postgres;
   INSERT INTO cron.job VALUES
     (1, 'unrelated', 'SELECT 1'),
     (2, 'refresh-counts', 'SELECT public.refresh_leaderboard_count_cache()');" \
  "pg_cron job still references the count cache: refresh-counts"
expect_refusal "cron.job the migration role may not read" \
  "CREATE SCHEMA cron;
   CREATE TABLE cron.job (jobid bigint PRIMARY KEY, jobname text, command text);
   GRANT USAGE ON SCHEMA cron TO postgres;" \
  "permission denied for table job"

# A pg_cron catalog with only unrelated jobs does not block the drop.
clone_db template_cache cron_clean
"$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d cron_clean -c "
  CREATE SCHEMA cron;
  CREATE TABLE cron.job (jobid bigint PRIMARY KEY, jobname text, command text);
  GRANT USAGE ON SCHEMA cron TO postgres; GRANT SELECT ON cron.job TO postgres;
  INSERT INTO cron.job VALUES (1, 'unrelated', 'SELECT 1');"
psql_db cron_clean -q -f "$MIGRATION"
assert_equal "pg_cron with only unrelated jobs: applied" "f,f,f,f,f" "$(retired_state cron_clean)"

# A relation of that name that is not an ordinary table is refused.
clone_db applied not_a_table
psql_db not_a_table -qc "CREATE VIEW public.leaderboard_count_cache AS SELECT 1 AS total_count;"
if psql_db not_a_table -q -f "$MIGRATION" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a view named leaderboard_count_cache was dropped" >&2
  exit 1
fi
grep -q "is not an ordinary table" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
assert_equal "a view named leaderboard_count_cache is refused and kept" "v" \
  "$(psql_db not_a_table -Atqc "SELECT relkind FROM pg_catalog.pg_class WHERE oid = 'public.leaderboard_count_cache'::regclass")"

# ── 4: lock_timeout while a reader holds the table ──
clone_db template_cache locked
psql_db locked -q -c "BEGIN; LOCK TABLE public.leaderboard_count_cache IN ACCESS SHARE MODE; SELECT pg_catalog.pg_sleep(8); COMMIT;" >/dev/null &
holder=$!
sleep 2
started=$SECONDS
if psql_db locked -q -f "$MIGRATION" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: the migration did not wait for the lock" >&2
  exit 1
fi
elapsed=$((SECONDS - started))
grep -q "lock timeout" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
if ((elapsed > 6)); then
  echo "FAIL: the migration waited ${elapsed}s, longer than lock_timeout" >&2
  exit 1
fi
assert_equal "held table: gave up after lock_timeout, nothing dropped (functions included)" \
  "t,t,t,t,t" "$(retired_state locked)"
wait "$holder"
psql_db locked -q -f "$MIGRATION"
assert_equal "held table: the retry applies" "f,f,f,f,f" "$(retired_state locked)"

# ── 5: rollback ──
psql_db applied -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback: table and four functions are back" "t,t,t,t,t" "$(retired_state applied)"
assert_equal "rollback: same function definitions and owners, same refresh ACL, as before the drop" \
  "$FINGERPRINT_BEFORE" "$(function_fingerprint applied)"
assert_equal "rollback: the cache is refilled with the same counts" "$EXPECTED_ROWS" "$(cache_rows applied)"
assert_equal "rollback: primary key, RLS, both policies and the bingx constraint are back" \
  "season_id,source|t|leaderboard_count_cache_public_read,leaderboard_count_cache_service_write|t" \
  "$(psql_db applied -Atqc "
    SELECT pg_catalog.concat_ws('|',
      (SELECT pg_catalog.string_agg(a.attname, ',' ORDER BY k.ord)
         FROM pg_catalog.pg_index AS i
         CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
        WHERE i.indrelid = 'public.leaderboard_count_cache'::regclass AND i.indisprimary),
      (SELECT c.relrowsecurity FROM pg_catalog.pg_class AS c WHERE c.oid = 'public.leaderboard_count_cache'::regclass),
      (SELECT pg_catalog.string_agg(p.policyname, ',' ORDER BY p.policyname)
         FROM pg_catalog.pg_policies AS p WHERE p.tablename = 'leaderboard_count_cache'),
      (SELECT c.convalidated FROM pg_catalog.pg_constraint AS c
        WHERE c.conname = 'leaderboard_count_cache_block_unverified_bingx'));")"
assert_equal "rollback: anon can read the table and execute neither a refresh function nor the reader; service_role can" "14,f,f,t,t" \
  "$(psql_db applied -Atqc "
    SET ROLE anon;
    SELECT pg_catalog.count(*) FROM public.leaderboard_count_cache;
    RESET ROLE;
    SELECT pg_catalog.has_function_privilege('anon', 'public.refresh_leaderboard_count_cache()', 'EXECUTE');
    SELECT pg_catalog.has_function_privilege('anon', 'public.get_expected_platform_counts(text)', 'EXECUTE');
    SELECT pg_catalog.has_function_privilege('service_role', 'public.refresh_public_rank_count_cache_for_seasons(text[])', 'EXECUTE');
    SELECT pg_catalog.has_function_privilege('service_role', 'public.get_expected_platform_counts(text)', 'EXECUTE');" | paste -sd, -)"
assert_equal "rollback: kept objects untouched" "$KEPT_BEFORE" "$(kept_state applied)"

if psql_db applied -q -f "$ROLLBACK" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a second rollback run was accepted" >&2
  exit 1
fi
grep -q "already exists; nothing to roll back" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
assert_equal "rollback: a second run is refused and changes nothing" "$EXPECTED_ROWS" "$(cache_rows applied)"

psql_db applied -q -f "$MIGRATION"
assert_equal "after rollback the migration applies again" "f,f,f,f,f" "$(retired_state applied)"

echo "PASS: 20261128174534_retire_leaderboard_count_cache.sql"
