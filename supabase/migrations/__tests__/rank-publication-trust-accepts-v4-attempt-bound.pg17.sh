#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261202182549_rank_publication_trust_accepts_v4_attempt_bound
# (#856): the native rank-publication trust rule grades a V4 (manifest@4)
# board trust_bound on the attempt evidence its publication bound into the
# snapshot, because a V4 publication never writes a metric-trust run.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object and migration runs as a NOSUPERUSER postgres role. Both pre-migration
# functions (the native rule and its public caller) are created from the exact
# 20261128214042 text, so the body-digest guard is exercised against the real
# reviewed body and every grade is read through the function the publisher
# calls (public.rank_publication_trust_evidence).
#
#   - before: a PASSED V4 board bound to its complete / exhausted attempt is
#     graded untrusted (the bug); a V3 board with its run is trusted
#   + after: that V4 board is trusted, with its run id, RAW and manifest
#   - V4 without the snapshot binding, bound to another run, another
#     manifest or another contract, with its manifest RAW gone, inside trust
#     evidence retention, with an outcome that neither completed nor holds
#     its exhaustion proof, or not PASSED: untrusted
#   - V4 with a quarantined manifest or another run's manifest, with a second
#     PASSED board bound to the same attempt, or with a non-object meta:
#     untrusted
#   - a V4 board with a metric-trust run but no snapshot binding: untrusted
#   - a V3 board carrying the binding keys but no run: untrusted
#   = every V3 grade is what it was before
#   = owner, ACL and function settings unchanged; replay is a no-op; a
#     drifted body is refused and left in place

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
MIGRATION="$MIGRATIONS/20261202182549_rank_publication_trust_accepts_v4_attempt_bound.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261202182549_rank_publication_trust_accepts_v4_attempt_bound.rollback.sql"
PREVIOUS="$MIGRATIONS/20261128214042_derived_board_publication_read_side.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/trust-accepts-v4-pg17.XXXXXX)"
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
graded() {
  psql_cmd -Atqc "
    SELECT string_agg(snapshot_id || ':' || CASE WHEN trust_bound THEN 't' ELSE 'f' END, ' '
                      ORDER BY snapshot_id)
    FROM public.rank_publication_trust_evidence(
           (SELECT array_agg(id) FROM generate_series(1, 19) AS id)::bigint[])"
}
native_sha() {
  psql_cmd -Atqc "
    SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
    WHERE oid = 'arena.rank_publication_native_trust_evidence(bigint[])'::regprocedure"
}
catalog_state() {
  psql_cmd -Atqc "
    SELECT concat_ws('|', pg_get_userbyid(proowner), proconfig, prosecdef, provolatile,
      has_function_privilege('service_role', oid, 'EXECUTE'),
      has_function_privilege('anon', oid, 'EXECUTE'),
      has_function_privilege('authenticated', oid, 'EXECUTE'))
    FROM pg_proc
    WHERE oid = 'arena.rank_publication_native_trust_evidence(bigint[])'::regprocedure"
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
CREATE TABLE arena.raw_objects (
  id bigint PRIMARY KEY, content_hash text, source_run_id text, trust_artifact_role text,
  quarantined boolean NOT NULL DEFAULT false, meta jsonb
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL DEFAULT '2026-12-02T00:00:00Z',
  count_check_passed boolean NOT NULL, raw_object_id bigint,
  is_derived boolean NOT NULL DEFAULT false, meta jsonb
);
CREATE TABLE arena.leaderboard_entries (
  snapshot_id bigint NOT NULL, scraped_at timestamptz NOT NULL, trader_id bigint NOT NULL,
  headline_roi numeric, headline_pnl numeric, headline_win_rate numeric
);
CREATE TABLE arena.leaderboard_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id smallint NOT NULL, timeframe smallint NOT NULL,
  capture_contract text NOT NULL
);
CREATE TABLE arena.leaderboard_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY REFERENCES arena.leaderboard_acquisition_attempts(attempt_seq),
  terminal_state text NOT NULL, source_run_id text, manifest_raw_object_id bigint,
  source_payload_raw_object_id bigint
);
-- Stands in for the recorded exhaustion proof (its own PG17 proofs:
-- leaderboard-outcome-exhaustion-v4.pg17.sh).
CREATE TABLE arena.exhaustion_proof_holds (attempt_seq bigint PRIMARY KEY);
CREATE FUNCTION arena.leaderboard_outcome_exhaustion_bound(p_attempt_seq bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM arena.exhaustion_proof_holds AS held
                  WHERE held.attempt_seq = p_attempt_seq)
$$;
CREATE TABLE arena.metric_trust_runs (
  source_run_id text PRIMARY KEY, snapshot_id bigint NOT NULL UNIQUE
);
CREATE TABLE arena.trust_evidence_retention_purges (
  snapshot_id bigint NOT NULL, disposition text NOT NULL, state text NOT NULL,
  PRIMARY KEY (snapshot_id, disposition)
);
-- Read only for derived boards by the public caller; none exist here.
CREATE TABLE arena.derived_leaderboard_evidence (
  snapshot_id bigint PRIMARY KEY, contract text NOT NULL, cohort_snapshot_ids bigint[] NOT NULL
);
CREATE TABLE arena.derived_leaderboard_entry_evidence (
  snapshot_id bigint NOT NULL, trader_id bigint NOT NULL, profile_attempt_seq bigint,
  metrics text[] NOT NULL
);
CREATE TABLE arena.profile_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id smallint, trader_id bigint, timeframe smallint
);
CREATE TABLE arena.profile_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, terminal_state text, attested_metrics text[], manifest jsonb
);

-- One source, 90D. Board N: RAW 100+N, manifest RAW 200+N, attempt N, run-N.
--    1 V3 complete, its run                          -> trusted (unchanged)
--    2 V3 complete, no run                           -> untrusted (unchanged)
--    3 V4 exhausted with a holding proof, bound      -> trusted (the fix)
--    4 V4, snapshot carries no binding               -> untrusted
--    5 V4, bound to another run                      -> untrusted
--    6 V4, bound, manifest RAW gone                  -> untrusted
--    7 V4, bound, purge in progress                  -> untrusted
--    8 V4, bound, outcome neither complete nor held  -> untrusted
--    9 V4, a metric-trust run but no binding         -> untrusted
--   10 V4 complete, bound                            -> trusted (the fix)
--   11 V3, binding keys but no run                   -> untrusted
--   12 V4, bound but names the V3 contract           -> untrusted
--   13 V4, bound, snapshot did not pass              -> untrusted
--   14 V4, bound to another manifest                 -> untrusted
--   15 V4, bound, manifest RAW quarantined           -> untrusted
--   16 V4, bound, manifest RAW is another run's      -> untrusted
--   17 V4, bound, and board 18 (same RAW) is bound
--   18   to the same attempt 17                      -> both untrusted
--   19 V4, meta is not an object                     -> untrusted
INSERT INTO arena.raw_objects (id) SELECT 100 + id FROM generate_series(1, 19) AS id;
INSERT INTO arena.raw_objects (id, content_hash, source_run_id, trust_artifact_role,
                               quarantined, meta)
SELECT 200 + id,
       CASE WHEN id = 16 THEN 'run-other' ELSE 'run-' || id END,
       'run-' || id, 'population_manifest', id = 15,
       jsonb_build_object('data_contract',
         'arena.ingest.leaderboard-acquisition-manifest@'
           || CASE WHEN id IN (1, 2, 11) THEN '3' ELSE '4' END)
FROM generate_series(1, 19) AS id WHERE id NOT IN (6, 18);

INSERT INTO arena.leaderboard_acquisition_attempts
SELECT id, 1, 90,
       'arena.ingest.leaderboard-acquisition-manifest@'
         || CASE WHEN id IN (1, 2, 11) THEN '3' ELSE '4' END
FROM generate_series(1, 19) AS id WHERE id <> 18;
-- An exhausted outcome's terminal_state is 'unknown' (20261130140429).
INSERT INTO arena.leaderboard_acquisition_outcomes
SELECT id, CASE WHEN id IN (1, 2, 10, 11) THEN 'complete' ELSE 'unknown' END,
       'run-' || id, 200 + id, 100 + id
FROM generate_series(1, 19) AS id WHERE id <> 18;
INSERT INTO arena.exhaustion_proof_holds
SELECT id FROM generate_series(1, 19) AS id WHERE id NOT IN (1, 2, 8, 10, 11, 18);

INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, count_check_passed,
                                         raw_object_id, meta)
SELECT id, 1, 90, id <> 13, CASE WHEN id = 18 THEN 117 ELSE 100 + id END,
       CASE
         WHEN id IN (1, 2) THEN '{"observation_cycle_id":"cycle"}'::jsonb
         WHEN id IN (4, 9) THEN NULL
         WHEN id = 19 THEN '["run-19"]'::jsonb
         ELSE jsonb_build_object(
           'observation_cycle_id', 'cycle',
           'source_run_id', CASE WHEN id = 5 THEN 'run-other'
                                 WHEN id = 18 THEN 'run-17' ELSE 'run-' || id END,
           'source_payload_raw_object_id', CASE WHEN id = 18 THEN 117 ELSE 100 + id END,
           'manifest_raw_object_id', CASE WHEN id = 14 THEN 201
                                          WHEN id = 18 THEN 217 ELSE 200 + id END,
           'acquisition_contract',
             'arena.ingest.leaderboard-acquisition-manifest@'
               || CASE WHEN id IN (11, 12) THEN '3' ELSE '4' END)
       END
FROM generate_series(1, 19) AS id;
INSERT INTO arena.metric_trust_runs VALUES ('run-1', 1), ('run-9', 9);
INSERT INTO arena.trust_evidence_retention_purges VALUES (7, 'snapshot', 'in_progress');
SQL

# The reviewed pre-migration functions, verbatim from 20261128214042.
{
  echo "SET search_path = pg_catalog, pg_temp;"
  sed -n '/^CREATE OR REPLACE FUNCTION arena.rank_publication_native_trust_evidence(p_snapshot_ids bigint\[\])/,/^\$function\$;/p' "$PREVIOUS"
  echo "ALTER FUNCTION arena.rank_publication_native_trust_evidence(bigint[]) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION arena.rank_publication_native_trust_evidence(bigint[]) FROM PUBLIC, anon, authenticated, service_role;"
  sed -n '/^CREATE OR REPLACE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint\[\])/,/^\$function\$;/p' "$PREVIOUS"
  echo "ALTER FUNCTION public.rank_publication_trust_evidence(bigint[]) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION public.rank_publication_trust_evidence(bigint[]) FROM PUBLIC, anon, authenticated, service_role;"
  echo "GRANT EXECUTE ON FUNCTION public.rank_publication_trust_evidence(bigint[]) TO service_role;"
} | psql_cmd -q

REVIEWED_SHA="a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5"
assert_equal "the installed native rule is the reviewed 20261128214042 body" "$REVIEWED_SHA" "$(native_sha)"
PUBLIC_SHA_BEFORE="$(psql_cmd -Atqc "
  SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
  WHERE oid = 'public.rank_publication_trust_evidence(bigint[])'::regprocedure")"
CATALOG_BEFORE="$(catalog_state)"

BEFORE="1:t 2:f 3:f 4:f 5:f 6:f 7:f 8:f 9:t 10:f 11:f 12:f 13:f 14:f 15:f 16:f 17:f 18:f 19:f"
assert_equal "before: bound V4 boards 3 and 10 are untrusted (the bug); V4 board 9 rides a run" \
  "$BEFORE" "$(graded)"

psql_cmd -q -f "$MIGRATION" >/dev/null
AFTER_SHA="$(native_sha)"
psql_cmd -q -f "$MIGRATION" >/dev/null # replay
assert_equal "migration applies as a non-superuser and its replay changes nothing" "$AFTER_SHA" "$(native_sha)"

AFTER="1:t 2:f 3:t 4:f 5:f 6:f 7:f 8:f 9:f 10:t 11:f 12:f 13:f 14:f 15:f 16:f 17:f 18:f 19:f"
assert_equal "after: only the V4 boards bound to their own complete / exhausted attempt are trusted" \
  "$AFTER" "$(graded)"
assert_equal "the trusted V4 board returns its run, RAW and manifest" "t|run-3|103|203" "$(psql_cmd -Atqc "
  SELECT concat_ws('|', trust_bound, source_run_id, raw_object_id, manifest_raw_object_id)
  FROM public.rank_publication_trust_evidence(ARRAY[3]::bigint[])")"
assert_equal "the V3 board with its run is graded exactly as before" "t|run-1|101|201" "$(psql_cmd -Atqc "
  SELECT concat_ws('|', trust_bound, source_run_id, raw_object_id, manifest_raw_object_id)
  FROM public.rank_publication_trust_evidence(ARRAY[1]::bigint[])")"
assert_equal "an unknown snapshot id is still returned untrusted" "99:f" "$(psql_cmd -Atqc "
  SELECT snapshot_id || ':' || CASE WHEN trust_bound THEN 't' ELSE 'f' END
  FROM public.rank_publication_trust_evidence(ARRAY[99]::bigint[])")"

# The V4 board loses trust the moment its evidence does.
psql_cmd -q -c "CREATE TABLE arena.kept_manifest AS SELECT * FROM arena.raw_objects WHERE id = 203" \
  -c "DELETE FROM arena.raw_objects WHERE id = 203"
assert_equal "retiring the manifest RAW retires the V4 board's trust" "f" "$(psql_cmd -Atqc "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[3]::bigint[])")"
psql_cmd -q -c "INSERT INTO arena.raw_objects SELECT * FROM arena.kept_manifest" \
  -c "DROP TABLE arena.kept_manifest"
psql_cmd -q -c "UPDATE arena.raw_objects SET quarantined = true WHERE id = 210"
assert_equal "quarantining the manifest of a complete V4 board retires its trust" "f" "$(psql_cmd -Atqc "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[10]::bigint[])")"
psql_cmd -q -c "UPDATE arena.raw_objects SET quarantined = false WHERE id = 210"
psql_cmd -q -c "UPDATE arena.leaderboard_snapshots SET count_check_passed = false WHERE id = 18"
assert_equal "with its twin no longer PASSED, board 17 alone is bound to attempt 17" "17:t 18:f" "$(psql_cmd -Atqc "
  SELECT string_agg(snapshot_id || ':' || CASE WHEN trust_bound THEN 't' ELSE 'f' END, ' ' ORDER BY snapshot_id)
  FROM public.rank_publication_trust_evidence(ARRAY[17, 18]::bigint[])")"
psql_cmd -q -c "UPDATE arena.leaderboard_snapshots SET count_check_passed = true WHERE id = 18"
psql_cmd -q -c "DELETE FROM arena.exhaustion_proof_holds WHERE attempt_seq = 3"
assert_equal "a V4 board whose exhaustion proof no longer holds is untrusted" "f" "$(psql_cmd -Atqc "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[3]::bigint[])")"
psql_cmd -q -c "INSERT INTO arena.exhaustion_proof_holds VALUES (3)"
psql_cmd -q -c "INSERT INTO arena.trust_evidence_retention_purges VALUES (10, 'runs_only', 'complete')"
assert_equal "a V4 board kept by retention as runs_only is untrusted" "f" "$(psql_cmd -Atqc "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[10]::bigint[])")"
psql_cmd -q -c "DELETE FROM arena.trust_evidence_retention_purges WHERE snapshot_id = 10"
assert_equal "the fixture is back to the proven state" "$AFTER" "$(graded)"

assert_equal "owner, settings, SECURITY DEFINER, volatility and ACL are unchanged" \
  "$CATALOG_BEFORE" "$(catalog_state)"
assert_equal "no role but the owner may call the native rule" "postgres|{\"search_path=pg_catalog, pg_temp\"}|t|s|f|f|f" \
  "$(catalog_state)"
assert_equal "the public caller is untouched" "$PUBLIC_SHA_BEFORE" "$(psql_cmd -Atqc "
  SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
  WHERE oid = 'public.rank_publication_trust_evidence(bigint[])'::regprocedure")"

# Rollback restores the reviewed body and the old grades; a second run is a no-op.
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the reviewed 20261128214042 body" "$REVIEWED_SHA" "$(native_sha)"
assert_equal "rollback restores the old grades" "$BEFORE" "$(graded)"
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "a second rollback is a no-op" "$REVIEWED_SHA" "$(native_sha)"
assert_equal "rollback keeps owner, settings and ACL" "$CATALOG_BEFORE" "$(catalog_state)"
psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "the migration applies again after a rollback" "$AFTER" "$(graded)"

# Digest guard: a drifted body is refused and left untouched, by both files.
psql_cmd -q <<'SQL'
CREATE OR REPLACE FUNCTION arena.rank_publication_native_trust_evidence(p_snapshot_ids bigint[])
RETURNS TABLE (snapshot_id bigint, trust_bound boolean, raw_object_id bigint, source_run_id text, manifest_raw_object_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$ SELECT NULL::bigint, true, NULL::bigint, NULL::text, NULL::bigint WHERE false $function$;
SQL
DRIFTED_SHA="$(native_sha)"
if psql_cmd -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "the migration accepted a drifted function body" >&2
  exit 1
fi
if psql_cmd -q -f "$ROLLBACK" >/dev/null 2>&1; then
  echo "the rollback accepted a drifted function body" >&2
  exit 1
fi
assert_equal "a drifted body is refused by the migration and the rollback, and not replaced" \
  "$DRIFTED_SHA" "$(native_sha)"

echo "rank publication trust accepts V4 attempt-bound PostgreSQL 17 proof passed"
