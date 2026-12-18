#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261217235440_publication_exclusion_details (#1638)
# and its rollback, with the real recorder of the score worker
# (lib/rankings/publication/publication-exclusion-details.ts).
#   missing  - before the migration the recorder writes nothing, logs once
#              and does not fail.
#   write    - after it, the recorder stores every excluded row with its
#              reason code, ROI, PnL and jsonb values; a non-finite number is
#              kept as text; a capped generation stores the first rows and one
#              'details_truncated' marker.
#   retain   - the same run deletes rows older than 14 days and keeps the rest.
#   acl      - RLS on, no policy; anon and authenticated cannot read or write;
#              service_role reads and cannot write.
#   gate     - the table has no trigger and no foreign key, and no other
#              relation, trigger or constraint of schema arena changed.
#   replay / rollback - the migration replays; the rollback drops the table,
#              is a no-op the second time; the migration applies again.
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261217235440_publication_exclusion_details.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261217235440_publication_exclusion_details.rollback.sql"
DRIVER="$ROOT_DIR/supabase/migrations/__tests__/publication-exclusion-details.driver.mts"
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

TMP_ROOT="$(mktemp -d /tmp/publication-exclusion-details-pg17.XXXXXX)"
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

psql_as() {
  local role="$1"
  shift
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

# $1 label, $2 role, $3 statement: the statement must be refused (42501).
assert_denied() {
  local output
  if output="$(psql_as "$2" -Atqc "$3" 2>&1)"; then
    echo "$1: expected permission denied, statement succeeded" >&2
    exit 1
  fi
  if [[ "$output" != *"permission denied"* ]]; then
    echo "$1: expected permission denied, got: $output" >&2
    exit 1
  fi
  echo "ok: $1"
}

run_driver() {
  (cd "$ROOT_DIR" && PGHOST="$SOCKET_DIR" PGPORT="$PORT" npx --no-install tsx "$DRIVER") >"$1"
  if ! grep -qx 'DRIVER DONE' "$1" || grep -q '^FAIL' "$1"; then
    cat "$1" >&2
    exit 1
  fi
}

# Every relation, trigger and constraint of schema arena except the new table.
arena_catalog() {
  psql_as postgres -Atqc "
    SELECT pg_catalog.md5(COALESCE(pg_catalog.string_agg(item, E'\n' ORDER BY item), ''))
      FROM (
        SELECT 'rel|' || c.relname || '|' || c.relkind::text || '|' || c.relrowsecurity::text
               || '|' || COALESCE(c.relacl::text, '') AS item
          FROM pg_catalog.pg_class AS c
         WHERE c.relnamespace = 'arena'::regnamespace
           AND c.relname NOT LIKE 'rank_publication_exclusions%'
        UNION ALL
        SELECT 'trg|' || t.tgrelid::regclass::text || '|' || t.tgname
          FROM pg_catalog.pg_trigger AS t
          JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
         WHERE c.relnamespace = 'arena'::regnamespace AND NOT t.tgisinternal
        UNION ALL
        SELECT 'con|' || k.conrelid::regclass::text || '|' || k.conname || '|'
               || pg_catalog.pg_get_constraintdef(k.oid)
          FROM pg_catalog.pg_constraint AS k
          JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
         WHERE c.relnamespace = 'arena'::regnamespace
           AND c.relname <> 'rank_publication_exclusions'
      ) AS items"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth=trust --no-instructions >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" -w start \
  -o "-c listen_addresses='' -c unix_socket_directories='$SOCKET_DIR' -p $PORT" >/dev/null

psql_as postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
ALTER ROLE anon LOGIN;
ALTER ROLE authenticated LOGIN;
ALTER ROLE service_role LOGIN;
CREATE SCHEMA arena;
GRANT USAGE ON SCHEMA arena TO anon, authenticated, service_role;
-- A stand-in for the tables the ingest worker startup gate pins.
CREATE TABLE arena.sources (id smallint PRIMARY KEY, slug text NOT NULL UNIQUE);
CREATE FUNCTION arena.sources_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER sources_guard BEFORE INSERT ON arena.sources
  FOR EACH ROW EXECUTE FUNCTION arena.sources_noop();
SQL

catalog_before="$(arena_catalog)"

# missing ------------------------------------------------------------------
run_driver "$TMP_ROOT/missing.out"
assert_equal "missing table: logged once for two generations" "1" \
  "$(grep -c 'is not installed (20261217235440)' "$TMP_ROOT/missing.out")"
assert_equal "missing table: nothing else logged" "1" "$(grep -c '^log ' "$TMP_ROOT/missing.out")"

# apply --------------------------------------------------------------------
psql_as postgres -q -f "$MIGRATION"
psql_as postgres -q -f "$MIGRATION"
echo "ok: migration applies and replays"

# An expired row and a row inside retention, written as the owner.
psql_as postgres -q <<'SQL'
INSERT INTO arena.rank_publication_exclusions
  (created_at, season_id, score_cohort_id, published, source, source_trader_id, reason)
VALUES
  (now() - interval '15 days', '30D', '33333333-3333-4333-8333-333333333333', true, 'okx', 'expired', 'outlier'),
  (now() - interval '13 days', '30D', '33333333-3333-4333-8333-333333333333', true, 'okx', 'kept', 'outlier');
SQL

# write --------------------------------------------------------------------
run_driver "$TMP_ROOT/write.out"
assert_equal "write: published generation rows" \
  "Trader-A|outlier|usd|12000.5|-5|7|true,trader-b|roi_out_of_range|usd||1000000000000|7|true,trader-c|filtered_by_scorer|usd|||7|true" \
  "$(psql_as postgres -Atqc "
    SELECT string_agg(source_trader_id || '|' || reason || '|' || rank_board || '|' ||
                      COALESCE(roi::text, '') || '|' || COALESCE(pnl::text, '') || '|' ||
                      generation_seq || '|' || published, ',' ORDER BY id)
      FROM arena.rank_publication_exclusions
     WHERE score_cohort_id = '11111111-1111-4111-8111-111111111111'")"
assert_equal "write: non-finite values kept as text in details" \
  '{"stage": "scored", "roi_raw": "Infinity", "is_outlier": false, "arena_score": "NaN"}' \
  "$(psql_as postgres -Atqc "
    SELECT details FROM arena.rank_publication_exclusions WHERE source_trader_id = 'trader-b'")"
assert_equal "write: capped generation keeps 3 rows and one marker" \
  "capped-0|outlier,capped-1|outlier,capped-2|outlier,*|details_truncated" \
  "$(psql_as postgres -Atqc "
    SELECT string_agg(source_trader_id || '|' || reason, ',' ORDER BY id)
      FROM arena.rank_publication_exclusions
     WHERE score_cohort_id = '22222222-2222-4222-8222-222222222222'")"
assert_equal "write: marker carries the totals, refused attempt has no generation" \
  '{"recorded": 3, "excluded_total": 9}|false|true' \
  "$(psql_as postgres -Atqc "
    SELECT details::text || '|' || published || '|' || (generation_seq IS NULL)
      FROM arena.rank_publication_exclusions WHERE reason = 'details_truncated'")"
assert_equal "write: truncation is logged" "1" \
  "$(grep -c 'EXCLUSION DETAILS TRUNCATED: recorded 3 of 9' "$TMP_ROOT/write.out")"

# retain -------------------------------------------------------------------
assert_equal "retain: the 15-day-old row is gone, the 13-day-old row stays" "kept" \
  "$(psql_as postgres -Atqc "
    SELECT string_agg(source_trader_id, ',' ORDER BY id)
      FROM arena.rank_publication_exclusions WHERE source = 'okx'")"
assert_equal "retain: logged" "1" \
  "$(grep -c 'retention: deleted 1 row(s) older than 14 days' "$TMP_ROOT/write.out")"

# acl ----------------------------------------------------------------------
assert_equal "acl: RLS on, no policy" "true|0" "$(psql_as postgres -Atqc "
  SELECT c.relrowsecurity || '|' ||
         (SELECT count(*) FROM pg_catalog.pg_policy AS p WHERE p.polrelid = c.oid)
    FROM pg_catalog.pg_class AS c WHERE c.oid = 'arena.rank_publication_exclusions'::regclass")"
assert_denied "acl: anon cannot read" anon "SELECT count(*) FROM arena.rank_publication_exclusions"
assert_denied "acl: authenticated cannot read" authenticated \
  "SELECT count(*) FROM arena.rank_publication_exclusions"
assert_denied "acl: authenticated cannot write" authenticated \
  "DELETE FROM arena.rank_publication_exclusions"
assert_equal "acl: service_role reads" "8" \
  "$(psql_as service_role -Atqc "SELECT count(*) FROM arena.rank_publication_exclusions")"
assert_denied "acl: service_role cannot delete" service_role \
  "DELETE FROM arena.rank_publication_exclusions"
assert_denied "acl: service_role cannot insert" service_role "
  INSERT INTO arena.rank_publication_exclusions
    (season_id, score_cohort_id, published, source, source_trader_id, reason)
  VALUES ('7D', '44444444-4444-4444-8444-444444444444', true, 's', 't', 'r')"

# gate ---------------------------------------------------------------------
assert_equal "gate: no trigger and no foreign key on the new table" "0|0" \
  "$(psql_as postgres -Atqc "
    SELECT (SELECT count(*) FROM pg_catalog.pg_trigger AS t
             WHERE t.tgrelid = 'arena.rank_publication_exclusions'::regclass) || '|' ||
           (SELECT count(*) FROM pg_catalog.pg_constraint AS k
             WHERE k.contype = 'f'
               AND (k.conrelid = 'arena.rank_publication_exclusions'::regclass
                 OR k.confrelid = 'arena.rank_publication_exclusions'::regclass))")"
assert_equal "gate: every other arena relation, trigger and constraint unchanged" \
  "$catalog_before" "$(arena_catalog)"

# rollback -----------------------------------------------------------------
psql_as postgres -q -f "$ROLLBACK"
psql_as postgres -q -f "$ROLLBACK"
assert_equal "rollback: table dropped, second run is a no-op" "t" \
  "$(psql_as postgres -Atqc "SELECT to_regclass('arena.rank_publication_exclusions') IS NULL")"
assert_equal "rollback: arena catalog as before the migration" "$catalog_before" "$(arena_catalog)"
psql_as postgres -q -f "$MIGRATION"
echo "ok: migration applies again after the rollback"

echo "publication-exclusion-details PG17 proof passed"
