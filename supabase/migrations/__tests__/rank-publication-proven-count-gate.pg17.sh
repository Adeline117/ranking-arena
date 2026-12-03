#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261203111529_rank_publication_proven_count_gate_keeps_last_passed
# (#883): in the score-input bundle, a crawl that read the whole board (its
# snapshot carries meta.count_population_proof) and only waits for the count
# gate to adopt the board's new size is not the board's latest attempt, so the
# board stays judged on its last PASSED snapshot.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object and migration runs as a NOSUPERUSER postgres role. The pre-migration
# function is created from the exact 20261130113729 text, so the body-digest
# guard is exercised against the real reviewed body. The score rows function
# it calls is a stand-in that returns no rows (it has no latest-attempt rule:
# it reads the latest PASSED snapshot); every board is read through the
# function the publisher calls.
#
#   - before: a PASSED board followed by a proven count-gated crawl is
#     latest_attempt_failed (the bug)
#   + after: that board is graded on its PASSED snapshot: passed with either
#     proof value, stale past p_max_age_hours, future, entry_count_mismatch
#   = a failed crawl without the proof, with another proof value, with a
#     non-text proof value or a meta that is not an object (array, string,
#     JSON null, SQL NULL): latest_attempt_failed, as before
#   = an unproven failed crawl after a proven one, or before one:
#     latest_attempt_failed, reporting the unproven crawl
#   = a board with no PASSED snapshot never passes: only proven crawls ->
#     missing (was failed); an unproven one among them -> failed
#   = every other board is byte for byte what it was; every board keeps its
#     14 keys; outside the status and the three latest_attempt_* keys nothing
#     changes on any board
#   = the real reader (source-publication-evidence.ts) accepts the bundle and
#     publishes exactly the boards graded passed
#   = owner, ACL and function settings unchanged; replay is a no-op; rollback
#     restores the reviewed body; a drifted body is refused and left in place

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
MIGRATION="$MIGRATIONS/20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261203111529_rank_publication_proven_count_gate_keeps_last_passed.rollback.sql"
PREVIOUS="$MIGRATIONS/20261130113729_score_bundle_platform_segments.sql"
DRIVER="$MIGRATIONS/__tests__/rank-publication-proven-count-gate.driver.mts"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
REVIEWED_SHA=cbd9bf9f3b16e0ab9cc5cd1b53c8902f2708e7c7ce1b6acc7df46badb2892687
NEW_SHA=488bf2f85f9e8c9958f80d677ce4d149f84a935e0cf258d76ea7ae56155013e9
SIGNATURE='public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)'

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/proven-count-gate-pg17.XXXXXX)"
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

BUNDLE="public.arena_score_inputs_publish_bundle_segment_json('90D', 1000, 48, NULL, NULL, NULL, NULL)"
# slug=status, one per board, in slug order.
statuses() {
  psql_cmd -Atqc "
    SELECT string_agg((board->>'registry_slug') || '=' || (board->>'evidence_status'), ' '
                      ORDER BY board->>'registry_slug')
    FROM jsonb_array_elements(($BUNDLE)->'physicalBoards') AS board"
}
# slug=snapshot_id/latest_attempt_id/latest_attempt_passed of the named boards.
diagnostics() {
  psql_cmd -Atqc "
    SELECT string_agg(concat(board->>'registry_slug', '=', coalesce(board->>'snapshot_id', '-'), '/',
                             coalesce(board->>'latest_attempt_id', '-'), '/',
                             coalesce(board->>'latest_attempt_passed', '-')), ' '
                      ORDER BY board->>'registry_slug')
    FROM jsonb_array_elements(($BUNDLE)->'physicalBoards') AS board
    WHERE board->>'registry_slug' = ANY (string_to_array('$1', ','))"
}
# Stores every board of the current function in fixture.boards under a label.
keep_boards() {
  psql_cmd -q -c "
    INSERT INTO fixture.boards (label, slug, board)
    SELECT '$1', board->>'registry_slug', board
    FROM jsonb_array_elements(($BUNDLE)->'physicalBoards') AS board"
}
function_sha() {
  psql_cmd -Atqc "
    SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
    WHERE oid = '$SIGNATURE'::regprocedure"
}
catalog_state() {
  psql_cmd -Atqc "
    SELECT concat_ws('|', pg_get_userbyid(proowner), proconfig, prosecdef, provolatile,
      has_function_privilege('service_role', oid, 'EXECUTE'),
      has_function_privilege('anon', oid, 'EXECUTE'),
      has_function_privilege('authenticated', oid, 'EXECUTE'),
      pg_get_function_arguments(oid), pg_get_function_result(oid))
    FROM pg_proc
    WHERE oid = '$SIGNATURE'::regprocedure"
}
# Prints the statements of a migration from the first line that starts with
# $2 through the next line that equals $3.
statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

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
assert_equal "migrations run as a non-superuser postgres role" "f" \
  "$(psql_cmd -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")"

psql_cmd -q <<'SQL'
CREATE SCHEMA arena;
CREATE SCHEMA fixture;
CREATE TABLE fixture.boards (label text NOT NULL, slug text NOT NULL, board jsonb NOT NULL,
                             PRIMARY KEY (label, slug));
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY, slug text NOT NULL UNIQUE, adapter_slug text NOT NULL DEFAULT 'fixture',
  status text NOT NULL DEFAULT 'active', serving_mode text NOT NULL DEFAULT 'serving',
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native int[] NOT NULL DEFAULT '{30,90}', timeframes_derived int[]
);
-- The columns of 20260610223901 the bundle reads, with their real types and
-- nullability.
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL DEFAULT 90, scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL DEFAULT 3, count_check_passed boolean NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE INDEX idx_arena_lb_entries_snapshot ON arena.leaderboard_entries (snapshot_id, rank);
-- Stand-in for the score rows of 20261130113729 (their own proof:
-- score-bundle-platform-segments.pg17.sh).
CREATE FUNCTION arena.publication_score_rows_segment_json(
  text, integer, integer, text[], text[], integer, integer
) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '[]'::jsonb $$;

-- One 90D board per source. P = PASSED, proof = failed with a population
-- proof, fail = failed without one; times relative to now.
INSERT INTO arena.sources (id, slug) VALUES
  (1,  'a_proof_exhausted'),       -- P -10h, proof(exhausted) -5h and -1h
  (2,  'b_proof_reported'),        -- P -10h, proof(reported_population_verified) -1h
  (3,  'c_no_proof'),              -- P -10h, fail {} -1h
  (4,  'd_other_value'),           -- P -10h, fail proof key = 'partial' -1h
  (5,  'e_meta_array'),            -- P -10h, fail meta is an array -1h
  (6,  'f_meta_json_null'),        -- P -10h, fail meta is JSON null -1h
  (7,  'g_meta_string'),           -- P -10h, fail meta is the string "exhausted" -1h
  (8,  'h_value_not_text'),        -- P -10h, fail proof key = ["exhausted"] -1h
  (9,  'i_stale'),                 -- P -60h, proof -1h
  (10, 'j_proof_then_fail'),       -- P -10h, proof -5h, fail -1h
  (11, 'k_fail_then_proof'),       -- P -10h, fail -5h, proof -1h
  (12, 'l_only_proof'),            -- proof -1h, never PASSED
  (13, 'm_only_fail_and_proof'),   -- fail -5h, proof -1h, never PASSED
  (14, 'n_no_snapshot'),
  (15, 'o_passed_only'),           -- P -10h
  (16, 'p_entry_mismatch'),        -- P -10h (3 counted, 2 entries), proof -1h
  (17, 'q_future'),                -- P +1h, proof +2h
  (18, 'r_passed_after_proof'),    -- proof -5h, P -1h
  (19, 's_same_instant_proof'),    -- P -10h, proof at the same instant, later id
  (20, 't_same_instant_fail'),     -- P -10h, fail at the same instant, later id
  (21, 'u_ambiguous'),             -- two P at -10h, proof -1h
  (22, 'v_other_timeframe'),       -- P -10h; a 30D fail -1h is another board
  (23, 'w_value_other_case');      -- P -10h, fail proof key = 'EXHAUSTED' -1h

INSERT INTO arena.leaderboard_snapshots (id, source_id, scraped_at, count_check_passed, meta)
SELECT fixture_row.id, fixture_row.source_id,
       now() + fixture_row.hours * interval '1 hour',
       fixture_row.passed, fixture_row.meta::jsonb
FROM (VALUES
  (101, 1, -10, true, '{}'),
  (102, 1, -5, false, '{"count_population_proof": "exhausted", "count_shift_pending": {"proposed_baseline": 201}}'),
  (103, 1, -1, false, '{"count_population_proof": "exhausted"}'),
  (201, 2, -10, true, '{"count_population_proof": "reported_population_verified"}'),
  (202, 2, -1, false, '{"count_population_proof": "reported_population_verified"}'),
  (301, 3, -10, true, '{}'),
  (302, 3, -1, false, '{}'),
  (401, 4, -10, true, '{}'),
  (402, 4, -1, false, '{"count_population_proof": "partial"}'),
  (501, 5, -10, true, '{}'),
  (502, 5, -1, false, '["count_population_proof", "exhausted"]'),
  (601, 6, -10, true, '{}'),
  (602, 6, -1, false, 'null'),
  (701, 7, -10, true, '{}'),
  (702, 7, -1, false, '"exhausted"'),
  (801, 8, -10, true, '{}'),
  (802, 8, -1, false, '{"count_population_proof": ["exhausted"]}'),
  (901, 9, -60, true, '{}'),
  (902, 9, -1, false, '{"count_population_proof": "exhausted"}'),
  (1001, 10, -10, true, '{}'),
  (1002, 10, -5, false, '{"count_population_proof": "exhausted"}'),
  (1003, 10, -1, false, '{}'),
  (1101, 11, -10, true, '{}'),
  (1102, 11, -5, false, '{}'),
  (1103, 11, -1, false, '{"count_population_proof": "exhausted"}'),
  (1202, 12, -1, false, '{"count_population_proof": "exhausted"}'),
  (1302, 13, -5, false, '{}'),
  (1303, 13, -1, false, '{"count_population_proof": "reported_population_verified"}'),
  (1501, 15, -10, true, '{}'),
  (1601, 16, -10, true, '{}'),
  (1602, 16, -1, false, '{"count_population_proof": "exhausted"}'),
  (1701, 17, 1, true, '{}'),
  (1702, 17, 2, false, '{"count_population_proof": "exhausted"}'),
  (1801, 18, -5, false, '{"count_population_proof": "exhausted"}'),
  (1802, 18, -1, true, '{"count_population_proof": "exhausted"}'),
  (1901, 19, -10, true, '{}'),
  (1902, 19, -10, false, '{"count_population_proof": "exhausted"}'),
  (2001, 20, -10, true, '{}'),
  (2002, 20, -10, false, '{}'),
  (2101, 21, -10, true, '{}'),
  (2102, 21, -10, true, '{}'),
  (2103, 21, -1, false, '{"count_population_proof": "exhausted"}'),
  (2201, 22, -10, true, '{}'),
  (2301, 23, -10, true, '{}'),
  (2302, 23, -1, false, '{"count_population_proof": "EXHAUSTED"}')
) AS fixture_row(id, source_id, hours, passed, meta);
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, count_check_passed)
VALUES (2202, 22, 30, now() - interval '1 hour', false);

-- Every PASSED snapshot has its 3 counted entries; board 16 lacks one.
INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, rank)
SELECT snapshot.scraped_at, snapshot.id, trader.id, trader.id
FROM arena.leaderboard_snapshots AS snapshot
CROSS JOIN generate_series(1, 3) AS trader(id)
WHERE snapshot.count_check_passed
  AND NOT (snapshot.id = 1601 AND trader.id = 3);
SQL

# The function exactly as 20261130113729 created it.
{
  statement_of "$PREVIOUS" \
    'CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(' '$function$;'
  statement_of "$PREVIOUS" \
    'ALTER FUNCTION public.arena_score_inputs_publish_bundle_segment_json(' '  TO service_role;'
} | psql_cmd -q
assert_equal "the fixture runs the reviewed 20261130113729 body" "$REVIEWED_SHA" "$(function_sha)"
CATALOG_BEFORE="$(catalog_state)"

BEFORE="a_proof_exhausted=latest_attempt_failed b_proof_reported=latest_attempt_failed c_no_proof=latest_attempt_failed d_other_value=latest_attempt_failed e_meta_array=latest_attempt_failed f_meta_json_null=latest_attempt_failed g_meta_string=latest_attempt_failed h_value_not_text=latest_attempt_failed i_stale=latest_attempt_failed j_proof_then_fail=latest_attempt_failed k_fail_then_proof=latest_attempt_failed l_only_proof=failed m_only_fail_and_proof=failed n_no_snapshot=missing o_passed_only=passed p_entry_mismatch=latest_attempt_failed q_future=latest_attempt_failed r_passed_after_proof=passed s_same_instant_proof=latest_attempt_failed t_same_instant_fail=latest_attempt_failed u_ambiguous=ambiguous_latest v_other_timeframe=passed w_value_other_case=latest_attempt_failed"
AFTER="a_proof_exhausted=passed b_proof_reported=passed c_no_proof=latest_attempt_failed d_other_value=latest_attempt_failed e_meta_array=latest_attempt_failed f_meta_json_null=latest_attempt_failed g_meta_string=latest_attempt_failed h_value_not_text=latest_attempt_failed i_stale=stale j_proof_then_fail=latest_attempt_failed k_fail_then_proof=latest_attempt_failed l_only_proof=missing m_only_fail_and_proof=failed n_no_snapshot=missing o_passed_only=passed p_entry_mismatch=entry_count_mismatch q_future=future r_passed_after_proof=passed s_same_instant_proof=passed t_same_instant_fail=latest_attempt_failed u_ambiguous=ambiguous_latest v_other_timeframe=passed w_value_other_case=latest_attempt_failed"

assert_equal "before: a proven count-gated crawl isolates its PASSED board (the bug)" "$BEFORE" "$(statuses)"
keep_boards before

psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "the migration installs the reviewed new body" "$NEW_SHA" "$(function_sha)"
assert_equal "after: every board has the proven grade" "$AFTER" "$(statuses)"
keep_boards after

# 1, 2: either proof value keeps the board on its last PASSED snapshot.
assert_equal "exhausted / reported_population_verified: passed on the PASSED snapshot, which is the latest attempt" \
  "a_proof_exhausted=101/101/true b_proof_reported=201/201/true" \
  "$(diagnostics a_proof_exhausted,b_proof_reported)"
# 3: every failed crawl that does not carry one of the two proof values.
assert_equal "no proof, another value, another case, a non-text value, a non-object meta: the failed crawl is the latest attempt" \
  "c_no_proof=301/302/false d_other_value=401/402/false e_meta_array=501/502/false f_meta_json_null=601/602/false g_meta_string=701/702/false h_value_not_text=801/802/false w_value_other_case=2301/2302/false" \
  "$(diagnostics c_no_proof,d_other_value,e_meta_array,f_meta_json_null,g_meta_string,h_value_not_text,w_value_other_case)"
# 4: the PASSED snapshot still ages out.
assert_equal "a proven crawl does not refresh a PASSED snapshot older than p_max_age_hours: stale" \
  "i_stale=901/901/true" "$(diagnostics i_stale)"
assert_equal "the same board is passed within a longer max age, as the rule counts from the PASSED snapshot" "passed" \
  "$(psql_cmd -Atqc "
    SELECT board->>'evidence_status'
    FROM jsonb_array_elements(public.arena_score_inputs_publish_bundle_segment_json(
           '90D', 1000, 72, NULL, NULL, NULL, NULL)->'physicalBoards') AS board
    WHERE board->>'registry_slug' = 'i_stale'")"
# 5: an unproven failure is reported whether it follows or precedes a proven crawl.
assert_equal "an unproven failed crawl after or before a proven one is the latest attempt" \
  "j_proof_then_fail=1001/1003/false k_fail_then_proof=1101/1102/false" \
  "$(diagnostics j_proof_then_fail,k_fail_then_proof)"
# 6: no PASSED snapshot.
assert_equal "never PASSED: only proven crawls -> missing with no attempt; with an unproven one -> failed, reporting it" \
  "l_only_proof=-/-/- m_only_fail_and_proof=-/1302/false n_no_snapshot=-/-/-" \
  "$(diagnostics l_only_proof,m_only_fail_and_proof,n_no_snapshot)"
assert_equal "no board without a PASSED snapshot is graded passed" "0" "$(psql_cmd -Atqc "
  SELECT count(*) FROM fixture.boards
  WHERE label = 'after' AND board->>'snapshot_id' IS NULL
    AND board->>'evidence_status' NOT IN ('missing', 'failed')")"
# The rules after the latest-attempt rule apply to the PASSED snapshot.
assert_equal "entry mismatch, future, a later PASSED crawl, same-instant crawls and ties keep their own rules" \
  "p_entry_mismatch=1601/1601/true q_future=1701/1701/true r_passed_after_proof=1802/1802/true s_same_instant_proof=1901/1901/true t_same_instant_fail=2001/2002/false u_ambiguous=2102/2102/true v_other_timeframe=2201/2201/true" \
  "$(diagnostics p_entry_mismatch,q_future,r_passed_after_proof,s_same_instant_proof,t_same_instant_fail,u_ambiguous,v_other_timeframe)"

# 7: the shape. Top-level keys, the 14 keys of every board, and everything
# outside the status and the latest-attempt diagnostic.
assert_equal "the bundle keeps its two top-level keys" "physicalBoards,scoreRows" "$(psql_cmd -Atqc "
  SELECT string_agg(key, ',' ORDER BY key) FROM jsonb_object_keys($BUNDLE) AS key")"
assert_equal "every board has the same 14 keys before and after (23 boards each)" \
  "before|23|actual_count,entry_count,evidence_status,filter_source,latest_attempt_id,latest_attempt_passed,latest_attempt_scraped_at,latest_passed_tie_count,rank_limit,rank_limited_entry_count,registry_slug,scraped_at,snapshot_id,window after|23|actual_count,entry_count,evidence_status,filter_source,latest_attempt_id,latest_attempt_passed,latest_attempt_scraped_at,latest_passed_tie_count,rank_limit,rank_limited_entry_count,registry_slug,scraped_at,snapshot_id,window" \
  "$(psql_cmd -Atqc "
    SELECT string_agg(label || '|' || boards || '|' || keys, ' ' ORDER BY label DESC)
    FROM (
      SELECT label, count(*) AS boards, min(keys) AS keys, count(DISTINCT keys) AS shapes
      FROM (
        SELECT stored.label, stored.slug,
               (SELECT string_agg(key, ',' ORDER BY key) FROM jsonb_object_keys(stored.board) AS key) AS keys
        FROM fixture.boards AS stored
      ) AS per_board
      GROUP BY label
      HAVING count(DISTINCT keys) = 1
    ) AS per_label")"
assert_equal "the JSON type of every key of every board is unchanged, except null <-> value of the latest-attempt keys" "0" \
  "$(psql_cmd -Atqc "
    SELECT count(*)
    FROM fixture.boards AS old_board
    JOIN fixture.boards AS new_board ON new_board.slug = old_board.slug AND new_board.label = 'after'
    CROSS JOIN LATERAL jsonb_each(old_board.board) AS old_value(key, value)
    WHERE old_board.label = 'before'
      AND jsonb_typeof(old_value.value) <> jsonb_typeof(new_board.board->old_value.key)
      AND NOT (old_value.key LIKE 'latest_attempt_%'
               AND 'null' IN (jsonb_typeof(old_value.value), jsonb_typeof(new_board.board->old_value.key)))")"
assert_equal "outside evidence_status and latest_attempt_* no board changed" "0" "$(psql_cmd -Atqc "
  SELECT count(*)
  FROM fixture.boards AS old_board
  JOIN fixture.boards AS new_board ON new_board.slug = old_board.slug AND new_board.label = 'after'
  WHERE old_board.label = 'before'
    AND old_board.board - ARRAY['evidence_status', 'latest_attempt_id', 'latest_attempt_scraped_at', 'latest_attempt_passed']
        IS DISTINCT FROM
        new_board.board - ARRAY['evidence_status', 'latest_attempt_id', 'latest_attempt_scraped_at', 'latest_attempt_passed']")"
assert_equal "the boards that changed at all are exactly the ten whose newest crawl is a proven count-gated one" \
  "a_proof_exhausted b_proof_reported i_stale k_fail_then_proof l_only_proof m_only_fail_and_proof p_entry_mismatch q_future s_same_instant_proof u_ambiguous" \
  "$(psql_cmd -Atqc "
    SELECT string_agg(old_board.slug, ' ' ORDER BY old_board.slug)
    FROM fixture.boards AS old_board
    JOIN fixture.boards AS new_board ON new_board.slug = old_board.slug AND new_board.label = 'after'
    WHERE old_board.label = 'before' AND old_board.board IS DISTINCT FROM new_board.board")"
assert_equal "k_fail_then_proof: the diagnostic moves from the proven crawl to the unproven one, the grade does not move" \
  "1103|1102|latest_attempt_failed|latest_attempt_failed" "$(psql_cmd -Atqc "
    SELECT concat_ws('|', old_board.board->>'latest_attempt_id', new_board.board->>'latest_attempt_id',
                     old_board.board->>'evidence_status', new_board.board->>'evidence_status')
    FROM fixture.boards AS old_board
    JOIN fixture.boards AS new_board ON new_board.slug = old_board.slug AND new_board.label = 'after'
    WHERE old_board.label = 'before' AND old_board.slug = 'k_fail_then_proof'")"

# A platform segment (REPEATABLE READ) grades the board the same way.
assert_equal "a platform segment returns the same grade" "a_proof_exhausted=passed c_no_proof=latest_attempt_failed" \
  "$(psql_cmd -Atq <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT string_agg((board->>'registry_slug') || '=' || (board->>'evidence_status'), ' '
                  ORDER BY board->>'registry_slug')
FROM jsonb_array_elements(public.arena_score_inputs_publish_bundle_segment_json(
       '90D', 1000, 48, ARRAY['a_proof_exhausted', 'c_no_proof'], NULL, NULL, NULL)->'physicalBoards') AS board;
COMMIT;
SQL
)"

assert_equal "owner, settings, SECURITY DEFINER, volatility, ACL, arguments and result are unchanged" \
  "$CATALOG_BEFORE" "$(catalog_state)"
assert_equal "service_role executes it; anon and authenticated do not" \
  "postgres|{\"search_path=pg_catalog, pg_temp\"}|t|s|t|f|f|p_window text, p_per_platform_limit integer, p_max_age_hours integer, p_platforms text[], p_excluded_platforms text[], p_rank_after integer, p_rank_upto integer|jsonb" \
  "$(catalog_state)"

# Replay is a no-op.
psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "replay keeps the new body" "$NEW_SHA" "$(function_sha)"
assert_equal "replay keeps every grade" "$AFTER" "$(statuses)"

# A meta that is SQL NULL cannot exist (meta is NOT NULL, and the preflight
# requires it); the rule is NULL-safe all the same.
psql_cmd -q -c "ALTER TABLE arena.leaderboard_snapshots ALTER COLUMN meta DROP NOT NULL" \
  -c "UPDATE arena.leaderboard_snapshots SET meta = NULL WHERE id = 602"
assert_equal "a failed crawl whose meta is SQL NULL is the latest attempt" "f_meta_json_null=601/602/false" \
  "$(diagnostics f_meta_json_null)"
if psql_cmd -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "the migration accepted a nullable snapshot meta" >&2
  exit 1
fi
echo "ok - the preflight refuses a nullable snapshot meta"
psql_cmd -q -c "UPDATE arena.leaderboard_snapshots SET meta = 'null' WHERE id = 602" \
  -c "ALTER TABLE arena.leaderboard_snapshots ALTER COLUMN meta SET NOT NULL"
assert_equal "the fixture is back to the proven state" "$AFTER" "$(statuses)"

# The proof is read at publication time: it is not sticky.
psql_cmd -q -c "UPDATE arena.leaderboard_snapshots SET meta = meta - 'count_population_proof' WHERE id = 103"
assert_equal "without its proof the newest crawl is a failed latest attempt again" \
  "a_proof_exhausted=101/103/false" "$(diagnostics a_proof_exhausted)"
psql_cmd -q -c "UPDATE arena.leaderboard_snapshots SET meta = '{\"count_population_proof\": \"exhausted\"}' WHERE id = 103"
assert_equal "the fixture is back to the proven state again" "$AFTER" "$(statuses)"

# The real reader of the score worker accepts the bundle. The stand-in returns
# no score rows, and the reader requires a fresh board's score rows to equal
# its entries, so the boards are emptied first (board 16 keeps its mismatch).
psql_cmd -q -c "DELETE FROM arena.leaderboard_entries" \
  -c "UPDATE arena.leaderboard_snapshots SET actual_count = 0 WHERE count_check_passed AND id <> 1601"
assert_equal "emptying the boards changes no grade" "$AFTER" "$(statuses)"
(cd "$ROOT_DIR" && PGHOST="$SOCKET_DIR" PGPORT="$PORT" npx --no-install tsx "$DRIVER") >"$TMP_ROOT/driver.out"
if grep -q '^FAIL' "$TMP_ROOT/driver.out" || ! grep -q '^DRIVER DONE$' "$TMP_ROOT/driver.out"; then
  cat "$TMP_ROOT/driver.out" >&2
  exit 1
fi
assert_equal "the real reader accepts every board and publishes exactly the passed ones" \
  "a_proof_exhausted:fresh:- b_proof_reported:fresh:- c_no_proof:retain:latest_attempt_failed d_other_value:retain:latest_attempt_failed e_meta_array:retain:latest_attempt_failed f_meta_json_null:retain:latest_attempt_failed g_meta_string:retain:latest_attempt_failed h_value_not_text:retain:latest_attempt_failed i_stale:retain:stale j_proof_then_fail:retain:latest_attempt_failed k_fail_then_proof:retain:latest_attempt_failed l_only_proof:retain:missing m_only_fail_and_proof:retain:failed n_no_snapshot:retain:missing o_passed_only:fresh:- p_entry_mismatch:retain:count_mismatch q_future:retain:future r_passed_after_proof:fresh:- s_same_instant_proof:fresh:- t_same_instant_fail:retain:latest_attempt_failed u_ambiguous:retain:ambiguous_latest v_other_timeframe:fresh:- w_value_other_case:retain:latest_attempt_failed" \
  "$(awk '$1 == "alias" { printf "%s%s:%s:%s", separator, $2, $3, $4; separator = " " }' "$TMP_ROOT/driver.out")"

# Rollback restores the reviewed body and the old grades; a second run is a no-op.
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the reviewed 20261130113729 body" "$REVIEWED_SHA" "$(function_sha)"
assert_equal "rollback restores the old grades" "$BEFORE" "$(statuses)"
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "a second rollback is a no-op" "$REVIEWED_SHA" "$(function_sha)"
assert_equal "rollback keeps owner, settings and ACL" "$CATALOG_BEFORE" "$(catalog_state)"
psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "the migration applies again after a rollback" "$AFTER" "$(statuses)"

# Digest guard: a drifted body is refused and left untouched, by both files.
psql_cmd -q <<'SQL'
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(
  p_window text, p_per_platform_limit integer, p_max_age_hours integer, p_platforms text[],
  p_excluded_platforms text[], p_rank_after integer, p_rank_upto integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$ BEGIN RETURN '{}'::jsonb; END; $function$;
SQL
DRIFTED_SHA="$(function_sha)"
if psql_cmd -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "the migration accepted a drifted function body" >&2
  exit 1
fi
if psql_cmd -q -f "$ROLLBACK" >/dev/null 2>&1; then
  echo "the rollback accepted a drifted function body" >&2
  exit 1
fi
assert_equal "a drifted body is refused by the migration and the rollback, and not replaced" \
  "$DRIFTED_SHA" "$(function_sha)"

echo "rank publication proven count gate PostgreSQL 17 proof passed"
