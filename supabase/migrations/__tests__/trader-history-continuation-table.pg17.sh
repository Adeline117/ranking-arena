#!/usr/bin/env bash

# Executable PostgreSQL 17 proof for
# 20261128181305_trader_history_continuation_table.sql (#621). It owns an
# isolated temporary cluster and never connects to a developer or remote DB.
#
# arena.traders is taken verbatim from the migration that created it. The
# worker statements are read verbatim from
# worker/src/ingest/processors/tier-b-history-continuation.ts.
#
# Proves:
#   1. the backfill copies every traders.meta.history_truncated[kind] entry
#      (270,000 traders, production-like meta), byte-for-byte, and leaves
#      arena.traders unchanged; the table is RLS-enabled, owned by postgres,
#      with no anon/authenticated access;
#   2. a replay is a no-op: nothing copied again, a cleared marker is not
#      resurrected, arena.traders unchanged;
#   3. THE KEY PROPERTY: while an open board publication holds the traders
#      row locks (FOR SHARE, then the publication upsert, left uncommitted),
#      every worker marker statement on the new table (first INSERT, re-arm,
#      read, compare-and-set, compare-and-clear) completes under
#      lock_timeout = 200ms, and the previous statement on traders.meta times
#      out (55P03);
#   4. the compare-and-set and the clear only match the exact marker read;
#      under a FOR UPDATE key lock (no publication takes one) only a first
#      marker INSERT waits, on the foreign key check;
#   5. a history_truncated with a foreign kind or a non-object layout is
#      refused and nothing is created;
#   6. ON DELETE CASCADE removes a deleted trader's markers; during an open
#      publication the migration gives up after lock_timeout (3 s), creates
#      nothing, and a retry succeeds;
#   7. the rollback drops the table, leaves arena.traders unchanged, and the
#      migration applies again.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261128181305_trader_history_continuation_table.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261128181305_trader_history_continuation_table.rollback.sql"
WORKER_SOURCE="$ROOT_DIR/worker/src/ingest/processors/tier-b-history-continuation.ts"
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

TMP_ROOT="$(mktemp -d /tmp/history-continuation-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
FIXTURE_FILE="$TMP_ROOT/fixture.sql"
PUBLICATION_LOG="$TMP_ROOT/publication.log"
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

now_ms() {
  python3 -c 'import time; print(int(time.time() * 1000))'
}

# Copy one statement verbatim out of a migration: from the line that starts
# with $2 through the first line ending in ';'.
extract_statement() {
  local file="$1" start="$2" out
  out="$(awk -v start="$start" '
    !found && index($0, start) == 1 { found = 1 }
    found { print; if ($0 ~ /;[[:space:]]*$/) exit }
  ' "$file")"
  if [[ -z "$out" ]]; then
    echo "statement not found in $file: $start" >&2
    exit 1
  fi
  printf '%s\n' "$out"
}

# One exported SQL template literal of the worker module, verbatim.
worker_sql() {
  node -e '
    const fs = require("fs")
    const [file, name] = process.argv.slice(1)
    const source = fs.readFileSync(file, "utf8")
    const match = source.match(new RegExp("export const " + name + " = `([^`]*)`"))
    if (!match || match[1].includes("${")) { console.error("worker SQL not found: " + name); process.exit(1) }
    process.stdout.write(match[1])
  ' "$WORKER_SOURCE" "$1"
}

# The worker statements as prepared statements (the worker sends the same
# parameters, untyped, through node-pg).
prepare_worker_sql() {
  cat <<SQL
PREPARE record_marker(bigint, text, int, text, jsonb) AS $(worker_sql RECORD_HISTORY_TRUNCATION_SQL);
PREPARE read_marker(bigint, text) AS $(worker_sql READ_HISTORY_TRUNCATION_SQL);
PREPARE cas_marker(bigint, text, jsonb, jsonb) AS $(worker_sql CAS_HISTORY_CONTINUATION_SQL);
PREPARE clear_marker(bigint, text, jsonb) AS $(worker_sql CLEAR_HISTORY_TRUNCATION_SQL);
PREPARE legacy_record_marker(bigint, text, int, text, jsonb) AS $(worker_sql LEGACY_RECORD_HISTORY_TRUNCATION_SQL);
PREPARE legacy_cas_marker(bigint, text, jsonb, jsonb) AS $(worker_sql LEGACY_CAS_HISTORY_CONTINUATION_SQL);
SQL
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
{
  echo 'CREATE SCHEMA arena;'
  echo 'GRANT USAGE ON SCHEMA arena TO anon, authenticated, service_role;'
  echo 'ALTER DEFAULT PRIVILEGES IN SCHEMA arena GRANT ALL ON TABLES TO service_role;'
  echo 'ALTER DEFAULT PRIVILEGES IN SCHEMA arena GRANT SELECT ON TABLES TO anon, authenticated;'
  echo 'CREATE TABLE arena.sources (id smallint PRIMARY KEY, slug text UNIQUE NOT NULL);'
  extract_statement "$IDENTITY" 'CREATE TABLE arena.traders ('
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_kind '
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_wallet '
  extract_statement "$IDENTITY" 'CREATE INDEX idx_arena_traders_unmirrored '
  echo 'ALTER TABLE arena.traders ENABLE ROW LEVEL SECURITY;'
} >"$FIXTURE_FILE"
psql_db postgres -q -f "$FIXTURE_FILE"

# 270,000 traders (production size) with production-like meta; 1,500 carry
# an orders marker, 300 of them also a transfers marker, one an invalid
# marker and one a JSON null (both copied as they are: the worker reads them
# as invalid_marker / no_marker, exactly as from traders.meta).
psql_db postgres -q <<'SQL'
INSERT INTO arena.sources SELECT g, 'src' || g FROM pg_catalog.generate_series(1, 30) AS g;
INSERT INTO arena.traders (source_id, exchange_trader_id, nickname, meta)
SELECT (g % 30) + 1, 'T' || g, 'nick' || g,
       pg_catalog.jsonb_build_object(
         'level', g % 7,
         'country', 'XX',
         'tags', pg_catalog.jsonb_build_array('swing', 'btc', 'high_leverage'),
         'badges', pg_catalog.jsonb_build_array('kol'),
         'profile_note', pg_catalog.repeat(pg_catalog.md5(g::text), 24)
       )
       || CASE WHEN g % 180 = 0 THEN pg_catalog.jsonb_build_object(
            'history_truncated',
            pg_catalog.jsonb_build_object(
              'orders', pg_catalog.jsonb_build_object(
                'detected_at', '2026-11-20T00:00:00+00:00',
                'page_cap', 25,
                'oldest_captured_at', '2026-11-01T00:00:00.000Z',
                'continuation', pg_catalog.jsonb_build_object(
                  'state', 'pending', 'mode', 'page_offset', 'resume_page', 26,
                  'boundary_at', '2026-11-01T00:00:00.000Z', 'runs', g % 4,
                  'last_error', NULL)))
            || CASE WHEN g % 900 = 0 THEN pg_catalog.jsonb_build_object(
                 'transfers', pg_catalog.jsonb_build_object(
                   'detected_at', '2026-11-21T00:00:00+00:00',
                   'page_cap', 10,
                   'oldest_captured_at', NULL,
                   'continuation', pg_catalog.jsonb_build_object(
                     'state', 'unsupported', 'reason', 'surface_auth_gated')))
               ELSE '{}'::jsonb END)
          ELSE '{}'::jsonb END
  FROM pg_catalog.generate_series(1, 270000) AS g;
UPDATE arena.traders SET meta = meta || '{"history_truncated": {"orders": {"page_cap": "bad"}}}'
 WHERE exchange_trader_id = 'T1';
UPDATE arena.traders SET meta = meta || '{"history_truncated": {"transfers": null}}'
 WHERE exchange_trader_id = 'T2';
ANALYZE arena.traders;
SQL

traders_digest() {
  psql_db "$1" -Atqc "SELECT pg_catalog.md5(pg_catalog.string_agg(t::text, '|' ORDER BY t.id)) FROM arena.traders AS t"
}
table_digest() {
  psql_db "$1" -Atqc "SELECT COALESCE(pg_catalog.md5(pg_catalog.string_agg(c.trader_id || ':' || c.kind || ':' || c.marker::text, '|' ORDER BY c.trader_id, c.kind)), 'empty') FROM arena.trader_history_continuation AS c"
}
source_entries() {
  psql_db "$1" -Atqc "SELECT pg_catalog.count(*) FROM arena.traders AS t CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(t.meta->'history_truncated') AS k WHERE t.meta ? 'history_truncated'"
}

for db in pristine busy bad_kind bad_layout; do clone_db postgres "$db"; done

# ---- 1. backfill ----------------------------------------------------------
before_traders="$(traders_digest postgres)"
expected_entries="$(source_entries postgres)"
assert_equal "fixture has 1500 orders + 300 transfers + 2 odd markers" "1802" "$expected_entries"
started="$(now_ms)"
psql_db postgres -q -f "$TARGET"
elapsed=$(($(now_ms) - started))
echo "info: migration on 270,000 traders took ${elapsed} ms (local PG17)"
assert_equal "backfill copies every marker" "$expected_entries" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation")"
assert_equal "every copied marker equals traders.meta.history_truncated[kind]" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.traders AS t CROSS JOIN LATERAL pg_catalog.jsonb_each(t.meta->'history_truncated') AS e WHERE t.meta ? 'history_truncated' AND NOT EXISTS (SELECT 1 FROM arena.trader_history_continuation AS c WHERE c.trader_id = t.id AND c.kind = e.key AND c.marker = e.value)")"
assert_equal "invalid and null markers are copied as they are" '{"page_cap": "bad"}|null' \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.string_agg(c.marker::text, '|' ORDER BY t.exchange_trader_id) FROM arena.trader_history_continuation AS c JOIN arena.traders AS t ON t.id = c.trader_id WHERE t.exchange_trader_id IN ('T1', 'T2')")"
assert_equal "arena.traders is unchanged (meta key kept)" "$before_traders" "$(traders_digest postgres)"
assert_equal "table is RLS-enabled and owned by postgres" "true|postgres" \
  "$(psql_db postgres -Atqc "SELECT c.relrowsecurity || '|' || pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class AS c WHERE c.oid = 'arena.trader_history_continuation'::regclass")"
assert_equal "anon/authenticated have no privilege; service_role only SELECT" "false|false|true|false" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.has_table_privilege('anon', 'arena.trader_history_continuation', 'SELECT') || '|' || pg_catalog.has_table_privilege('authenticated', 'arena.trader_history_continuation', 'SELECT') || '|' || pg_catalog.has_table_privilege('service_role', 'arena.trader_history_continuation', 'SELECT') || '|' || pg_catalog.has_table_privilege('service_role', 'arena.trader_history_continuation', 'INSERT')")"
assert_equal "no policy for anon/authenticated" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM pg_catalog.pg_policy AS p WHERE p.polrelid = 'arena.trader_history_continuation'::regclass AND (p.polroles && ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid] OR 0 = ANY (p.polroles))")"
assert_equal "no user trigger on arena.traders" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM pg_catalog.pg_trigger WHERE tgrelid = 'arena.traders'::regclass AND NOT tgisinternal")"

# ---- 2. replay ------------------------------------------------------------
psql_db postgres -qc "DELETE FROM arena.trader_history_continuation WHERE trader_id = (SELECT id FROM arena.traders WHERE exchange_trader_id = 'T180') AND kind = 'orders'"
before_table="$(table_digest postgres)"
psql_db postgres -q -f "$TARGET"
assert_equal "replay copies nothing (a cleared marker is not resurrected)" "$before_table" "$(table_digest postgres)"
assert_equal "replay leaves arena.traders unchanged" "$before_traders" "$(traders_digest postgres)"

# ---- 3. lock property -----------------------------------------------------
# A board publication: lock the board's traders FOR SHARE, upsert them with
# the publication's statement (lib/ingest/serving/publish.ts upsertTraders),
# then keep the transaction open as it does while it writes trust
# observations and artifacts.
PGAPPNAME=publication psql_db postgres -q >"$PUBLICATION_LOG" 2>&1 <<'SQL' &
BEGIN;
SELECT pg_catalog.count(*) FROM (
  SELECT trader.exchange_trader_id FROM arena.traders AS trader
   WHERE trader.source_id = 1 FOR SHARE OF trader) AS locked;
INSERT INTO arena.traders
   (source_id, exchange_trader_id, nickname, avatar_url_origin, wallet_address,
    trader_kind, bot_strategy, meta, last_seen_at)
SELECT source_id, exchange_trader_id, nickname, NULL, NULL, trader_kind, bot_strategy,
       '{"level": 1}'::jsonb, now()
  FROM arena.traders WHERE source_id = 1
ON CONFLICT (source_id, exchange_trader_id) DO UPDATE SET
  nickname          = COALESCE(EXCLUDED.nickname, arena.traders.nickname),
  avatar_url_origin = COALESCE(EXCLUDED.avatar_url_origin, arena.traders.avatar_url_origin),
  wallet_address    = COALESCE(EXCLUDED.wallet_address, arena.traders.wallet_address),
  meta              = arena.traders.meta || EXCLUDED.meta,
  last_seen_at      = now()
WHERE arena.traders.trader_kind IS NOT DISTINCT FROM EXCLUDED.trader_kind
  AND arena.traders.bot_strategy IS NOT DISTINCT FROM EXCLUDED.bot_strategy;
SELECT pg_catalog.pg_sleep(60);
COMMIT;
SQL
publication_pid=$!
for _ in {1..200}; do
  if [[ "$(psql_db postgres -Atqc "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name = 'publication' AND state = 'active' AND query LIKE '%pg_sleep%')")" == "t" ]]; then
    break
  fi
  sleep 0.05
done
assert_equal "publication holds row locks on source 1" "t" \
  "$(psql_db postgres -Atqc "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name = 'publication' AND query LIKE '%pg_sleep%')")"

# T1020 (source 1, no marker) gets its first marker, an INSERT that checks
# the foreign key; T3600 (source 1) had an orders marker before the
# migration and is re-armed (ON CONFLICT DO UPDATE).
marker_trader="$(psql_db postgres -Atqc "SELECT id FROM arena.traders WHERE exchange_trader_id = 'T1020'")"
armed_trader="$(psql_db postgres -Atqc "SELECT id FROM arena.traders WHERE exchange_trader_id = 'T3600'")"
assert_equal "both traders belong to the locked board" "1|1" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.string_agg(source_id::text, '|' ORDER BY id) FROM arena.traders WHERE id IN ($marker_trader, $armed_trader)")"
assert_equal "publication's row lock blocks a traders.meta write (sanity)" "t" \
  "$(psql_db postgres -Atqc "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks AS l JOIN pg_catalog.pg_stat_activity AS a ON a.pid = l.pid WHERE a.application_name = 'publication' AND l.locktype = 'transactionid' AND l.granted)")"

CONT_PENDING='{"state":"pending","mode":"page_offset","resume_page":26,"boundary_at":"2026-11-01T00:00:00.000Z","runs":0,"last_error":null}'
CONT_ADVANCED='{"state":"pending","mode":"page_offset","resume_page":51,"boundary_at":"2026-10-01T00:00:00.000Z","runs":1,"last_error":null}'
started="$(now_ms)"
lock_out="$(psql_db postgres -At <<SQL
SET lock_timeout = '200ms';
$(prepare_worker_sql)
\\timing on
EXECUTE record_marker($marker_trader, 'orders', 25, '2026-11-01T00:00:00.000Z', '$CONT_PENDING');
EXECUTE record_marker($armed_trader, 'orders', 25, '2026-11-02T00:00:00.000Z', '$CONT_PENDING');
EXECUTE read_marker($marker_trader, 'orders');
SQL
)"
elapsed=$(($(now_ms) - started))
expected_marker="$(psql_db postgres -Atqc "SELECT marker::text FROM arena.trader_history_continuation WHERE trader_id = $marker_trader AND kind = 'orders'")"
assert_equal "first INSERT and re-arm complete under the publication's row locks" "2" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation WHERE trader_id IN ($marker_trader, $armed_trader) AND kind = 'orders' AND marker->>'page_cap' = '25'")"
armed_marker="$(psql_db postgres -Atqc "SELECT marker::text FROM arena.trader_history_continuation WHERE trader_id = $armed_trader AND kind = 'orders'")"
cas_out="$(psql_db postgres -At <<SQL
SET lock_timeout = '200ms';
$(prepare_worker_sql)
\\timing on
EXECUTE cas_marker($marker_trader, 'orders', '{"stale": true}', '$CONT_ADVANCED');
EXECUTE cas_marker($marker_trader, 'orders', '$expected_marker', '$CONT_ADVANCED');
EXECUTE clear_marker($armed_trader, 'orders', '{"stale": true}');
EXECUTE clear_marker($armed_trader, 'orders', '$armed_marker');
SQL
)"
elapsed=$((elapsed + $(now_ms) - started))
assert_equal "compare-and-set and clear complete; only the exact marker matches" \
  "UPDATE 0
UPDATE 1
DELETE 0
DELETE 1" "$(printf '%s\n' "$cas_out" | grep -E '^(UPDATE|DELETE) ')"
assert_equal "compare-and-set stored the advanced continuation" "51|1" \
  "$(psql_db postgres -Atqc "SELECT (marker->'continuation'->>'resume_page') || '|' || (marker->'continuation'->>'runs') FROM arena.trader_history_continuation WHERE trader_id = $marker_trader AND kind = 'orders'")"
assert_equal "clear removed the re-armed marker" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation WHERE trader_id = $armed_trader AND kind = 'orders'")"
echo "info: marker statements under the open publication (server-side, ms): $(printf '%s\n%s\n' "$lock_out" "$cas_out" | sed -n 's/^Time: \([0-9.]*\) ms.*/\1/p' | paste -sd ' ' -)"
echo "info: wall clock incl. psql start-up: ${elapsed} ms"

if psql_db postgres -q >"$ERROR_FILE" 2>&1 <<SQL; then
SET lock_timeout = '200ms';
$(prepare_worker_sql)
EXECUTE legacy_record_marker($marker_trader, 'orders', 25, '2026-11-01T00:00:00.000Z', '$CONT_PENDING');
SQL
  echo "FAIL: the previous traders.meta marker write did not wait on the publication" >&2
  exit 1
fi
assert_equal "the previous traders.meta marker write waits and times out (55P03)" "1" \
  "$(grep -c 'canceling statement due to lock timeout' "$ERROR_FILE")"

psql_db postgres -qAtc "SELECT pg_catalog.pg_cancel_backend(pid) FROM pg_catalog.pg_stat_activity WHERE application_name = 'publication'" >/dev/null
wait "$publication_pid" || true
assert_equal "publication was still open when cancelled (rolled back)" "1" \
  "$(grep -c 'canceling statement due to user request' "$PUBLICATION_LOG")"

# ---- 3b. a key lock (FOR UPDATE) -----------------------------------------
# No publication takes it (only a trader DELETE or key change would), but it
# bounds the claim: the compare-and-set of an existing marker
# still completes; only the FIRST marker INSERT of that trader waits, on the
# foreign key's FOR KEY SHARE check.
fresh_trader="$(psql_db postgres -Atqc "SELECT id FROM arena.traders WHERE exchange_trader_id = 'T2040'")"
assert_equal "T2040 has no marker" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation WHERE trader_id = $fresh_trader")"
PGAPPNAME=keylock psql_db postgres -q >"$PUBLICATION_LOG" 2>&1 <<SQL &
BEGIN;
SELECT pg_catalog.count(*) FROM (
  SELECT id FROM arena.traders WHERE id IN ($marker_trader, $fresh_trader) FOR UPDATE) AS locked;
SELECT pg_catalog.pg_sleep(60);
COMMIT;
SQL
keylock_pid=$!
for _ in {1..200}; do
  if [[ "$(psql_db postgres -Atqc "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name = 'keylock' AND state = 'active' AND query LIKE '%pg_sleep%')")" == "t" ]]; then
    break
  fi
  sleep 0.05
done
current_marker="$(psql_db postgres -Atqc "SELECT marker::text FROM arena.trader_history_continuation WHERE trader_id = $marker_trader AND kind = 'orders'")"
keylock_out="$(psql_db postgres -At <<SQL
SET lock_timeout = '200ms';
$(prepare_worker_sql)
EXECUTE cas_marker($marker_trader, 'orders', '$current_marker', '$CONT_PENDING');
SQL
)" || true
if psql_db postgres -q >"$ERROR_FILE" 2>&1 <<SQL; then
SET lock_timeout = '200ms';
$(prepare_worker_sql)
EXECUTE record_marker($fresh_trader, 'orders', 25, '2026-11-01T00:00:00.000Z', '$CONT_PENDING');
SQL
  echo "FAIL: a first marker INSERT did not wait on a FOR UPDATE key lock" >&2
  exit 1
fi
assert_equal "under FOR UPDATE: compare-and-set of an existing marker completes" "UPDATE 1" \
  "$(printf '%s\n' "$keylock_out" | grep -E '^UPDATE ' | head -1)"
assert_equal "under FOR UPDATE: only a first INSERT waits (FK key share)" "1" \
  "$(grep -c 'canceling statement due to lock timeout' "$ERROR_FILE")"
psql_db postgres -qAtc "SELECT pg_catalog.pg_cancel_backend(pid) FROM pg_catalog.pg_stat_activity WHERE application_name = 'keylock'" >/dev/null
wait "$keylock_pid" || true

# ---- 5. refusals ----------------------------------------------------------
psql_db bad_kind -qc "UPDATE arena.traders SET meta = meta || '{\"history_truncated\": {\"positions\": {\"page_cap\": 5}}}' WHERE exchange_trader_id = 'T7'"
if psql_db bad_kind -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a foreign kind was not refused" >&2
  exit 1
fi
assert_equal "a foreign kind is refused" "1" "$(grep -c 'kind other than orders/transfers' "$ERROR_FILE")"
assert_equal "refusal creates nothing" "" \
  "$(psql_db bad_kind -Atqc "SELECT pg_catalog.to_regclass('arena.trader_history_continuation')")"

psql_db bad_layout -qc "UPDATE arena.traders SET meta = meta || '{\"history_truncated\": [1]}' WHERE exchange_trader_id = 'T8'"
if psql_db bad_layout -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: a non-object history_truncated was not refused" >&2
  exit 1
fi
assert_equal "a non-object history_truncated is refused" "1" "$(grep -c 'not a JSON object' "$ERROR_FILE")"
assert_equal "refusal creates nothing" "" \
  "$(psql_db bad_layout -Atqc "SELECT pg_catalog.to_regclass('arena.trader_history_continuation')")"

# ---- 6. cascade -----------------------------------------------------------
cascade_trader="$(psql_db postgres -Atqc "SELECT id FROM arena.traders WHERE exchange_trader_id = 'T900'")"
assert_equal "T900 has two markers" "2" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation WHERE trader_id = $cascade_trader")"
psql_db postgres -qc "DELETE FROM arena.traders WHERE id = $cascade_trader"
assert_equal "deleting a trader deletes its markers" "0" \
  "$(psql_db postgres -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation WHERE trader_id = $cascade_trader")"

# ---- 6b. migration during a publication ----------------------------------
# The foreign key's SHARE ROW EXCLUSIVE lock conflicts with a publication's
# ROW EXCLUSIVE: the migration gives up after lock_timeout (3 s), changes
# nothing, and a retry after the publication succeeds.
PGAPPNAME=busy_publication psql_db busy -q >"$PUBLICATION_LOG" 2>&1 <<'SQL' &
BEGIN;
UPDATE arena.traders SET last_seen_at = now() WHERE source_id = 1;
SELECT pg_catalog.pg_sleep(60);
COMMIT;
SQL
busy_pid=$!
for _ in {1..200}; do
  if [[ "$(psql_db busy -Atqc "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name = 'busy_publication' AND state = 'active' AND query LIKE '%pg_sleep%')")" == "t" ]]; then
    break
  fi
  sleep 0.05
done
started="$(now_ms)"
if psql_db busy -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
  echo "FAIL: the migration did not wait on the open publication" >&2
  exit 1
fi
elapsed=$(($(now_ms) - started))
assert_equal "during a publication the migration times out on its lock" "1" \
  "$(grep -c 'canceling statement due to lock timeout' "$ERROR_FILE")"
echo "info: gave up after ${elapsed} ms"
assert_equal "a timed-out migration creates nothing" "" \
  "$(psql_db busy -Atqc "SELECT pg_catalog.to_regclass('arena.trader_history_continuation')")"
psql_db busy -qAtc "SELECT pg_catalog.pg_cancel_backend(pid) FROM pg_catalog.pg_stat_activity WHERE application_name = 'busy_publication'" >/dev/null
wait "$busy_pid" || true
psql_db busy -q -f "$TARGET"
assert_equal "a retry after the publication succeeds" "$(source_entries busy)" \
  "$(psql_db busy -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation")"

# ---- 7. rollback ----------------------------------------------------------
before_traders="$(traders_digest pristine)"
psql_db pristine -q -f "$TARGET"
psql_db pristine -q -f "$ROLLBACK"
assert_equal "rollback drops the table" "" \
  "$(psql_db pristine -Atqc "SELECT pg_catalog.to_regclass('arena.trader_history_continuation')")"
assert_equal "rollback leaves arena.traders unchanged" "$before_traders" "$(traders_digest pristine)"
psql_db pristine -q -f "$ROLLBACK"
psql_db pristine -q -f "$TARGET"
assert_equal "migration applies again after the rollback" "$(source_entries pristine)" \
  "$(psql_db pristine -Atqc "SELECT pg_catalog.count(*) FROM arena.trader_history_continuation")"

echo "PASS: trader_history_continuation PG17 proof"
