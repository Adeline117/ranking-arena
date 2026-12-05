#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204135757_count_gate_pending_windows_for_freshness
# (#925): public.arena_count_gate_pending_windows() lists exactly the registry
# boards whose newest failed crawl (last 3 days) failed only the count gate
# while carrying a population proof, with the newest PASSED crawl's time.
#
# Like Supabase, the cluster superuser is supabase_admin and the fixture and
# the migration run as a NOSUPERUSER postgres role.
#
#   + listed: proof (either value) after PASSED; proof with no PASSED in range;
#     PASSED after the proof (the gate adopted; last_passed is the later time)
#   = not listed: failed crawl without proof / other proof value / meta not an
#     object; unproven failure after a proven one; only PASSED; no snapshot; a hold older than 3 days; inactive or
#     non-serving source; bitget bot boards; legacy_platform 'null'
#   = one row per (season, board); the public name is legacy_platform when set
#   = service_role may execute; anon and authenticated may not; replay is a no-op

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261204135757_count_gate_pending_windows_for_freshness.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/count-gate-pending-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  if ((code != 0)) && [[ -f "$LOG_FILE" ]]; then tail -40 "$LOG_FILE" >&2 || true; fi
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

export PGOPTIONS='-c client_min_messages=warning'
psql_cmd() { "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"; }
psql_admin() { "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d postgres "$@"; }
assert_equal() { [[ "$2" == "$3" ]] || { echo "$1: expected '$2', got '$3'" >&2; exit 1; }; echo "ok - $1"; }

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

psql_cmd -q <<'SQL'
CREATE SCHEMA arena;
-- The columns of 20260610223901 the function reads, with their real types,
-- nullability and the index it relies on.
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY, slug text NOT NULL UNIQUE, adapter_slug text NOT NULL DEFAULT 'fixture',
  status text NOT NULL DEFAULT 'active', serving_mode text NOT NULL DEFAULT 'serving',
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native int[] NOT NULL DEFAULT '{7,30,90}', timeframes_derived int[]
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL DEFAULT 7, scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL DEFAULT 173, baseline_used int DEFAULT 157,
  count_check_passed boolean NOT NULL, meta jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_arena_lb_snapshots_baseline
  ON arena.leaderboard_snapshots (source_id, timeframe, count_check_passed, scraped_at DESC);

-- P = PASSED, proof = failed with a population proof, fail = failed without.
INSERT INTO arena.sources (id, slug, meta) VALUES
  (1,  'a_proof_bsc', '{"legacy_platform": "a_public"}'),  -- 7D: P -15h, proof -10h, -5h, -1h; 30D: P -1h
  (2,  'b_reported', '{}'),            -- P -10h, proof(reported_population_verified) -1h
  (3,  'c_no_proof', '{}'),            -- P -10h, fail {} -1h
  (4,  'd_other_value', '{}'),         -- P -10h, fail proof 'partial' -1h
  (5,  'e_meta_array', '{}'),          -- P -10h, fail meta is an array -1h
  (6,  'f_proof_then_fail', '{}'),     -- P -10h, proof -5h, fail -1h
  (7,  'g_fail_then_proof', '{}'),     -- P -10h, fail -5h, proof -1h
  (8,  'h_passed_after_proof', '{}'),  -- proof -5h, P -1h
  (9,  'i_only_proof', '{}'),          -- proof -1h, never PASSED
  (10, 'j_passed_only', '{}'),         -- P -1h
  (11, 'k_no_snapshot', '{}'),
  (12, 'l_old_hold', '{}'),            -- P -100h, proof -80h
  (13, 'm_inactive', '{}'),            -- P -10h, proof -1h, status paused
  (14, 'n_shadow', '{}'),              -- P -10h, proof -1h, serving_mode shadow
  (15, 'bitget_bots_futures', '{}'),   -- P -10h, proof -1h
  (16, 'p_null_platform', '{"legacy_platform": "null"}'),  -- P -10h, proof -1h
  (17, 'q_not_declared', '{}'),        -- 7D not in its timeframes; 7D P -10h, proof -1h
  (18, 'r_old_passed', '{}');          -- P -100h, proof -1h (PASSED out of range)
UPDATE arena.sources SET status = 'paused' WHERE id = 13;
UPDATE arena.sources SET serving_mode = 'shadow' WHERE id = 14;
UPDATE arena.sources SET timeframes_native = '{30,90}' WHERE id = 17;

INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, count_check_passed, meta)
SELECT fixture_row.id, fixture_row.source_id, fixture_row.timeframe,
       now() + fixture_row.hours * interval '1 hour',
       fixture_row.passed, fixture_row.meta::jsonb
FROM (VALUES
  (101, 1, 7, -15, true, '{}'),
  (102, 1, 7, -10, false, '{"count_population_proof": "exhausted"}'),
  (103, 1, 7, -5, false, '{"count_population_proof": "exhausted"}'),
  (104, 1, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (105, 1, 30, -1, true, '{}'),
  (201, 2, 7, -10, true, '{}'),
  (202, 2, 7, -1, false, '{"count_population_proof": "reported_population_verified"}'),
  (301, 3, 7, -10, true, '{}'),
  (302, 3, 7, -1, false, '{}'),
  (401, 4, 7, -10, true, '{}'),
  (402, 4, 7, -1, false, '{"count_population_proof": "partial"}'),
  (501, 5, 7, -10, true, '{}'),
  (502, 5, 7, -1, false, '["count_population_proof", "exhausted"]'),
  (601, 6, 7, -10, true, '{}'),
  (602, 6, 7, -5, false, '{"count_population_proof": "exhausted"}'),
  (603, 6, 7, -1, false, '{}'),
  (701, 7, 7, -10, true, '{}'),
  (702, 7, 7, -5, false, '{}'),
  (703, 7, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (801, 8, 7, -5, false, '{"count_population_proof": "exhausted"}'),
  (802, 8, 7, -1, true, '{}'),
  (901, 9, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1001, 10, 7, -1, true, '{}'),
  (1201, 12, 7, -100, true, '{}'),
  (1202, 12, 7, -80, false, '{"count_population_proof": "exhausted"}'),
  (1301, 13, 7, -10, true, '{}'),
  (1302, 13, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1401, 14, 7, -10, true, '{}'),
  (1402, 14, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1501, 15, 7, -10, true, '{}'),
  (1502, 15, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1601, 16, 7, -10, true, '{}'),
  (1602, 16, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1701, 17, 7, -10, true, '{}'),
  (1702, 17, 7, -1, false, '{"count_population_proof": "exhausted"}'),
  (1801, 18, 7, -100, true, '{}'),
  (1802, 18, 7, -1, false, '{"count_population_proof": "exhausted"}')
) AS fixture_row(id, source_id, timeframe, hours, passed, meta);
SQL

psql_cmd -q -f "$MIGRATION"
echo "ok - migration applies as a non-superuser postgres role"

LISTED="$(psql_cmd -Atqc "
  SELECT string_agg(concat_ws('/', season_id, filter_source, registry_slug, held_snapshot_id,
                              held_actual_count, held_baseline_used, population_proof,
                              (last_passed_scraped_at IS NOT NULL)), ' '
                    ORDER BY registry_slug, season_id)
  FROM public.arena_count_gate_pending_windows()")"
assert_equal "exactly the proven count-gated boards are listed, newest hold each" \
  "7D/a_public/a_proof_bsc/104/173/157/exhausted/t 7D/b_reported/b_reported/202/173/157/reported_population_verified/t 7D/g_fail_then_proof/g_fail_then_proof/703/173/157/exhausted/t 7D/h_passed_after_proof/h_passed_after_proof/801/173/157/exhausted/t 7D/i_only_proof/i_only_proof/901/173/157/exhausted/f 7D/r_old_passed/r_old_passed/1802/173/157/exhausted/f" \
  "$LISTED"

assert_equal "the hold time is the newest proven crawl" "t" \
  "$(psql_cmd -Atqc "
    SELECT held_scraped_at = (SELECT scraped_at FROM arena.leaderboard_snapshots WHERE id = 104)
    FROM public.arena_count_gate_pending_windows() WHERE registry_slug = 'a_proof_bsc'")"

# A later crawl of the adopted board: the adoption time must not move.
psql_cmd -q -c "INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, count_check_passed)
                VALUES (803, 8, 7, now() - interval '10 minutes', true)"
assert_equal "adoption is the first PASSED crawl after the hold; later crawls do not move it" \
  "a_proof_bsc=waiting/101 h_passed_after_proof=802/803" \
  "$(psql_cmd -Atqc "
    SELECT string_agg(registry_slug || '=' ||
             coalesce((SELECT id::text FROM arena.leaderboard_snapshots
                       WHERE source_id = s.id AND scraped_at = w.adopted_scraped_at), 'waiting')
             || '/' ||
             (SELECT id::text FROM arena.leaderboard_snapshots
              WHERE source_id = s.id AND timeframe = 7 AND scraped_at = w.last_passed_scraped_at),
             ' ' ORDER BY registry_slug)
    FROM public.arena_count_gate_pending_windows() AS w
    JOIN arena.sources AS s ON s.slug = w.registry_slug
    WHERE registry_slug IN ('a_proof_bsc', 'h_passed_after_proof')")"
psql_cmd -q -c "DELETE FROM arena.leaderboard_snapshots WHERE id = 803"

assert_equal "both lookups use the baseline index" "0" \
  "$(psql_cmd -Atqc "SET enable_seqscan = off; EXPLAIN (FORMAT TEXT)
     SELECT 1 FROM arena.leaderboard_snapshots AS snapshot
     WHERE snapshot.source_id = 1 AND snapshot.timeframe = 7
       AND snapshot.count_check_passed = false
       AND snapshot.scraped_at >= statement_timestamp() - interval '3 days'
     ORDER BY snapshot.scraped_at DESC LIMIT 1" | grep -c 'Seq Scan' || true)"

assert_equal "owner, security definer, stable, pinned search_path" \
  "postgres|t|s|{\"search_path=pg_catalog, pg_temp\"}" \
  "$(psql_cmd -Atqc "
    SELECT concat_ws('|', pg_get_userbyid(proowner), prosecdef, provolatile, proconfig)
    FROM pg_proc WHERE oid = 'public.arena_count_gate_pending_windows()'::regprocedure")"
assert_equal "service_role may execute; anon and authenticated may not" "t|f|f" \
  "$(psql_cmd -Atqc "
    SELECT concat_ws('|',
      has_function_privilege('service_role', 'public.arena_count_gate_pending_windows()', 'EXECUTE'),
      has_function_privilege('anon', 'public.arena_count_gate_pending_windows()', 'EXECUTE'),
      has_function_privilege('authenticated', 'public.arena_count_gate_pending_windows()', 'EXECUTE'))")"

psql_cmd -q -f "$MIGRATION"
assert_equal "replay is a no-op" "$LISTED" "$(psql_cmd -Atqc "
  SELECT string_agg(concat_ws('/', season_id, filter_source, registry_slug, held_snapshot_id,
                              held_actual_count, held_baseline_used, population_proof,
                              (last_passed_scraped_at IS NOT NULL)), ' '
                    ORDER BY registry_slug, season_id)
  FROM public.arena_count_gate_pending_windows()")"

psql_cmd -q -c "DROP FUNCTION public.arena_count_gate_pending_windows()"
assert_equal "rollback drops the function" "" \
  "$(psql_cmd -Atqc "SELECT to_regprocedure('public.arena_count_gate_pending_windows()')")"

echo "count-gate-pending-windows.pg17: all assertions passed"
