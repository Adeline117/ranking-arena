#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for
#   20261128165939_exchange_rankings_stats_pk_lookup.sql.
# It owns an isolated temporary cluster and never connects to a developer or
# remote DB.
#
# arena.traders and arena.trader_stats, with every index, are taken verbatim
# from the migrations that created them (20261128001007/001008, applied in
# production 2026-11-28, are applied on top). public.arena_exchange_rankings
# is installed verbatim from 20261113012028 (the production definition), with
# its owner and grants. The other relations it reads are minimal stand-ins
# with the columns it uses; arena.public_sealed_rank_sources() is a stand-in
# that reads a fixture table.
#
# Proves:
#   1. the migration accepts the 20261113012028 body (its pinned sha256 is the
#      real one) and installs the reviewed body; markers, attributes, owner
#      and ACL are unchanged;
#   2. the result for 7, 30, 90 and an invalid timeframe is byte-identical
#      before and after, on a fixture with 18 sources (one legacy, one Bitget
#      bot), traders with and without a trader_stats row, NULL copier_pnl and
#      a source whose sum is NULL;
#   3. under plan_cache_mode = force_generic_plan (how a SET-clause SQL
#      function always runs), the new plan reads trader_stats only through
#      trader_stats_pkey: no scan on idx_arena_trader_stats_tf_roi and no Seq
#      Scan on trader_stats;
#   4. a replay is a no-op; any other body is refused and left in place;
#   5. the rollback restores the 20261113012028 body (same results), a second
#      rollback run is a no-op, and the migration applies again.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
MIGRATION="$MIGRATIONS/20261128165939_exchange_rankings_stats_pk_lookup.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261128165939_exchange_rankings_stats_pk_lookup.rollback.sql"
LIVE="$MIGRATIONS/20261113012028_public_snapshot_readers_sealed_freshness.sql"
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

TMP_ROOT="$(mktemp -d /tmp/exchange-rankings-pk-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
FIXTURE_FILE="$TMP_ROOT/fixture.sql"
PORT="${PGPORT_OVERRIDE:-$((46000 + ($$ % 5000)))}"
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

# Copy one statement verbatim out of a migration: from the line that starts
# with $2 through the first line ending in $3 (default ';').
extract_statement() {
  local file="$1" start="$2" end="${3:-;}" out
  out="$(awk -v start="$start" -v end="$end" '
    !found && index($0, start) == 1 { found = 1 }
    found {
      print
      if (end == ";" && $0 ~ /;[[:space:]]*$/) exit
      if (end != ";" && $0 == end) exit
    }
  ' "$file")"
  if [[ -z "$out" ]]; then
    echo "statement not found in $file: $start" >&2
    exit 1
  fi
  printf '%s\n' "$out"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL
if [[ "$(psql_db postgres -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

IDENTITY="$MIGRATIONS/20260610223752_arena_identity_and_cache.sql"
STATS="$MIGRATIONS/20260610223901_arena_leaderboard_and_stats.sql"
{
  echo 'CREATE SCHEMA arena;'
  echo 'GRANT USAGE ON SCHEMA arena TO anon, authenticated, service_role;'
  cat <<'SQL'
CREATE TABLE arena.exchanges (id smallint PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id smallint NOT NULL REFERENCES arena.exchanges(id),
  adapter_slug text NOT NULL,
  product_type text NOT NULL,
  currency text NOT NULL,
  serving_mode text NOT NULL,
  status text NOT NULL,
  timeframes_derived smallint[] NOT NULL DEFAULT '{}',
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count integer NOT NULL,
  count_check_passed boolean NOT NULL
);
CREATE INDEX ON arena.leaderboard_snapshots (source_id, timeframe, scraped_at DESC);
CREATE TABLE arena.leaderboard_entries (
  snapshot_id bigint NOT NULL REFERENCES arena.leaderboard_snapshots(id),
  rank integer NOT NULL,
  trader_id bigint NOT NULL,
  headline_roi numeric,
  PRIMARY KEY (snapshot_id, rank)
);
CREATE TABLE arena.fixture_sealed (season_id text, filter_source text, source_as_of timestamptz);
CREATE FUNCTION arena.public_sealed_rank_sources()
RETURNS TABLE (season_id text, filter_source text, source_as_of timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT season_id, filter_source, source_as_of FROM arena.fixture_sealed $$;
REVOKE ALL ON FUNCTION arena.public_sealed_rank_sources() FROM PUBLIC;
SQL
  extract_statement "$IDENTITY" 'CREATE TABLE arena.traders ('
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_last_seen '
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_kind '
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_wallet '
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_unmirrored '
  extract_statement "$MIGRATIONS/20260610235047_arena_serving_resolve_rpc.sql" \
    'CREATE INDEX IF NOT EXISTS idx_arena_traders_nickname_lower'
  extract_statement "$MIGRATIONS/20260709201917_score_inputs_first_party_branch.sql" \
    'CREATE INDEX IF NOT EXISTS traders_claimed_idx'
  extract_statement "$STATS" 'CREATE TABLE arena.trader_stats ('
  extract_statement "$STATS" 'CREATE INDEX idx_arena_trader_stats_as_of '
  extract_statement "$STATS" 'CREATE INDEX idx_arena_trader_stats_tf_roi'
  # The production definition, owner and grants, verbatim from 20261113012028.
  extract_statement "$LIVE" 'CREATE OR REPLACE FUNCTION public.arena_exchange_rankings(' '$function$;'
  extract_statement "$LIVE" 'ALTER FUNCTION public.arena_exchange_rankings(integer) OWNER'
  extract_statement "$LIVE" 'REVOKE ALL ON FUNCTION public.arena_exchange_rankings(integer)'
  extract_statement "$LIVE" 'GRANT EXECUTE ON FUNCTION public.arena_exchange_rankings(integer)'
} >"$FIXTURE_FILE"
psql_db postgres -q -f "$FIXTURE_FILE"
psql_db postgres -q -f "$MIGRATIONS/20261128001007_trader_stats_drop_as_of_index.sql"
psql_db postgres -q -f "$MIGRATIONS/20261128001008_traders_drop_last_seen_index.sql"

# Fixture: 18 sources on 4 exchanges.
#   ids 1-16 active serving, sealed for 7D/30D/90D (ids 1-2 sealed under a
#   legacy_platform name; id 3 has 90 in timeframes_derived);
#   id 17 legacy and id 18 a Bitget bot source (both filtered out);
#   a fresh passed board per source and timeframe plus an older one; 150
#   entries per board, some with NULL ROI, some bots;
#   trader_stats: rows for 3 of 4 traders, copier_pnl NULL for a third of
#   those; source 5 has no trader_stats rows at all (copierPnl null) and
#   source 6 has rows whose copier_pnl is all NULL.
#   Plus 60,000 off-board traders with stats in every timeframe, so a
#   timeframe of trader_stats is far larger than any board (as in production).
psql_db postgres -q <<'SQL'
INSERT INTO arena.exchanges VALUES (1, 'binance', 'Binance'), (2, 'bybit', 'Bybit'),
  (3, 'okx', 'OKX'), (4, 'bitget', 'Bitget');
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, currency,
                           serving_mode, status, timeframes_derived, meta)
SELECT g, 'src_' || g, (g % 3 + 1)::smallint, 'adapter_' || g,
       CASE WHEN g % 2 = 0 THEN 'futures' ELSE 'spot' END,
       CASE WHEN g % 4 = 0 THEN 'USDC' ELSE 'USDT' END,
       'serving', 'active',
       CASE WHEN g = 3 THEN '{90}'::smallint[] ELSE '{}'::smallint[] END,
       CASE WHEN g <= 2 THEN pg_catalog.jsonb_build_object('legacy_platform', 'legacy_' || g)
            ELSE '{}'::jsonb END
  FROM pg_catalog.generate_series(1, 16) AS g;
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, currency,
                           serving_mode, status)
VALUES (17, 'src_legacy', 1, 'adapter_17', 'futures', 'USDT', 'legacy', 'active'),
       (18, 'bitget_bots_futures', 4, 'bitget_bots', 'futures', 'USDT', 'serving', 'active');
INSERT INTO arena.fixture_sealed
SELECT tf || 'D', COALESCE(s.meta->>'legacy_platform', s.slug), pg_catalog.now()
  FROM arena.sources AS s CROSS JOIN (VALUES (7), (30), (90)) AS t(tf);

-- 200 board traders per source, every fifth a bot.
INSERT INTO arena.traders (source_id, exchange_trader_id, nickname, trader_kind)
SELECT s.id, 't' || g, 'nick ' || g, CASE WHEN g % 5 = 0 THEN 'bot' ELSE 'human' END
  FROM arena.sources AS s CROSS JOIN pg_catalog.generate_series(1, 200) AS g;
INSERT INTO arena.traders (source_id, exchange_trader_id)
SELECT (g % 16 + 1)::smallint, 'off-' || g FROM pg_catalog.generate_series(1, 60000) AS g;

INSERT INTO arena.leaderboard_snapshots
SELECT s.id * 1000 + tf.tf * 10 + v.k, s.id, tf.tf,
       pg_catalog.now() - CASE v.k WHEN 1 THEN interval '1 hour' ELSE interval '5 hours' END,
       150, true
  FROM arena.sources AS s
  CROSS JOIN (VALUES (7), (30), (90)) AS tf(tf)
  CROSS JOIN (VALUES (1), (2)) AS v(k);

-- The board picks 150 of the source's 200 traders, shifted by timeframe and
-- snapshot so boards differ.
INSERT INTO arena.leaderboard_entries (snapshot_id, rank, trader_id, headline_roi)
SELECT snap.id, r.rank, trader.id,
       CASE WHEN (r.rank + snap.timeframe) % 9 = 0 THEN NULL
            ELSE ((r.rank * 37 + snap.source_id * 11 + snap.timeframe) % 400 - 120)::numeric / 3 END
  FROM arena.leaderboard_snapshots AS snap
  CROSS JOIN pg_catalog.generate_series(1, 150) AS r(rank)
  JOIN arena.traders AS trader
    ON trader.source_id = snap.source_id
   AND trader.exchange_trader_id = 't' || ((r.rank + snap.timeframe + (snap.id % 10)::integer * 7) % 200 + 1);

INSERT INTO arena.trader_stats (trader_id, timeframe, as_of, currency, roi, copier_pnl)
SELECT trader.id, tf.tf, pg_catalog.now(), 'USDT', (trader.id % 300)::numeric,
       CASE
         WHEN trader.source_id = 6 THEN NULL
         WHEN (trader.id / 7) % 3 = 0 THEN NULL
         ELSE ((trader.id * 7919 + tf.tf) % 100000)::numeric / 100 - 300
       END
  FROM arena.traders AS trader
  CROSS JOIN (VALUES (7::smallint), (30::smallint), (90::smallint)) AS tf(tf)
 WHERE trader.source_id <> 5
   AND (trader.id / 5 + tf.tf) % 4 <> 0;

-- Production's planner expects tens of thousands of entries per snapshot
-- (84,476 in the 2026-11-29 plan: 16M rows over few distinct snapshot ids per
-- partition). Emulate that: one 10-day-old board of 120,000 off-board
-- entries (too old to be served, so results are unaffected) and a low
-- n_distinct on snapshot_id. Without it the old body happens to get a
-- nested loop here and the contrast with production would be lost.
INSERT INTO arena.leaderboard_snapshots VALUES (999999, 1, 30, pg_catalog.now() - interval '10 days', 120000, true);
INSERT INTO arena.leaderboard_entries (snapshot_id, rank, trader_id, headline_roi)
SELECT 999999, g, trader.id, 1
  FROM pg_catalog.generate_series(1, 120000) AS g
  JOIN arena.traders AS trader ON trader.exchange_trader_id = 'off-' || ((g - 1) % 60000 + 1);
ALTER TABLE arena.leaderboard_entries ALTER COLUMN snapshot_id SET (n_distinct = 2);

ANALYZE arena.exchanges, arena.sources, arena.traders, arena.trader_stats, arena.leaderboard_snapshots, arena.leaderboard_entries, arena.fixture_sealed;
SQL

SIGNATURE="'public.arena_exchange_rankings(integer)'::regprocedure"
body_sha() {
  psql_db "$1" -Atqc "SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex') FROM pg_catalog.pg_proc WHERE oid = $SIGNATURE"
}
attributes() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.concat_ws('|', pg_catalog.pg_get_userbyid(p.proowner), l.lanname, p.provolatile,
             p.prosecdef, p.proisstrict, p.proconfig::text, p.proargnames::text,
             p.prorettype::regtype::text, p.proacl::text,
             pg_catalog.pg_get_function_identity_arguments(p.oid))
      FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
     WHERE p.oid = $SIGNATURE"
}
marker_count() {
  psql_db "$1" -Atqc "
    SELECT (pg_catalog.length(prosrc) - pg_catalog.length(pg_catalog.replace(prosrc, '$2', ''))) / pg_catalog.length('$2')
      FROM pg_catalog.pg_proc WHERE oid = $SIGNATURE"
}
# The anon-visible result for every timeframe, one line each.
results() {
  psql_db "$1" -Atq <<'SQL'
SET ROLE anon;
SELECT public.arena_exchange_rankings(tf)::text
  FROM (VALUES (7), (30), (90), (1)) AS t(tf) ORDER BY t.tf;
SQL
}
# The generic plan of the installed body, the way the function runs it.
# $2: EXPLAIN options (default none).
generic_plan() {
  local body options="${2:-}"
  body="$(psql_db "$1" -Atqc "SELECT pg_catalog.replace(prosrc, 'p_timeframe', '\$1') FROM pg_catalog.pg_proc WHERE oid = $SIGNATURE")"
  psql_db "$1" -Atq <<SQL
SET search_path = pg_catalog, pg_temp;
SET plan_cache_mode = force_generic_plan;
PREPARE exchange_rankings(integer) AS ${body%;};
EXPLAIN ${options} EXECUTE exchange_rankings(30);
SQL
}

OLD_SHA="52ede5007062fc89e71614b4f307f84160b2ee93154239b197f2faccd91c00b4"
NEW_SHA="cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1"

assert_equal "fixture installs the 20261113012028 body the migration pins" "$OLD_SHA" "$(body_sha postgres)"
OLD_ATTRS="$(attributes postgres)"
OLD_RESULTS="$(results postgres)"
OLD_PLAN="$(generic_plan postgres)"

# The fixture is not trivial: 16 sources per timeframe, copier PnL summed
# where rows exist, null for source 5 (no rows) and source 6 (all NULL).
assert_equal "fixture lists 16 sources per valid timeframe and none for an invalid one" "16,16,16,0" \
  "$(psql_db postgres -Atqc "SET ROLE anon; SELECT pg_catalog.string_agg(pg_catalog.jsonb_array_length(public.arena_exchange_rankings(tf)->'rows')::text, ',' ORDER BY ord)
     FROM (VALUES (1, 7), (2, 30), (3, 90), (4, 1)) AS t(ord, tf)")"
assert_equal "fixture has null copier PnL exactly for sources 5 and 6" "src_5,src_6" \
  "$(psql_db postgres -Atqc "SET ROLE anon; SELECT pg_catalog.string_agg(DISTINCT r->>'source', ',' ORDER BY r->>'source')
     FROM (VALUES (7), (30), (90)) AS t(tf),
          pg_catalog.jsonb_array_elements(public.arena_exchange_rankings(tf)->'rows') AS r
    WHERE r->'copierPnl' = 'null'::jsonb")"
assert_equal "fixture boards include entries without a trader_stats row" "t" \
  "$(psql_db postgres -Atqc "SELECT EXISTS (SELECT 1 FROM arena.leaderboard_entries AS e
     JOIN arena.leaderboard_snapshots AS s ON s.id = e.snapshot_id
     JOIN arena.traders AS t ON t.id = e.trader_id
     WHERE t.source_id NOT IN (5, 6) AND NOT EXISTS (SELECT 1 FROM arena.trader_stats AS st
       WHERE st.trader_id = e.trader_id AND st.timeframe = s.timeframe))")"

for db in main tampered rolled; do
  clone_db postgres "$db"
done

# ── 1, 2, 3: apply, compare, plan ──
psql_db main -q -f "$MIGRATION"
assert_equal "migration installs the reviewed body" "$NEW_SHA" "$(body_sha main)"
assert_equal "owner, language, volatility, SECURITY DEFINER, SET, arguments, return type and ACL are unchanged" \
  "$OLD_ATTRS" "$(attributes main)"
assert_equal "sealed-freshness marker kept once" "1" "$(marker_count main 'public-snapshot-reader-sealed-freshness@1')"
assert_equal "Bitget quarantine marker kept twice" "2" "$(marker_count main 'bitget-bot-cumulative-public-reader-quarantine@1')"
assert_equal "anon can still execute it" "t" \
  "$(psql_db main -Atqc "SELECT pg_catalog.has_function_privilege('anon', $SIGNATURE, 'EXECUTE')")"
NEW_RESULTS="$(results main)"
assert_equal "results for 7, 30, 90 and an invalid timeframe are byte-identical" "$OLD_RESULTS" "$NEW_RESULTS"

NEW_PLAN="$(generic_plan main)"
if grep -q 'idx_arena_trader_stats_tf_roi' <<<"$NEW_PLAN"; then
  echo "FAIL: the new generic plan still scans idx_arena_trader_stats_tf_roi" >&2
  echo "$NEW_PLAN" >&2
  exit 1
fi
if grep -q 'Seq Scan on trader_stats' <<<"$NEW_PLAN"; then
  echo "FAIL: the new generic plan has a Seq Scan on trader_stats" >&2
  echo "$NEW_PLAN" >&2
  exit 1
fi
assert_equal "the new generic plan reads trader_stats only by trader_stats_pkey" "1" \
  "$(grep -c 'trader_stats' <<<"$NEW_PLAN" | tr -d ' ')"
grep -q 'Index Scan using trader_stats_pkey on trader_stats' <<<"$NEW_PLAN" \
  || { echo "FAIL: no trader_stats_pkey index scan in the new plan" >&2; echo "$NEW_PLAN" >&2; exit 1; }
echo "ok: no idx_arena_trader_stats_tf_roi scan and no Seq Scan on trader_stats in the new generic plan"
echo "--- old generic plan, trader_stats nodes:"
grep -E 'trader_stats|tf_roi|Hash Right Join|^Result' <<<"$OLD_PLAN" | sed 's/^/    /'
echo "--- new generic plan, trader_stats nodes:"
grep -E 'trader_stats|SubPlan|^Result' <<<"$NEW_PLAN" | sed 's/^/    /'
# Executed generic plans, for the record (not asserted: timings vary).
for label in old new; do
  db=postgres; [[ "$label" == new ]] && db=main
  echo "--- $label generic plan executed (ANALYZE, BUFFERS), trader_stats nodes:"
  generic_plan "$db" '(ANALYZE, BUFFERS)' \
    | grep -E -A1 'on trader_stats|tf_roi|Execution Time' | grep -v '^--$' | sed 's/^/    /'
done

# ── 4: replay; any other body refused ──
psql_db main -q -f "$MIGRATION"
assert_equal "a replay changes nothing" "$NEW_SHA|$OLD_ATTRS|$NEW_RESULTS" \
  "$(body_sha main)|$(attributes main)|$(results main)"

psql_db tampered -q -c "
  CREATE OR REPLACE FUNCTION public.arena_exchange_rankings(p_timeframe integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT '{}'::pg_catalog.jsonb /* bitget-bot-cumulative-public-reader-quarantine@1 */ \$function\$;"
TAMPERED_SHA="$(body_sha tampered)"
if psql_db tampered -q -f "$MIGRATION" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: an unreviewed body was overwritten" >&2
  exit 1
fi
grep -q "is neither the 20261113012028 definition nor this migration's" "$ERROR_FILE" \
  || { cat "$ERROR_FILE" >&2; exit 1; }
assert_equal "an unreviewed body is refused and left in place" "$TAMPERED_SHA" "$(body_sha tampered)"

# ── 5: rollback ──
psql_db rolled -q -f "$MIGRATION"
psql_db rolled -q -f "$ROLLBACK"
assert_equal "rollback restores the 20261113012028 body with the same attributes and results" \
  "$OLD_SHA|$OLD_ATTRS|$OLD_RESULTS" "$(body_sha rolled)|$(attributes rolled)|$(results rolled)"
psql_db rolled -q -f "$ROLLBACK"
assert_equal "a second rollback run is a no-op" "$OLD_SHA" "$(body_sha rolled)"
psql_db rolled -q -f "$MIGRATION"
assert_equal "the migration applies again after a rollback" "$NEW_SHA|$NEW_RESULTS" \
  "$(body_sha rolled)|$(results rolled)"
psql_db tampered -q -c "
  CREATE OR REPLACE FUNCTION public.arena_exchange_rankings(p_timeframe integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT '[]'::pg_catalog.jsonb \$function\$;"
if psql_db tampered -q -f "$ROLLBACK" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: rollback overwrote an unreviewed body" >&2
  exit 1
fi
grep -q "is not the 20261128165939 definition" "$ERROR_FILE" || { cat "$ERROR_FILE" >&2; exit 1; }
echo "ok: rollback refuses an unreviewed body"

echo "exchange-rankings-stats-pk-lookup PG17 proof passed"
