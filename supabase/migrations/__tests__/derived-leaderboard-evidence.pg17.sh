#!/usr/bin/env bash
# PostgreSQL 17 proof for 20261128211446_derived_leaderboard_evidence_ledger
# and its rollback (#616, step 2 of 4). Owns an isolated cluster on a private
# socket; never connects to application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object, migration and the rollback run as a NOSUPERUSER postgres role (the
# table owner); the RPC is called as service_role, like the worker.
#
# The prerequisites are the real migrations: the score-input pointer
# (20261116205144), the profile ledger (20261116215328), all three profile
# contract registrations (20261117015119, 20261120235710, 20261128180606) and
# the native trust rule (20261115141050's body upgraded by 20261118144144).
# Profile outcomes are written through the ledger's own start / finish RPCs.
#
# Proves:
#   order    - the migration refuses before 20261128180606;
#   gate     - every pg_trigger (internal included) and pg_constraint row on
#              arena.leaderboard_snapshots and arena.sources is unchanged by
#              the migration, and no foreign key points at the snapshots;
#   positive - a derived board backed by a trust-bound native cohort and
#              complete, fresh, value-equal profile captures is recorded;
#   negative - each case raises and leaves both tables empty: cohort not
#              trust-bound, from another source, itself derived; trader not
#              in the cohort; missing entry evidence; outcome of another
#              trader / timeframe / source; outcome not complete; value
#              mismatch; metrics not the non-NULL headline set; stale capture
#              (default 48 h and meta override); header count mismatch;
#              non-derived target; wrong contract;
#   append   - direct INSERT / UPDATE / DELETE / TRUNCATE are refused, also
#              for the owner; service_role cannot write; anon cannot read;
#   replay   - identical arguments (entries in any order) are a no-op;
#              different arguments raise; the migration itself refuses a
#              replay;
#   rollback - refused while evidence is recorded; on an empty ledger it drops
#              exactly the new objects, is a no-op on a second run, and the
#              migration applies again after it.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROLLBACKS="$ROOT_DIR/scripts/maintenance/rollbacks"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
STEP2A=20261116205144_trader_stats_score_input_evidence_pointer.sql
LEDGER=20261116215328_profile_acquisition_evidence_ledger.sql
REGISTER_FIRST=20261117015119_register_profile_capture_contracts.sql
REGISTER_BLOFIN_SPOT=20261120235710_register_blofin_spot_profile_capture_contract.sql
REGISTER_BTCC_OKX=20261128180606_register_btcc_okx_profile_capture_contracts.sql
TRUST_PREVIOUS=20261115141050_leaderboard_exhaustion_completeness_evidence.sql
TRUST=20261118144144_rank_publication_trust_requires_run.sql
MIGRATION=20261128211446_derived_leaderboard_evidence_ledger.sql
ROLLBACK=20261128211446_derived_leaderboard_evidence_ledger.rollback.sql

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

TMP_ROOT="$(mktemp -d /tmp/derived-leaderboard-evidence-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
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

export PGOPTIONS='-c client_min_messages=warning'
psql_in() {
  local database="$1"
  shift
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres \
    -d "$database" "$@"
}
psql_db() { psql_in postgres "$@"; }
psql_admin() {
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin \
    -d postgres "$@"
}
scalar() { psql_in "$1" -Atc "$2"; }

expect_failure_in() {
  local database="$1" label="$2" pattern="$3" sql="$4"
  local output
  if output="$(psql_in "$database" -c "$sql" 2>&1)"; then
    echo "$label: expected failure, succeeded" >&2
    exit 1
  fi
  if ! grep -q -- "$pattern" <<<"$output"; then
    echo "$label: expected '$pattern', got: $output" >&2
    exit 1
  fi
  echo "ok - $label"
}
expect_equal() {
  local label="$1" want="$2" got="$3"
  if [[ "$got" != "$want" ]]; then
    echo "$label: expected '$want', got '$got'" >&2
    exit 1
  fi
  echo "ok - $label"
}
evidence_rows() {
  scalar "$1" "SELECT (SELECT count(*) FROM arena.derived_leaderboard_evidence)
    || '/' || (SELECT count(*) FROM arena.derived_leaderboard_entry_evidence)"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_admin <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEDB CREATEROLE NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
-- Only so the proof can clone it as a template for the rollback case.
ALTER DATABASE postgres OWNER TO postgres;
SQL
expect_equal 'migrations run as a non-superuser postgres role' 'f' \
  "$(scalar postgres "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")"

# ---------------------------------------------------------------------------
# Fixture: the relations the prerequisite migrations, the native trust rule
# and the RPC read.
# ---------------------------------------------------------------------------
psql_db <<'SQL'
CREATE SCHEMA arena;
GRANT USAGE ON SCHEMA public, arena TO anon, authenticated, service_role;

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL DEFAULT 'serving',
  product_type text NOT NULL DEFAULT 'futures',
  timeframes_native int[] NOT NULL DEFAULT '{7,30,90}',
  timeframes_derived int[] NOT NULL DEFAULT '{}',
  deep_profile_topn int NOT NULL DEFAULT 300,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  timeframe smallint NOT NULL,
  as_of timestamptz NOT NULL,
  currency text NOT NULL DEFAULT 'USDT',
  roi numeric,
  pnl numeric,
  win_rate numeric,
  mdd numeric,
  sharpe numeric,
  copier_count integer,
  total_positions integer,
  win_positions integer,
  copier_pnl numeric,
  aum numeric,
  volume numeric,
  profit_share_rate numeric,
  holding_duration_avg interval,
  trading_preferences jsonb,
  extras jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (trader_id, timeframe)
);
CREATE TABLE arena.raw_objects (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  job_type text NOT NULL,
  trader_id bigint,
  timeframe smallint,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  storage_path text NOT NULL UNIQUE,
  bytes int NOT NULL,
  content_hash text NOT NULL,
  quarantined boolean NOT NULL DEFAULT false,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL CHECK (timeframe IN (7, 30, 90)),
  scraped_at timestamptz NOT NULL,
  expected_count int,
  actual_count int NOT NULL,
  baseline_used int,
  count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false,
  raw_object_id bigint,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL,
  snapshot_id bigint NOT NULL,
  trader_id bigint NOT NULL REFERENCES arena.traders(id) ON DELETE CASCADE,
  timeframe smallint NOT NULL,
  rank int NOT NULL CHECK (rank > 0),
  headline_roi numeric,
  headline_pnl numeric,
  headline_win_rate numeric,
  currency text NOT NULL DEFAULT 'USDT',
  raw jsonb,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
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
CREATE FUNCTION arena.leaderboard_outcome_exhaustion_bound(p_attempt_seq bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE arena.metric_trust_runs (
  source_run_id text PRIMARY KEY, snapshot_id bigint NOT NULL UNIQUE
);
CREATE TABLE arena.trust_evidence_retention_purges (
  snapshot_id bigint NOT NULL, disposition text NOT NULL, state text NOT NULL,
  PRIMARY KEY (snapshot_id, disposition)
);

INSERT INTO arena.sources
  (id, slug, adapter_slug, status, product_type, timeframes_native, timeframes_derived,
   deep_profile_topn)
VALUES
  (1, 'binance_futures', 'binance', 'active', 'futures', '{7,30,90}', '{}', 300),
  (2, 'binance_spot', 'binance', 'active', 'spot', '{7,30,90}', '{}', 300),
  (3, 'bybit_copytrade', 'bybit_copytrade', 'active', 'futures', '{7,30,90}', '{}', 300),
  (4, 'blofin_futures', 'blofin', 'active', 'futures', '{7,30,90}', '{}', 300),
  (5, 'toobit_futures', 'toobit', 'active', 'futures', '{7,30,90}', '{}', 300),
  (6, 'blofin_spot', 'blofin', 'active', 'spot', '{7,30,90}', '{}', 300),
  (23, 'btcc_futures', 'btcc', 'active', 'futures', '{30}', '{7,90}', 300),
  -- deep_profile_topn 2: the native rank-3 trader is outside the cohort.
  (34, 'okx_futures', 'okx', 'active', 'futures', '{90}', '{7,30}', 2),
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', 300);
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES
  (2301, 23, 'BTCC-1'),
  (3401, 34, 'OKX-1'),
  (3402, 34, 'OKX-2'),
  (3403, 34, 'OKX-3');
CREATE SEQUENCE public.raw_ids START 9001;
SQL

# The native trust rule: the reviewed 20261115141050 body, upgraded by the
# real 20261118144144 (whose body the migration's preflight pins).
{
  echo "SET search_path = pg_catalog, pg_temp;"
  sed -n '/^CREATE OR REPLACE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint\[\])/,/^\$function\$;/p' \
    "$MIGRATIONS/$TRUST_PREVIOUS"
  echo "ALTER FUNCTION public.rank_publication_trust_evidence(bigint[]) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION public.rank_publication_trust_evidence(bigint[]) FROM PUBLIC, anon, authenticated, service_role;"
  echo "GRANT EXECUTE ON FUNCTION public.rank_publication_trust_evidence(bigint[]) TO service_role;"
} | psql_db
psql_db -f "$MIGRATIONS/$TRUST" >/dev/null

psql_db -f "$MIGRATIONS/$STEP2A" >/dev/null
psql_db -f "$MIGRATIONS/$LEDGER" >/dev/null
psql_db -f "$MIGRATIONS/$REGISTER_FIRST" >/dev/null
psql_db -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT" >/dev/null

expect_failure_in postgres 'the migration refuses before the btcc/okx registration' \
  'requires the btcc_futures / okx_futures / okx_spot profile contracts' \
  "\\i $MIGRATIONS/$MIGRATION"
psql_db -f "$MIGRATIONS/$REGISTER_BTCC_OKX" >/dev/null

# ---------------------------------------------------------------------------
# Boards. Native (raw_object_id set, attempt-bound outcome for that RAW):
#   1001 okx_futures 90D, run present          -> trust-bound
#   1002 okx_futures 90D, no metric-trust run  -> not trust-bound
#   1003 btcc_futures 30D, run present         -> trust-bound, other source
#   1004 okx_futures 90D, is_derived           -> not a native board
# Derived okx_futures 7D (is_derived, raw_object_id NULL):
#   2001 now+1min  3401 roi 50 pnl 1000, 3402 roi 20 pnl 300   (positive)
#   2002 now+49h   same entries                                (stale at 48 h)
#   2003 now+2min  same entries, header actual_count 3         (count mismatch)
#   2004 now+3min  3401 roi 50 pnl 1000, 3403 roi 10 pnl 5     (3403 outside cohort)
#   2005 now+2h    same entries as 2001                        (stale at a 1 h override)
# ---------------------------------------------------------------------------
psql_db <<'SQL'
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
VALUES
  (1001, 34, 90, now() - interval '1 hour', 3, true, false, 5001),
  (1002, 34, 90, now() - interval '2 hours', 3, true, false, 5002),
  (1003, 23, 30, now() - interval '1 hour', 1, true, false, 5003),
  (1004, 34, 90, now() - interval '1 hour', 3, true, true, NULL),
  (2001, 34, 7, now() + interval '1 minute', 2, true, true, NULL),
  (2002, 34, 7, now() + interval '49 hours', 2, true, true, NULL),
  (2003, 34, 7, now() + interval '2 minutes', 3, true, true, NULL),
  (2004, 34, 7, now() + interval '3 minutes', 2, true, true, NULL),
  (2005, 34, 7, now() + interval '2 hours', 2, true, true, NULL);

INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, snapshot.id, entry.trader_id, snapshot.timeframe, entry.rank,
       entry.roi, entry.pnl
FROM arena.leaderboard_snapshots AS snapshot
JOIN (VALUES
  (1001, 3401, 1, 300::numeric, 9000::numeric),
  (1001, 3402, 2, 200, 8000),
  (1001, 3403, 3, 100, 7000),
  (1002, 3401, 1, 300, 9000),
  (1003, 2301, 1, 50, 50),
  (1004, 3401, 1, 300, 9000),
  (2001, 3401, 1, 50, 1000),
  (2001, 3402, 2, 20, 300),
  (2002, 3401, 1, 50, 1000),
  (2002, 3402, 2, 20, 300),
  (2003, 3401, 1, 50, 1000),
  (2003, 3402, 2, 20, 300),
  (2004, 3401, 1, 50, 1000),
  (2004, 3403, 2, 10, 5),
  (2005, 3401, 1, 50, 1000),
  (2005, 3402, 2, 20, 300)
) AS entry(snapshot_id, trader_id, rank, roi, pnl) ON entry.snapshot_id = snapshot.id;

INSERT INTO arena.leaderboard_acquisition_attempts VALUES
  (1, 34, 90, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (2, 34, 90, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (3, 23, 30, 'arena.ingest.leaderboard-acquisition-manifest@4');
INSERT INTO arena.leaderboard_acquisition_outcomes VALUES
  (1, 'complete', 'run-1', 6001, 5001),
  (2, 'complete', 'run-2', 6002, 5002),
  (3, 'complete', 'run-3', 6003, 5003);
INSERT INTO arena.metric_trust_runs VALUES ('run-1', 1001), ('run-3', 1003);

-- One profile capture through the ledger's own RPCs; returns attempt_seq.
CREATE FUNCTION public.capture(
  p_source integer, p_trader bigint, p_timeframe integer,
  p_roi numeric, p_pnl numeric, p_state text DEFAULT 'complete'
) RETURNS bigint LANGUAGE plpgsql AS $capture$
DECLARE
  v_contract arena.profile_capture_contracts%ROWTYPE;
  v_attempt uuid := gen_random_uuid();
  v_seq bigint;
  v_raw bigint := nextval('public.raw_ids');
BEGIN
  SELECT * INTO STRICT v_contract FROM arena.profile_capture_contracts WHERE source_id = p_source;
  SELECT started.attempt_seq INTO v_seq FROM arena.start_profile_acquisition_attempt(
    v_attempt, p_source, p_trader, p_timeframe, v_contract.capture_contract,
    v_contract.contract_sha256, NULL) AS started;
  IF p_state <> 'complete' THEN
    PERFORM arena.finish_profile_acquisition_attempt(
      v_seq, v_attempt, p_state, 'upstream_timeout', NULL, NULL, NULL);
    RETURN v_seq;
  END IF;
  INSERT INTO arena.raw_objects
    (id, source_id, job_type, trader_id, timeframe, fetched_at, storage_path, bytes,
     content_hash, meta)
  VALUES (v_raw, p_source, 'tier_b', p_trader, p_timeframe, clock_timestamp(),
          'raw/' || v_raw, 1, encode(sha256(convert_to(v_raw::text, 'UTF8')), 'hex'),
          jsonb_build_object('profile_capture', jsonb_build_object(
            'attempt_id', v_attempt::text, 'capture_contract', v_contract.capture_contract)));
  PERFORM arena.finish_profile_acquisition_attempt(
    v_seq, v_attempt, 'complete', NULL, v_raw,
    encode(sha256(convert_to(v_attempt::text, 'UTF8')), 'hex'),
    jsonb_build_object(
      'contract', 'profile-acquisition-manifest@1',
      'attempt_id', v_attempt::text,
      'capture_contract', v_contract.capture_contract,
      'capture_contract_sha256', v_contract.contract_sha256,
      'timeframe', p_timeframe,
      'exchange_trader_id', (SELECT exchange_trader_id FROM arena.traders WHERE id = p_trader),
      'requests', jsonb_build_array(jsonb_build_object(
        'request_projection_sha256', repeat('a', 64), 'response_sha256', repeat('b', 64))),
      'metrics', jsonb_build_object(
        'roi', jsonb_build_object('value', p_roi),
        'pnl', jsonb_build_object('value', p_pnl))));
  RETURN v_seq;
END
$capture$;

CREATE TABLE public.seq (name text PRIMARY KEY, attempt_seq bigint NOT NULL);
INSERT INTO public.seq VALUES
  ('a', public.capture(34, 3401, 7, 50, 1000)),
  ('b', public.capture(34, 3402, 7, 20, 300)),
  ('c', public.capture(34, 3403, 7, 10, 5)),
  ('a30', public.capture(34, 3401, 30, 50, 1000)),
  ('a_failed', public.capture(34, 3401, 7, NULL, NULL, 'upstream_failed')),
  ('a_mismatch', public.capture(34, 3401, 7, 51, 1000)),
  ('btcc', public.capture(23, 2301, 7, 50, 1000));
SQL

# The gate's view of the pinned tables before the migration.
pinned_catalog() {
  scalar "$1" "
    SELECT md5(coalesce(string_agg(row, E'\n' ORDER BY row), ''))
    FROM (
      SELECT concat_ws('|', 'trigger', tgrelid::regclass, tgname, tgisinternal, tgenabled,
                       tgfoid::regprocedure, tgtype, tgconstraint <> 0, tgconstrrelid) AS row
      FROM pg_trigger
      WHERE tgrelid IN ('arena.leaderboard_snapshots'::regclass, 'arena.sources'::regclass)
      UNION ALL
      SELECT concat_ws('|', 'constraint', conrelid::regclass, conname, contype,
                       pg_get_constraintdef(oid))
      FROM pg_constraint
      WHERE conrelid IN ('arena.leaderboard_snapshots'::regclass, 'arena.sources'::regclass)
         OR confrelid IN ('arena.leaderboard_snapshots'::regclass, 'arena.sources'::regclass)
      UNION ALL
      SELECT concat_ws('|', 'acl', relname, relacl::text)
      FROM pg_class
      WHERE oid IN ('arena.leaderboard_snapshots'::regclass, 'arena.sources'::regclass)
    ) AS catalog"
}
PINNED_BEFORE="$(pinned_catalog postgres)"

psql_db -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - the migration applies as a non-superuser'
expect_equal 'the pinned snapshot / source catalog is unchanged (gate)' \
  "$PINNED_BEFORE" "$(pinned_catalog postgres)"
expect_equal 'no foreign key points at arena.leaderboard_snapshots' '0' \
  "$(scalar postgres "SELECT count(*) FROM pg_constraint
     WHERE confrelid = 'arena.leaderboard_snapshots'::regclass")"
expect_failure_in postgres 'the migration refuses a replay' \
  'derived leaderboard evidence already exists' "\\i $MIGRATIONS/$MIGRATION"

# Snapshot: migrated, nothing recorded (rollback case).
psql_in template1 -c 'CREATE DATABASE migrated TEMPLATE postgres'

# ---------------------------------------------------------------------------
# negative: each raises (as service_role, like the worker) and leaves nothing.
# ---------------------------------------------------------------------------
record_sql() {
  # snapshot, cohort array, entries json, [sort], [contract]
  local sort="${4:-roi}" contract="${5:-arena.ingest.derived-leaderboard-evidence@1}"
  cat <<SQL
SET ROLE service_role;
SELECT concat_ws('|', recorded_snapshot_id, recorded_eligible_count, recorded_entry_count, replayed)
FROM arena.record_derived_leaderboard_evidence($1, '$contract', $2, '$sort', $3);
SQL
}
seq() { scalar postgres "SELECT attempt_seq FROM public.seq WHERE name = '$1'"; }
A="$(seq a)"; B="$(seq b)"; C="$(seq c)"; A30="$(seq a30)"
A_FAILED="$(seq a_failed)"; A_MISMATCH="$(seq a_mismatch)"; BTCC="$(seq btcc)"
entries() {
  # pairs of trader:seq[:metrics]
  local out='' item trader attempt metrics
  for item in "$@"; do
    IFS=: read -r trader attempt metrics <<<"$item"
    metrics="${metrics:-\"pnl\",\"roi\"}"
    out+="${out:+,}{\"trader_id\":$trader,\"profile_attempt_seq\":$attempt,\"metrics\":[$metrics]}"
  done
  echo "'[$out]'::jsonb"
}
GOOD="$(entries 3401:"$A" 3402:"$B")"
COHORT="ARRAY[1001]::bigint[]"

negative() {
  local label="$1" pattern="$2" sql="$3"
  expect_failure_in postgres "$label" "$pattern" "$sql"
  expect_equal "$label: nothing recorded" '0/0' "$(evidence_rows postgres)"
}

negative 'a cohort that is not trust-bound is refused' 'cohort snapshot(s) 1002 are not trust-bound' \
  "$(record_sql 2001 'ARRAY[1002]::bigint[]' "$GOOD")"
negative 'a cohort of another source is refused' '1003 belongs to another source' \
  "$(record_sql 2001 'ARRAY[1003]::bigint[]' "$GOOD")"
negative 'a cohort that is itself derived is refused' '1004 is itself a derived board' \
  "$(record_sql 2001 'ARRAY[1004]::bigint[]' "$GOOD")"
negative 'a cohort with two boards of one native timeframe is refused' \
  'not exactly one board per native timeframe' \
  "$(record_sql 2001 'ARRAY[1001,1002]::bigint[]' "$GOOD")"
negative 'a trader outside the cohort (rank > deep_profile_topn) is refused' \
  'trader 3403 is not in the native eligibility cohort' \
  "$(record_sql 2004 "$COHORT" "$(entries 3401:"$A" 3403:"$C")")"
negative 'missing entry evidence is refused' 'covers 1 of 2 entries of snapshot 2001' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A")")"
negative 'an entry for a trader not on the board is refused' 'trader 3403 is not on derived snapshot 2001' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A" 3403:"$C")")"
negative 'an outcome of another trader is refused' "is a capture of trader 3402, not 3401" \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$B" 3402:"$B")")"
negative 'an outcome of another timeframe is refused' 'is a capture of timeframe 30, not 7' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A30" 3402:"$B")")"
negative 'an outcome of another source is refused' 'is a capture of another source' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$BTCC" 3402:"$B")")"
negative 'an outcome that is not complete is refused' 'is upstream_failed not complete' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A_FAILED" 3402:"$B")")"
negative 'a value mismatch is refused' 'headline roi 50 is not the value 51' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A_MISMATCH" 3402:"$B")")"
negative 'metrics that leave a non-NULL headline unproven are refused' \
  'are not its non-NULL headline metrics' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A":'"roi"' 3402:"$B")")"
negative 'a stale capture is refused (default 48 h)' 'is older than the 48 h derived max age' \
  "$(record_sql 2002 "$COHORT" "$GOOD")"
psql_db -c "UPDATE arena.sources SET meta = '{\"derived_stats_max_age_hours\": 1}' WHERE id = 34"
negative 'a stale capture is refused (meta override 1 h)' 'is older than the 1 h derived max age' \
  "$(record_sql 2005 "$COHORT" "$GOOD")"
psql_db -c "UPDATE arena.sources SET meta = '{}' WHERE id = 34"
negative 'a header / entry count mismatch is refused' 'holds 2 entries, its header counts 3' \
  "$(record_sql 2003 "$COHORT" "$GOOD")"
negative 'a non-derived target snapshot is refused' 'snapshot 1001 is not a derived board' \
  "$(record_sql 1001 "$COHORT" "$GOOD")"
negative 'a sort metric other than the source sort is refused' 'is not the roi sort of okx_futures' \
  "$(record_sql 2001 "$COHORT" "$GOOD" pnl)"
negative 'an unknown contract is refused' 'is not arena.ingest.derived-leaderboard-evidence@1' \
  "$(record_sql 2001 "$COHORT" "$GOOD" roi 'arena.ingest.derived-leaderboard-evidence@2')"
negative 'a duplicated trader is refused' 'names a trader more than once' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A" 3401:"$A")")"

# ---------------------------------------------------------------------------
# positive, replay.
# ---------------------------------------------------------------------------
expect_equal 'a proven derived board is recorded' '2001|2|2|f' \
  "$(psql_db -At <<<"$(record_sql 2001 "$COHORT" "$GOOD")" | tail -1)"
expect_equal 'header and entries landed' '1/2' "$(evidence_rows postgres)"
expect_equal 'the recorded rows are exact' \
  "2001|arena.ingest.derived-leaderboard-evidence@1|{1001}|roi|2;3401:$A:{pnl,roi},3402:$B:{pnl,roi}" \
  "$(scalar postgres "SELECT concat_ws('|', snapshot_id, contract, cohort_snapshot_ids, sort_metric,
       eligible_count) || ';' || (
       SELECT string_agg(trader_id || ':' || profile_attempt_seq || ':' || metrics::text, ','
                         ORDER BY trader_id)
       FROM arena.derived_leaderboard_entry_evidence)
     FROM arena.derived_leaderboard_evidence")"
expect_equal 'an identical replay (entries reordered) is a no-op' '2001|2|2|t' \
  "$(psql_db -At <<<"$(record_sql 2001 "$COHORT" "$(entries 3402:"$B":'"roi","pnl"' 3401:"$A")")" | tail -1)"
expect_equal 'the replay wrote nothing' '1/2' "$(evidence_rows postgres)"
expect_failure_in postgres 'a replay with different arguments raises' \
  'already recorded with different arguments' \
  "$(record_sql 2001 "$COHORT" "$(entries 3401:"$A_MISMATCH" 3402:"$B")")"
expect_equal 'the refused replay changed nothing' '1/2' "$(evidence_rows postgres)"

# ---------------------------------------------------------------------------
# append-only and grants.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'UPDATE of a header is refused (owner)' 'append-only and RPC-owned (UPDATE' \
  "UPDATE arena.derived_leaderboard_evidence SET eligible_count = 3"
expect_failure_in postgres 'DELETE of a header is refused (owner)' 'append-only and RPC-owned (DELETE' \
  "DELETE FROM arena.derived_leaderboard_evidence"
expect_failure_in postgres 'UPDATE of an entry is refused (owner)' 'append-only and RPC-owned (UPDATE' \
  "UPDATE arena.derived_leaderboard_entry_evidence SET metrics = '{roi}'"
expect_failure_in postgres 'DELETE of an entry is refused (owner)' 'append-only and RPC-owned (DELETE' \
  "DELETE FROM arena.derived_leaderboard_entry_evidence"
expect_failure_in postgres 'TRUNCATE is refused (owner)' 'append-only and RPC-owned (TRUNCATE' \
  "TRUNCATE arena.derived_leaderboard_entry_evidence"
expect_failure_in postgres 'a direct INSERT is refused (owner)' 'append-only and RPC-owned (INSERT' \
  "INSERT INTO arena.derived_leaderboard_evidence (snapshot_id, contract, cohort_snapshot_ids, sort_metric, eligible_count)
   VALUES (2003, 'arena.ingest.derived-leaderboard-evidence@1', '{1001}', 'roi', 2)"
expect_failure_in postgres 'the GUC does not open a direct INSERT to service_role' 'permission denied' \
  "SET ROLE service_role;
   SET arena.derived_leaderboard_evidence_mutation_path = 'record_derived_leaderboard_evidence';
   INSERT INTO arena.derived_leaderboard_evidence (snapshot_id, contract, cohort_snapshot_ids, sort_metric, eligible_count)
   VALUES (2003, 'arena.ingest.derived-leaderboard-evidence@1', '{1001}', 'roi', 2)"
expect_failure_in postgres 'anon cannot read the evidence' 'permission denied' \
  "SET ROLE anon; SELECT count(*) FROM arena.derived_leaderboard_evidence"
expect_failure_in postgres 'authenticated cannot call the RPC' 'permission denied' \
  "SET ROLE authenticated; $(record_sql 2001 "$COHORT" "$GOOD" | sed 1d)"
expect_equal 'append-only refusals changed nothing' '1/2' "$(evidence_rows postgres)"
expect_failure_in postgres 'a cited profile outcome cannot be deleted' 'append-only and RPC-owned' \
  "DELETE FROM arena.profile_acquisition_outcomes WHERE attempt_seq = $A"

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while evidence is recorded' \
  'derived leaderboard evidence holds 3 rows' "\\i $ROLLBACKS/$ROLLBACK"
expect_equal 'the refused rollback changed nothing' '1/2' "$(evidence_rows postgres)"

psql_in migrated -f "$ROLLBACKS/$ROLLBACK" >/dev/null
expect_equal 'the rollback drops exactly the new objects' 't' "$(scalar migrated "
  SELECT to_regclass('arena.derived_leaderboard_evidence') IS NULL
    AND to_regclass('arena.derived_leaderboard_entry_evidence') IS NULL
    AND to_regprocedure('arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)') IS NULL
    AND to_regprocedure('arena.reject_direct_derived_leaderboard_evidence_mutation()') IS NULL")"
expect_equal 'the rollback leaves the profile ledger and boards intact' '9|9|7' "$(scalar migrated "
  SELECT concat_ws('|', (SELECT count(*) FROM arena.profile_capture_contracts),
    (SELECT count(*) FROM arena.leaderboard_snapshots),
    (SELECT count(*) FROM arena.profile_acquisition_outcomes))")"
expect_equal 'the rollback leaves the pinned catalog as before the migration' \
  "$PINNED_BEFORE" "$(pinned_catalog migrated)"
psql_in migrated -f "$ROLLBACKS/$ROLLBACK" >/dev/null
echo 'ok - a second rollback is a no-op'
psql_in migrated -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - the migration applies again after the rollback'
expect_equal 'and records again' '2001|2|2|f' \
  "$(psql_in migrated -At <<<"$(record_sql 2001 "$COHORT" "$GOOD")" | tail -1)"

echo 'derived-leaderboard-evidence.pg17: all checks passed'
