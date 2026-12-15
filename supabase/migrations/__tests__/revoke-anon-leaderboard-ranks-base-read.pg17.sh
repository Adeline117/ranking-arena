#!/usr/bin/env bash

# Isolated PostgreSQL 17 proof for 20261215021059 (#1258): browser roles keep
# reading the published view public.public_ranked_leaderboard (security_invoker
# = false, owned by postgres) but are refused on its base table
# public.leaderboard_ranks, its partitions and the two dead SECURITY INVOKER
# readers. Covers the preflight refusals, idempotent replay, the rollback and
# re-apply after rollback. Stub relations only.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261215021059_revoke_anon_leaderboard_ranks_base_read.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261215021059_revoke_anon_leaderboard_ranks_base_read.rollback.sql"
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

TMP_ROOT="$(mktemp -d /tmp/revoke-anon-leaderboard-ranks-pg17.XXXXXX)"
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

# Runs one statement as a role; prints the result or REFUSED on permission error.
as_role() {
  local output
  if output="$(psql_db -Atqc "SET ROLE $1; $2" 2>&1)"; then
    printf '%s' "$output"
  elif [[ "$output" == *"permission denied"* ]]; then
    printf 'REFUSED'
  else
    echo "unexpected error as $1: $output" >&2
    exit 1
  fi
}

# anon view | anon base | anon partition | authenticated base | anon fn1 | anon fn2
access_matrix() {
  printf '%s|%s|%s|%s|%s|%s' \
    "$(as_role anon 'SELECT count(*) FROM public.public_ranked_leaderboard')" \
    "$(as_role anon 'SELECT count(*) FROM public.leaderboard_ranks')" \
    "$(as_role anon 'SELECT count(*) FROM public.lr_7d')" \
    "$(as_role authenticated 'SELECT count(*) FROM public.leaderboard_ranks')" \
    "$(as_role anon "SELECT count(*) FROM public.get_distinct_sources('7D')")" \
    "$(as_role anon 'SELECT count(*) FROM public.get_leaderboard_latest_by_source()')"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

-- Base table as production: list-partitioned on season_id, RLS on, the
-- always-true read policy, browser SELECT + MAINTAIN from 20261111140053.
CREATE TABLE public.leaderboard_ranks (
  season_id text NOT NULL,
  source text NOT NULL,
  source_trader_id text NOT NULL,
  arena_score numeric,
  score_factors jsonb,
  computed_at timestamptz NOT NULL DEFAULT now()
) PARTITION BY LIST (season_id);
CREATE TABLE public.lr_7d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('7D');
CREATE TABLE public.lr_30d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('30D');
ALTER TABLE public.leaderboard_ranks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read leaderboard_ranks" ON public.leaderboard_ranks FOR SELECT USING (true);
REVOKE ALL ON TABLE public.leaderboard_ranks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, MAINTAIN ON TABLE public.leaderboard_ranks TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leaderboard_ranks TO service_role;
INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, arena_score, score_factors) VALUES
  ('7D', 'binance_futures', 'a', 80, '{"idle_window": true}'),
  ('7D', 'bybit', 'b', 70, NULL),
  ('30D', 'okx', 'c', 60, NULL);

-- Published view: definer rights, owned by postgres.
CREATE VIEW public.public_ranked_leaderboard
WITH (security_barrier = true, security_invoker = false) AS
SELECT season_id, source, source_trader_id, arena_score, computed_at
FROM public.leaderboard_ranks;
ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;
REVOKE ALL ON TABLE public.public_ranked_leaderboard FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.public_ranked_leaderboard TO anon, authenticated, service_role;

-- The two SECURITY INVOKER readers (default PUBLIC EXECUTE kept).
CREATE FUNCTION public.get_distinct_sources(p_season_id text)
RETURNS TABLE (source text) LANGUAGE sql STABLE AS
$$ SELECT DISTINCT source FROM public.leaderboard_ranks WHERE season_id = p_season_id $$;
CREATE FUNCTION public.get_leaderboard_latest_by_source()
RETURNS TABLE (source text, computed_at timestamptz) LANGUAGE sql STABLE AS
$$ SELECT source, max(computed_at) FROM public.leaderboard_ranks GROUP BY source $$;
GRANT EXECUTE ON FUNCTION public.get_distinct_sources(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_leaderboard_latest_by_source() TO anon, authenticated, service_role;
SQL

assert_equal "before: anon reads the view, the base table and both readers" \
  "3|3|REFUSED|3|2|3" "$(access_matrix)"

# Preflight: a security_invoker published view would be emptied; refuse.
psql_db -qc "ALTER VIEW public.public_ranked_leaderboard SET (security_invoker = true)"
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse a security_invoker public_ranked_leaderboard" >&2
  exit 1
fi
psql_db -qc "ALTER VIEW public.public_ranked_leaderboard SET (security_invoker = false)"

# Preflight: another browser-readable invoker view over the base table; refuse.
psql_db -q <<'SQL'
CREATE VIEW public.invoker_probe WITH (security_invoker = true) AS
  SELECT source FROM public.leaderboard_ranks;
GRANT SELECT ON public.invoker_probe TO anon;
SQL
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse a browser-readable security_invoker view on the base table" >&2
  exit 1
fi
psql_db -qc "DROP VIEW public.invoker_probe"

# Postcheck: a browser-readable partition is refused, not silently left open.
psql_db -qc "GRANT SELECT ON public.lr_30d TO anon"
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse while a partition is readable by anon" >&2
  exit 1
fi
psql_db -qc "REVOKE SELECT ON public.lr_30d FROM anon"
assert_equal "refused runs change nothing" "3|3|REFUSED|3|2|3" "$(access_matrix)"

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "after: view still readable, base, partition and readers refused" \
  "3|REFUSED|REFUSED|REFUSED|REFUSED|REFUSED" "$(access_matrix)"
assert_equal "privilege catalog after migration" "f|f|f|f|f|f|t|t" "$(psql_db -Atqc "
  SELECT concat_ws('|',
    has_table_privilege('anon', 'public.leaderboard_ranks', 'SELECT'),
    has_table_privilege('authenticated', 'public.leaderboard_ranks', 'SELECT'),
    has_table_privilege('anon', 'public.leaderboard_ranks', 'MAINTAIN'),
    has_function_privilege('anon', 'public.get_distinct_sources(text)', 'EXECUTE'),
    has_function_privilege('authenticated', 'public.get_leaderboard_latest_by_source()', 'EXECUTE'),
    EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
             WHERE c.oid = 'public.leaderboard_ranks'::regclass AND a.grantee = 0),
    has_table_privilege('service_role', 'public.leaderboard_ranks', 'SELECT'),
    has_function_privilege('service_role', 'public.get_distinct_sources(text)', 'EXECUTE'))")"
assert_equal "RLS and the read policy are untouched" "t|1" "$(psql_db -Atqc "
  SELECT CASE WHEN relrowsecurity THEN 't' ELSE 'f' END || '|' || (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'leaderboard_ranks'
      AND policyname = 'Public read leaderboard_ranks')
  FROM pg_class WHERE oid = 'public.leaderboard_ranks'::regclass")"
assert_equal "service_role still reads the base table" "3" \
  "$(as_role service_role 'SELECT count(*) FROM public.leaderboard_ranks')"

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "second run is idempotent" \
  "3|REFUSED|REFUSED|REFUSED|REFUSED|REFUSED" "$(access_matrix)"

psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores browser base-table and reader access" \
  "3|3|REFUSED|3|2|3" "$(access_matrix)"
psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "second rollback is a no-op" "3|3|REFUSED|3|2|3" "$(access_matrix)"

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply after rollback" \
  "3|REFUSED|REFUSED|REFUSED|REFUSED|REFUSED" "$(access_matrix)"

# A database without the two dead readers still takes the migration.
psql_db -q -f "$ROLLBACK" >/dev/null
psql_db -qc "DROP FUNCTION public.get_distinct_sources(text); DROP FUNCTION public.get_leaderboard_latest_by_source()"
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "migration applies when the readers are absent" "3|REFUSED|REFUSED" "$(printf '%s|%s|%s' \
  "$(as_role anon 'SELECT count(*) FROM public.public_ranked_leaderboard')" \
  "$(as_role anon 'SELECT count(*) FROM public.leaderboard_ranks')" \
  "$(as_role authenticated 'SELECT count(*) FROM public.leaderboard_ranks')")"

echo 'revoke anon leaderboard_ranks base read PostgreSQL 17 proof passed'
