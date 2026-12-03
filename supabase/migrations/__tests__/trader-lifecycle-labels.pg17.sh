#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261130114537: trader lifecycle labels T1-T7.
#
#   + each label is assigned by the documented first-match order
#     (T1 user link > T2 served rank > T3 stale residue > T7 stopped source >
#      T4/T5/T6 by last_seen_at), with the serving name (legacy_platform)
#     used to match user links and ranks
#   + a pass runs in bounded primary-key batches with a resumable cursor,
#     counts every label once, and completes; a second pass inside the
#     minimum interval is 'fresh', a concurrent runner gets 'busy'
#   + a repeated pass writes no row; a label change rewrites only that row;
#     a label whose trader is gone is removed
#   + the lookup returns labels by (serving name, source_trader_id), at most
#     1,000 per call; neither function is callable by browsers
#   = no trigger or foreign key is added to any existing table (arena.traders,
#     arena.sources and the worker-pinned tables keep their trigger set)
# The migration is applied by a non-superuser owner. Isolated cluster on a
# private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
NEW_MIGRATION="$ROOT_DIR/supabase/migrations/20261130114537_trader_lifecycle_labels.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ "$("$PG_BIN/psql" --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This proof requires PostgreSQL 17" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d /tmp/trader-lifecycle-labels-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((50000 + ($$ % 3000)))}"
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

psql_as() {
  local role="$1"
  shift
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated LOGIN NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE, TEMPORARY ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

# Fixture: the production shapes the migration reads (columns it uses only).
psql_as postgres -q <<'SQL'
CREATE SCHEMA arena;
GRANT USAGE ON SCHEMA arena, public TO anon, authenticated, service_role;
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_capture_contracts (source_id smallint, adapter_slug text);
CREATE FUNCTION arena.leaderboard_capture_contract_registered(p_source_id integer, p_adapter_slug text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM arena.leaderboard_capture_contracts c
                 WHERE c.source_id = p_source_id AND c.adapter_slug = p_adapter_slug)
$$;
CREATE TABLE arena.traders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id) ON DELETE CASCADE,
  exchange_trader_id text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  meta jsonb NOT NULL DEFAULT '{}',
  UNIQUE (source_id, exchange_trader_id)
);
-- A guard trigger on arena.sources stands in for the pinned trigger set.
CREATE FUNCTION arena.fixture_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER sources_fixture_guard BEFORE UPDATE ON arena.sources
  FOR EACH ROW EXECUTE FUNCTION arena.fixture_guard();
CREATE TABLE public.leaderboard_ranks (
  id bigserial,
  season_id text NOT NULL,
  source text NOT NULL,
  source_trader_id text NOT NULL,
  rank integer,
  computed_at timestamptz,
  rank_publication_id uuid,
  PRIMARY KEY (id, season_id),
  UNIQUE (season_id, source, source_trader_id)
) PARTITION BY LIST (season_id);
CREATE TABLE public.lr_7d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('7D');
CREATE TABLE public.lr_30d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('30D');
CREATE TABLE public.lr_90d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('90D');
CREATE TABLE arena.public_ranked_leaderboard_serving_sources (
  season_id text NOT NULL,
  source text NOT NULL,
  score_cohort_id uuid NOT NULL,
  PRIMARY KEY (season_id, source)
);
CREATE TABLE public.follows (user_id uuid, trader_id text NOT NULL);
CREATE TABLE public.trader_follows (user_id uuid, source text, trader_id text NOT NULL);
CREATE TABLE public.trader_watchlist (user_id uuid, source text NOT NULL, source_trader_id text NOT NULL);
CREATE TABLE public.trader_claims (user_id uuid, source text NOT NULL, trader_id text NOT NULL, status text);
CREATE TABLE public.user_linked_traders (user_id uuid, source text NOT NULL, trader_id text NOT NULL);
CREATE TABLE public.trader_alerts (user_id uuid, source text, trader_id text NOT NULL);

INSERT INTO arena.sources (id, slug, adapter_slug, status, meta) VALUES
  (1, 'binance_futures', 'binance', 'active', '{}'),
  (2, 'bybit_copytrade', 'bybit', 'active', '{"legacy_platform": "bybit"}'),
  (3, 'bitget_futures', 'bitget', 'active', '{}'),   -- S5: no contract
  (4, 'coinex_futures', 'coinex', 'inactive', '{}');  -- S4
INSERT INTO arena.leaderboard_capture_contracts VALUES (1, 'binance'), (2, 'bybit'), (4, 'coinex');

INSERT INTO arena.traders (source_id, exchange_trader_id, last_seen_at, meta) VALUES
  (1, 'bn-follow',  now() - interval '200 days', '{}'),           -- 1  T1 follows (no source)
  (1, 'bn-ranked',  now(),                       '{}'),           -- 2  T2
  (3, 'bg-resid',   now() - interval '100 days', '{}'),           -- 3  T3 (stopped source, stale row)
  (3, 'bg-dead',    now() - interval '100 days', '{}'),           -- 4  T7 (S5)
  (4, 'cx-1',       now(),                       '{}'),           -- 5  T7 (S4)
  (1, 'bn-active',  now() - interval '1 day',    '{}'),           -- 6  T4
  (1, 'bn-recent',  now() - interval '30 days',  '{}'),           -- 7  T5
  (1, 'bn-dormant', now() - interval '120 days', '{}'),           -- 8  T6
  (2, 'by-watch',   now() - interval '200 days', '{}'),           -- 9  T1 watchlist by serving name
  (2, 'by-wrong',   now() - interval '1 day',    '{}'),           -- 10 T4 (watched under another source)
  (1, 'bn-hidden',  now(),                       '{}'),           -- 11 T4 (old-cohort row, 1 day old)
  (1, 'bn-claimed', now() - interval '400 days', '{"claimed": "true"}'); -- 12 T1 meta.claimed

INSERT INTO arena.public_ranked_leaderboard_serving_sources VALUES
  ('90D', 'binance_futures', '00000000-0000-4000-8000-000000000090'),
  ('90D', 'bybit', '00000000-0000-4000-8000-000000000090');
INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, rank, computed_at, rank_publication_id) VALUES
  ('90D', 'binance_futures', 'bn-ranked', 1, now(), '00000000-0000-4000-8000-000000000090'),
  ('90D', 'binance_futures', 'bn-hidden', NULL, now() - interval '1 day', '00000000-0000-4000-8000-000000000001'),
  ('90D', 'bitget_futures', 'bg-resid', NULL, now() - interval '100 days', '00000000-0000-4000-8000-000000000002');
INSERT INTO public.follows VALUES (NULL, 'bn-follow');
INSERT INTO public.trader_watchlist VALUES (NULL, 'bybit', 'by-watch'), (NULL, 'binance_futures', 'by-wrong');
SQL

trigger_catalog() {
  psql_as postgres -Atqc "
    SELECT pg_catalog.string_agg(c.relname || ':' || t.tgname, ',' ORDER BY c.relname, t.tgname)
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    WHERE c.relname <> 'trader_lifecycle' AND c.relname <> 'trader_lifecycle_refresh_state'"
}
TRIGGERS_BEFORE="$(trigger_catalog)"

PGOPTIONS='-c client_min_messages=warning' psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
assert_equal "no trigger (incl. FK RI triggers) is added to an existing table" \
  "$TRIGGERS_BEFORE" "$(trigger_catalog)"
assert_equal "the label tables have no trigger and no foreign key" "0|0" "$(psql_as postgres -Atqc "
  SELECT (SELECT pg_catalog.count(*) FROM pg_catalog.pg_trigger
          WHERE tgrelid IN ('arena.trader_lifecycle'::regclass, 'arena.trader_lifecycle_refresh_state'::regclass))
    || '|' || (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint
          WHERE contype = 'f' AND conrelid IN ('arena.trader_lifecycle'::regclass,
                                                'arena.trader_lifecycle_refresh_state'::regclass))")"

refresh() {
  psql_as service_role -Atqc "SET statement_timeout = '15s';
    SELECT arena.refresh_trader_lifecycle_batch($1, $2)::text"
}
field() {
  node -e 'const v=JSON.parse(process.argv[1]); const x=v[process.argv[2]]; console.log(typeof x === "object" ? JSON.stringify(x) : String(x))' "$1" "$2"
}

OUT="$(refresh 5 20)"
assert_equal "batch 1 of 12 processes 5 and continues" "progress|5|5" \
  "$(field "$OUT" status)|$(field "$OUT" processed)|$(field "$OUT" cursor)"
OUT="$(refresh 5 20)"
assert_equal "batch 2 resumes at the cursor" "progress|5|10" \
  "$(field "$OUT" status)|$(field "$OUT" processed)|$(field "$OUT" cursor)"
OUT="$(refresh 5 20)"
assert_equal "batch 3 completes the pass" "completed|2|0" \
  "$(field "$OUT" status)|$(field "$OUT" processed)|$(field "$OUT" cursor)"
assert_equal "pass counts cover every identity once" \
  '{"T1":3,"T2":1,"T3":1,"T4":3,"T5":1,"T6":1,"T7":2}' "$(field "$OUT" pass_counts)"
assert_equal "each identity has its label by the first-match order" \
  "bn-follow:T1,bn-ranked:T2,bg-resid:T3,bg-dead:T7,cx-1:T7,bn-active:T4,bn-recent:T5,bn-dormant:T6,by-watch:T1,by-wrong:T4,bn-hidden:T4,bn-claimed:T1" \
  "$(psql_as postgres -Atqc "
    SELECT pg_catalog.string_agg(t.exchange_trader_id || ':' || l.lifecycle, ',' ORDER BY t.id)
    FROM arena.traders t JOIN arena.trader_lifecycle l ON l.trader_id = t.id")"
assert_equal "the cursor state records the completed pass" "0|true" "$(psql_as postgres -Atqc "
  SELECT cursor_trader_id || '|' || (last_completed_at IS NOT NULL)
  FROM arena.trader_lifecycle_refresh_state")"

assert_equal "a pass inside the minimum interval is skipped" "fresh" "$(field "$(refresh 5 20)" status)"

# Busy: another session holds the refresh lock.
psql_as postgres -qc "BEGIN; SELECT pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended('arena.trader_lifecycle', 0)); SELECT pg_catalog.pg_sleep(3); COMMIT;" \
  >/dev/null &
HOLDER=$!
sleep 1
assert_equal "a concurrent runner is told the refresh is busy" "busy" "$(field "$(refresh 5 0)" status)"
wait "$HOLDER"

# A new pass with nothing changed writes no row.
CHANGED_AT_BEFORE="$(psql_as postgres -Atqc "SELECT pg_catalog.max(changed_at) FROM arena.trader_lifecycle")"
TOTAL=0
for _ in 1 2 3; do
  OUT="$(refresh 5 0)"
  TOTAL=$((TOTAL + $(field "$OUT" changed)))
done
assert_equal "an unchanged pass writes nothing" "completed|0" "$(field "$OUT" status)|$TOTAL"
assert_equal "no changed_at moved" "$CHANGED_AT_BEFORE" \
  "$(psql_as postgres -Atqc "SELECT pg_catalog.max(changed_at) FROM arena.trader_lifecycle")"

# One identity comes back (T6 -> T4), one is gone, the residue row is purged.
psql_as postgres -q <<'SQL'
UPDATE arena.traders SET last_seen_at = now() WHERE exchange_trader_id = 'bn-dormant';
DELETE FROM arena.traders WHERE exchange_trader_id = 'bn-claimed';
DELETE FROM public.leaderboard_ranks WHERE source_trader_id = 'bg-resid';
SQL
TOTAL=0
for _ in 1 2 3; do
  OUT="$(refresh 5 0)"
  TOTAL=$((TOTAL + $(field "$OUT" changed)))
  REMOVED="$(field "$OUT" removed)"
done
assert_equal "only the two changed labels are rewritten, the gone one removed" "completed|2|1" \
  "$(field "$OUT" status)|$TOTAL|$REMOVED"
assert_equal "the changed labels" "bn-dormant:T4,bg-resid:T7|11" "$(psql_as postgres -Atqc "
  SELECT pg_catalog.string_agg(t.exchange_trader_id || ':' || l.lifecycle, ',' ORDER BY t.id DESC)
    FILTER (WHERE t.exchange_trader_id IN ('bn-dormant', 'bg-resid'))
    || '|' || pg_catalog.count(*)
  FROM arena.trader_lifecycle l JOIN arena.traders t ON t.id = l.trader_id")"
assert_equal "no label row is left for a gone identity" "0" "$(psql_as postgres -Atqc "
  SELECT pg_catalog.count(*) FROM arena.trader_lifecycle l
  WHERE NOT EXISTS (SELECT 1 FROM arena.traders t WHERE t.id = l.trader_id)")"

# Lookup by serving name.
assert_equal "lookup returns labels by serving name and skips unknowns" \
  "binance_futures:bn-ranked:T2,bybit:by-watch:T1" "$(psql_as service_role -Atqc "
  SELECT pg_catalog.string_agg(source || ':' || source_trader_id || ':' || lifecycle, ',' ORDER BY source)
  FROM public.arena_trader_lifecycle_lookup('[
    {\"source\": \"bybit\", \"source_trader_id\": \"by-watch\"},
    {\"source\": \"binance_futures\", \"source_trader_id\": \"bn-ranked\"},
    {\"source\": \"bybit_copytrade\", \"source_trader_id\": \"by-watch\"},
    {\"source\": \"nope\", \"source_trader_id\": \"x\"}]'::jsonb)")"
assert_equal "lookup is bounded to 1,000 traders" "54000" "$(psql_as service_role -Atq -v VERBOSITY=verbose -c "
  SELECT * FROM public.arena_trader_lifecycle_lookup((SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('source', 'bybit', 'source_trader_id', n::text))
    FROM pg_catalog.generate_series(1, 1001) n))" 2>&1 | grep -o 'ERROR:  [0-9A-Z]\{5\}' | sed 's/ERROR:  //')"
assert_equal "browsers cannot call either function or read the table" "false|false|false|false" \
  "$(psql_as postgres -Atqc "
  SELECT pg_catalog.has_function_privilege('anon', 'public.arena_trader_lifecycle_lookup(jsonb)', 'EXECUTE')
    || '|' || pg_catalog.has_function_privilege('authenticated', 'public.arena_trader_lifecycle_lookup(jsonb)', 'EXECUTE')
    || '|' || pg_catalog.has_function_privilege('anon', 'arena.refresh_trader_lifecycle_batch(integer,integer)', 'EXECUTE')
    || '|' || pg_catalog.has_table_privilege('authenticated', 'arena.trader_lifecycle', 'SELECT')")"

# Replay of the migration changes nothing.
PGOPTIONS='-c client_min_messages=warning' psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
assert_equal "a replay keeps labels and triggers" "11|$TRIGGERS_BEFORE" "$(psql_as postgres -Atqc "
  SELECT pg_catalog.count(*) FROM arena.trader_lifecycle")|$(trigger_catalog)"

echo "trader lifecycle labels PostgreSQL 17 proof passed"
