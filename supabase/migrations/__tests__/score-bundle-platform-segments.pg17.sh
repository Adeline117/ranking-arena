#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261130113729_score_bundle_platform_segments (#727)
# and its rollback.
#
# The reviewed bodies in force before it (publication score rows @6 of
# 20261129122803, the bundle of 20261122154211, the columnar encoding of
# 20261127103322) are installed on a fixture of every relation they read:
# several platforms, two sources under one alias, a board larger than the rank
# limit with rows without a rank, a failed latest attempt, a missing and a
# stale board, a count mismatch, a quarantined bot source, a non-USD source, a
# 'null' alias, an inactive source, a derived 7D board with entry evidence, a
# source with a board of an undeclared window, board- and profile-attested
# trader_stats.
#   same     - for 7D/30D/90D x limits 50/1000/3000, the three 3-argument
#              functions return exactly what they returned before the
#              migration (they now call the segment functions).
#   segments - in one REPEATABLE READ transaction, reading every platform of
#              the plan separately (and the large board in three rank
#              windows) and concatenating gives exactly the one-call score
#              rows, in order, and exactly its physical boards; the
#              remainder (every planned platform excluded) is empty.
#   reader   - the real TypeScript reader (read-segmented-publication-bundle.ts,
#              through pgRankPublicationDatabase.readOnlySnapshot) returns the
#              one-call bundle of its snapshot with a small and the default
#              row budget, also while another connection commits a new board,
#              changed trader_stats, a deactivated and a new source between
#              two segments; a fresh read afterwards does see those writes.
#   refuse   - a partial read outside REPEATABLE READ (25001), a NULL platform
#              (22004) and an empty rank window (22023) are refused; the full
#              read still works in READ COMMITTED.
#   acl      - anon/authenticated execute none of the functions; service_role
#              executes the public ones only; owners, SECURITY DEFINER and
#              search_path are as reviewed; no trigger is added and the
#              catalog of the tables the worker startup gate pins is unchanged.
#   replay   - the migration replays as a no-op; a drifted body is refused.
#   rollback - restores the three previous bodies byte for byte (sha), drops
#              the four new functions, returns the same outputs, is a no-op
#              the second time; the migration applies again after it.
# The migration runs as a non-superuser owner. Isolated cluster on a private
# socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROWS5_MIGRATION="$MIGRATIONS/20261128214042_derived_board_publication_read_side.sql"
ROWS6_MIGRATION="$MIGRATIONS/20261129122803_publication_score_rows_win_rate_basis.sql"
BUNDLE_MIGRATION="$MIGRATIONS/20261122154211_score_bundle_index_only_entry_counts.sql"
COLUMNAR_MIGRATION="$MIGRATIONS/20261127103322_score_bundle_columnar_rows.sql"
NEW_MIGRATION="$MIGRATIONS/20261130113729_score_bundle_platform_segments.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261130113729_score_bundle_platform_segments.rollback.sql"
DRIVER="$ROOT_DIR/supabase/migrations/__tests__/score-bundle-platform-segments.driver.mts"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
ROWS6_SHA=f1194b36fe766af70f819231784e10e4e704ba09b72b6fc8c3dcd8538c5f27a1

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

TMP_ROOT="$(mktemp -d /tmp/score-bundle-segments-pg17.XXXXXX)"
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
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}
scalar() { psql_as postgres -Atqc "$1"; }

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

expect_sql_failure() {
  local label="$1" pattern="$2" sql="$3" output
  if output="$(psql_as postgres -Atq -c "$sql" 2>&1)"; then
    echo "$label: expected failure, succeeded" >&2
    exit 1
  fi
  if ! grep -q -- "$pattern" <<<"$output"; then
    echo "$label: expected '$pattern', got: $output" >&2
    exit 1
  fi
  echo "ok: $label"
}

prosrc_sha() {
  scalar "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex')
            FROM pg_proc WHERE oid = to_regprocedure('$1')"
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

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated LOGIN NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

# --- the relations the bundle reads ------------------------------------------
psql_as postgres -q <<'SQL'
CREATE SCHEMA arena;
CREATE SCHEMA fixture;
GRANT USAGE ON SCHEMA arena TO anon, authenticated, service_role;

CREATE TABLE arena.sources (
  id int PRIMARY KEY, slug text NOT NULL UNIQUE, adapter_slug text NOT NULL DEFAULT 'fixture',
  product_type text NOT NULL DEFAULT 'futures', currency text NOT NULL DEFAULT 'USDT',
  status text NOT NULL DEFAULT 'active', serving_mode text NOT NULL DEFAULT 'serving',
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native int[] NOT NULL DEFAULT '{7,30,90}', timeframes_derived int[]
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY, source_id int NOT NULL, exchange_trader_id text NOT NULL,
  trader_kind text, nickname text, avatar_url_mirror text, avatar_url_origin text
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL, timeframe smallint NOT NULL,
  roi numeric, pnl numeric, win_rate numeric, mdd numeric, sharpe numeric,
  copier_count int, total_positions int, extras jsonb NOT NULL DEFAULT '{}',
  evidence_raw_object_id bigint, evidence_source_run_id text,
  evidence_metrics text[] NOT NULL DEFAULT '{}', profile_evidence_metrics text[],
  profile_evidence_attempt_seq bigint,
  PRIMARY KEY (trader_id, timeframe)
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL, actual_count int,
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int, headline_roi numeric, headline_pnl numeric, headline_win_rate numeric,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE INDEX idx_arena_lb_entries_snapshot ON arena.leaderboard_entries (snapshot_id, rank);
CREATE TABLE arena.leaderboard_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL
);
CREATE TABLE arena.leaderboard_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, source_run_id text, source_payload_raw_object_id bigint
);
CREATE TABLE arena.profile_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id int NOT NULL, trader_id bigint NOT NULL,
  timeframe smallint NOT NULL, recorded_started_at timestamptz NOT NULL
);
CREATE TABLE arena.profile_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, terminal_state text NOT NULL,
  attested_metrics text[] NOT NULL DEFAULT '{}', manifest jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.derived_leaderboard_evidence (snapshot_id bigint PRIMARY KEY);
CREATE TABLE arena.derived_leaderboard_entry_evidence (
  snapshot_id bigint NOT NULL, trader_id bigint NOT NULL, metrics text[] NOT NULL,
  profile_attempt_seq bigint NOT NULL
);

INSERT INTO arena.sources (id, slug, adapter_slug, product_type, currency, status, serving_mode, meta, timeframes_native, timeframes_derived) VALUES
  (1, 'alpha_futures', 'alpha', 'futures', 'USDT', 'active', 'serving', '{"legacy_platform": "alpha"}', '{7,30,90}', NULL),
  (2, 'alpha_spot', 'alpha', 'spot', 'USDT', 'active', 'serving', '{"legacy_platform": "alpha"}', '{7,30,90}', NULL),
  (3, 'beta', 'beta', 'futures', 'USDx', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (4, 'gamma', 'gamma', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (5, 'delta', 'delta', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (6, 'epsilon', 'epsilon', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (7, 'bitget_bots_futures', 'bitget_bots', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (8, 'eta', 'eta', 'futures', 'EUR', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (9, 'theta', 'theta', 'futures', 'USDT', 'active', 'serving', '{"legacy_platform": "null"}', '{7,30,90}', NULL),
  (10, 'iota', 'iota', 'futures', 'USDT', 'active', 'serving', '{}', '{30,90}', '{7}'),
  (11, 'kappa', 'kappa', 'futures', 'USDT', 'inactive', 'serving', '{}', '{7,30,90}', NULL),
  (12, 'gate_cfd', 'gate', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (13, 'gateio', 'gate', 'futures', 'USDT', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (14, 'lambda', 'lambda', 'futures', 'USDC', 'active', 'serving', '{}', '{30,90}', NULL),
  (15, 'mu', 'mu', 'futures', 'USD', 'active', 'serving', '{}', '{7,30,90}', NULL),
  (16, 'nu_shadow', 'nu', 'futures', 'USDT', 'active', 'shadow', '{}', '{7,30,90}', NULL);

-- One board: snapshot + entries (ranks 1..entries) + its attempt-bound run.
CREATE FUNCTION fixture.board(
  p_id bigint, p_source int, p_tf int, p_age interval, p_passed boolean,
  p_actual int, p_entries int, p_null_ranks int DEFAULT 0, p_derived boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_at timestamptz := pg_catalog.date_trunc('second', pg_catalog.now()) - p_age;
BEGIN
  INSERT INTO arena.leaderboard_snapshots
  VALUES (p_id, p_source, p_tf, v_at, p_passed, p_actual, p_derived,
          CASE WHEN p_derived THEN NULL ELSE 500000 + p_id END);
  INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind, nickname)
  SELECT p_source * 100000 + n, p_source,
         CASE WHEN n % 7 = 0 THEN '0x' || pg_catalog.md5(p_source || '-' || n) ELSE p_source || '-T' || n END,
         CASE WHEN n % 50 = 0 THEN 'bot' ELSE 'human' END,
         CASE WHEN n % 11 = 0 THEN NULL ELSE '交易员 ' || n END
    FROM pg_catalog.generate_series(1, p_entries + p_null_ranks) AS n
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO arena.leaderboard_entries
  SELECT v_at, p_id, p_source * 100000 + n,
         CASE WHEN n > p_entries THEN NULL ELSE n END,
         CASE WHEN n % 13 = 0 THEN NULL ELSE ((n * 37) % 4001 - 1000) / 7.0 END,
         CASE WHEN n % 17 = 0 THEN NULL ELSE ((n * 7919) % 100003) / 3.0 END,
         CASE WHEN n % 3 = 0 THEN NULL ELSE (n % 101)::numeric END
    FROM pg_catalog.generate_series(1, p_entries + p_null_ranks) AS n;
  IF NOT p_derived THEN
    INSERT INTO arena.leaderboard_acquisition_attempts VALUES (p_id, p_source, p_tf);
    INSERT INTO arena.leaderboard_acquisition_outcomes VALUES (p_id, 'run-' || p_id, 500000 + p_id);
  END IF;
END
$$;

DO $boards$
DECLARE
  v_tf int;
  v_base bigint;
BEGIN
  FOREACH v_tf IN ARRAY ARRAY[7, 30, 90] LOOP
    v_base := v_tf * 1000;
    PERFORM fixture.board(v_base + 1, 1, v_tf, '1 hour', true, 400, 400);
    PERFORM fixture.board(v_base + 2, 2, v_tf, '2 hours', true, 300, 300);
    -- Larger than every tested limit but one; three rows have no rank.
    PERFORM fixture.board(v_base + 3, 3, v_tf, '1 hour', true, 2603, 2600, 3);
    PERFORM fixture.board(v_base + 4, 4, v_tf, '5 hours', true, 50, 50);
    PERFORM fixture.board(v_base + 40, 4, v_tf, '1 hour', false, 0, 0);       -- failed latest
    PERFORM fixture.board(v_base + 6, 6, v_tf, '60 hours', true, 40, 40);     -- stale
    PERFORM fixture.board(v_base + 7, 7, v_tf, '1 hour', true, 5, 5);         -- quarantined bot
    PERFORM fixture.board(v_base + 8, 8, v_tf, '1 hour', true, 30, 30);       -- EUR
    PERFORM fixture.board(v_base + 9, 9, v_tf, '1 hour', true, 5, 5);         -- alias 'null'
    PERFORM fixture.board(v_base + 11, 11, v_tf, '1 hour', true, 9, 9);       -- inactive
    PERFORM fixture.board(v_base + 12, 12, v_tf, '3 hours', true, 1200, 1200);
    PERFORM fixture.board(v_base + 13, 13, v_tf, '3 hours', true, 80, 80);
    PERFORM fixture.board(v_base + 14, 14, v_tf, '1 hour', true, 10, 10);     -- lambda: 7D undeclared
    PERFORM fixture.board(v_base + 15, 15, v_tf, '1 hour', true, 18, 15);     -- count mismatch
    PERFORM fixture.board(v_base + 16, 16, v_tf, '1 hour', true, 6, 6);       -- shadow
    IF v_tf = 7 THEN
      PERFORM fixture.board(v_base + 10, 10, v_tf, '30 minutes', true, 20, 20, 0, true);
    ELSE
      PERFORM fixture.board(v_base + 10, 10, v_tf, '1 hour', true, 20, 20);
    END IF;
  END LOOP;
END
$boards$;

-- trader_stats: board-attested (alpha, gate_cfd), profile-attested (beta),
-- unattested (gamma), and the derived 7D board's entry evidence (iota).
INSERT INTO arena.trader_stats
  (trader_id, timeframe, roi, pnl, win_rate, mdd, sharpe, copier_count, total_positions, extras,
   evidence_raw_object_id, evidence_source_run_id, evidence_metrics)
SELECT entry.trader_id, snapshot.timeframe, 12.5, 300, 61, 18.25, 1.4, 25, 90,
       CASE WHEN entry.rank % 4 = 0 THEN '{"win_rate_basis": "profitable_days", "sortino": 2.1}'::jsonb
            ELSE '{"calmar": 0.7}'::jsonb END,
       snapshot.raw_object_id, 'run-' || snapshot.id,
       CASE WHEN entry.rank % 2 = 0 THEN '{roi,pnl,win_rate,mdd,sharpe,copier_count}'::text[]
            ELSE '{mdd}'::text[] END
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.leaderboard_entries AS entry ON entry.snapshot_id = snapshot.id
 WHERE snapshot.source_id IN (1, 12) AND snapshot.count_check_passed;
INSERT INTO arena.profile_acquisition_attempts
SELECT entry.trader_id * 10 + snapshot.timeframe / 7, 3, entry.trader_id, snapshot.timeframe,
       pg_catalog.now() - interval '3 hours'
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.leaderboard_entries AS entry ON entry.snapshot_id = snapshot.id
 WHERE snapshot.source_id = 3 AND entry.rank % 5 = 0;
INSERT INTO arena.profile_acquisition_outcomes (attempt_seq, terminal_state)
SELECT attempt_seq, 'complete' FROM arena.profile_acquisition_attempts;
INSERT INTO arena.trader_stats
  (trader_id, timeframe, roi, pnl, mdd, total_positions, profile_evidence_metrics, profile_evidence_attempt_seq)
SELECT entry.trader_id, snapshot.timeframe, 5, 50, 9.5, 12,
       CASE WHEN entry.rank % 5 = 0 THEN '{mdd,total_positions}'::text[] END,
       CASE WHEN entry.rank % 5 = 0 THEN entry.trader_id * 10 + snapshot.timeframe / 7 END
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.leaderboard_entries AS entry ON entry.snapshot_id = snapshot.id
 WHERE snapshot.source_id = 3 AND entry.rank IS NOT NULL;
INSERT INTO arena.trader_stats (trader_id, timeframe, roi, pnl, win_rate, mdd)
SELECT entry.trader_id, snapshot.timeframe, 1, 2, 3, 4
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.leaderboard_entries AS entry ON entry.snapshot_id = snapshot.id
 WHERE snapshot.source_id = 4 AND snapshot.count_check_passed;
INSERT INTO arena.derived_leaderboard_evidence VALUES (7010);
INSERT INTO arena.profile_acquisition_attempts
SELECT 9000000 + n, 10, 1000000 + n, 7, pg_catalog.now() - interval '2 hours'
  FROM pg_catalog.generate_series(1, 20) AS n WHERE n % 2 = 1;
INSERT INTO arena.profile_acquisition_outcomes
SELECT attempt.attempt_seq, 'complete', '{roi,pnl}',
       pg_catalog.jsonb_build_object('metrics', pg_catalog.jsonb_build_object(
         'roi', pg_catalog.jsonb_build_object('value', entry.headline_roi),
         'pnl', pg_catalog.jsonb_build_object('value', entry.headline_pnl)))
  FROM arena.profile_acquisition_attempts AS attempt
  JOIN arena.leaderboard_entries AS entry
    ON entry.snapshot_id = 7010 AND entry.trader_id = attempt.trader_id
 WHERE attempt.attempt_seq >= 9000000;
INSERT INTO arena.derived_leaderboard_entry_evidence
SELECT 7010, attempt.trader_id, '{roi,pnl}', attempt.attempt_seq
  FROM arena.profile_acquisition_attempts AS attempt WHERE attempt.attempt_seq >= 9000000;
ANALYZE arena.leaderboard_entries, arena.leaderboard_snapshots, arena.traders, arena.trader_stats;
SQL

# --- the bodies in force before this migration -------------------------------
{
  echo "SET search_path = pg_catalog, pg_temp;"
  statement_of "$ROWS5_MIGRATION" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_json(' '$function$;'
  echo "ALTER FUNCTION arena.publication_score_rows_json(text, int, int) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION arena.publication_score_rows_json(text, int, int) FROM PUBLIC, anon, authenticated, service_role;"
} >"$TMP_ROOT/rows5.sql"
psql_as postgres -q -f "$TMP_ROOT/rows5.sql" >/dev/null
psql_as postgres -q -f "$ROWS6_MIGRATION" >/dev/null
assert_equal "the fixture holds publication score rows @6 (20261129122803)" "$ROWS6_SHA" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')"
{
  statement_of "$BUNDLE_MIGRATION" 'CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_json(' '$function$;'
  echo "REVOKE ALL ON FUNCTION public.arena_score_inputs_publish_bundle_json(text, int, int) FROM PUBLIC, anon, authenticated;"
  echo "GRANT EXECUTE ON FUNCTION public.arena_score_inputs_publish_bundle_json(text, int, int) TO service_role;"
} >"$TMP_ROOT/bundle.sql"
psql_as postgres -q -f "$TMP_ROOT/bundle.sql" >/dev/null
psql_as postgres -q -f "$COLUMNAR_MIGRATION" >/dev/null
BUNDLE_OLD_SHA="$(prosrc_sha 'public.arena_score_inputs_publish_bundle_json(text,integer,integer)')"
COLUMNAR_OLD_SHA="$(prosrc_sha 'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)')"
grep -q "$BUNDLE_OLD_SHA" "$NEW_MIGRATION"
grep -q "$COLUMNAR_OLD_SHA" "$NEW_MIGRATION"
echo "ok: the migration pins the 20261122154211 and 20261127103322 bodies ($BUNDLE_OLD_SHA, $COLUMNAR_OLD_SHA)"

# Every output of the three 3-argument functions, by window and limit.
capture_outputs() {
  psql_as postgres -q -c "DROP TABLE IF EXISTS fixture.$1" -c "
    CREATE TABLE fixture.$1 AS
    SELECT w AS window_id, l AS rank_limit,
           arena.publication_score_rows_json(w, l, 48) AS score_rows,
           public.arena_score_inputs_publish_bundle_json(w, l, 48) AS bundle,
           public.arena_score_inputs_publish_bundle_columnar_json(w, l, 48) AS columnar,
           public.arena_score_inputs_publish_bundle_json(w, l, 48)::text AS bundle_text,
           public.arena_score_inputs_publish_bundle_columnar_json(w, l, 48)::text AS columnar_text
      FROM unnest(ARRAY['7D', '30D', '90D']) AS w, unnest(ARRAY[50, 1000, 3000]) AS l" >/dev/null
}
outputs_equal() {
  scalar "SELECT count(*) = 9 AND bool_and(a.score_rows = b.score_rows AND a.bundle = b.bundle
                                         AND a.columnar = b.columnar AND a.bundle_text = b.bundle_text
                                         AND a.columnar_text = b.columnar_text)
            FROM fixture.$1 AS a JOIN fixture.$2 AS b USING (window_id, rank_limit)"
}
capture_outputs before
assert_equal "the fixture exercises every evidence status and both kinds of rows" \
  "4678|true|true|true|true|true|true" \
  "$(scalar "SELECT (SELECT jsonb_array_length(score_rows) FROM fixture.before WHERE window_id = '90D' AND rank_limit = 3000)
            || '|' || (SELECT bool_or(b->>'evidence_status' = 'latest_attempt_failed') FROM fixture.before, jsonb_array_elements(bundle->'physicalBoards') b)
            || '|' || (SELECT bool_or(b->>'evidence_status' = 'missing') FROM fixture.before, jsonb_array_elements(bundle->'physicalBoards') b)
            || '|' || (SELECT bool_or(b->>'evidence_status' = 'stale') FROM fixture.before, jsonb_array_elements(bundle->'physicalBoards') b)
            || '|' || (SELECT bool_or(b->>'evidence_status' = 'entry_count_mismatch') FROM fixture.before, jsonb_array_elements(bundle->'physicalBoards') b)
            || '|' || (SELECT bool_or(r->'board_rank' = 'null') FROM fixture.before, jsonb_array_elements(score_rows) r)
            || '|' || (SELECT bool_or(r->>'platform' = 'lambda') FROM fixture.before, jsonb_array_elements(score_rows) r WHERE window_id = '7D')")"

GATE_CATALOG_SQL="SELECT (SELECT count(*) FROM pg_trigger) || '|' ||
       (SELECT string_agg(a.attrelid::regclass || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ','
                          ORDER BY a.attrelid::regclass::text, a.attnum)
          FROM pg_attribute a
         WHERE a.attrelid IN ('arena.sources'::regclass, 'arena.leaderboard_snapshots'::regclass)
           AND a.attnum > 0 AND NOT a.attisdropped)"
GATE_BEFORE="$(scalar "$GATE_CATALOG_SQL")"

# --- apply ---------------------------------------------------------------------
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
echo "ok: 20261130113729 applies as a non-superuser owner"
assert_equal "no trigger is added; the gate-pinned catalog is unchanged" "$GATE_BEFORE" \
  "$(scalar "$GATE_CATALOG_SQL")"

capture_outputs after
assert_equal "same: the three 3-argument functions return exactly what they returned before (9 window x limit cases)" \
  "t" "$(outputs_equal before after)"

# --- segments --------------------------------------------------------------------
# Every platform of the plan read separately (the large board in three rank
# windows), concatenated in plan order, inside one REPEATABLE READ transaction.
psql_as postgres -q <<'SQL'
CREATE FUNCTION fixture.segmented(p_window text, p_limit int) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_plan jsonb := public.arena_score_inputs_publish_bundle_segment_plan_json(p_window);
  v_platform text;
  v_rows jsonb := '[]';
  v_boards jsonb := '[]';
  v_part jsonb;
  v_windows int[][] := ARRAY[[NULL, 700], [700, 1400], [1400, NULL]];
  i int;
BEGIN
  FOR v_platform IN SELECT p->>'platform' FROM jsonb_array_elements(v_plan->'platforms') WITH ORDINALITY AS e(p, o) ORDER BY o LOOP
    IF v_platform = 'beta' THEN
      FOR i IN 1..3 LOOP
        v_part := public.arena_score_inputs_publish_bundle_segment_json(
          p_window, p_limit, 48, ARRAY[v_platform], NULL, v_windows[i][1], v_windows[i][2]);
        v_rows := v_rows || (v_part->'scoreRows');
        v_boards := v_boards || (v_part->'physicalBoards');
      END LOOP;
    ELSE
      v_part := public.arena_score_inputs_publish_bundle_segment_json(
        p_window, p_limit, 48, ARRAY[v_platform], NULL, NULL, NULL);
      v_rows := v_rows || (v_part->'scoreRows');
      v_boards := v_boards || (v_part->'physicalBoards');
    END IF;
  END LOOP;
  v_part := public.arena_score_inputs_publish_bundle_segment_json(
    p_window, p_limit, 48, NULL,
    ARRAY(SELECT p->>'platform' FROM jsonb_array_elements(v_plan->'platforms') AS p), NULL, NULL);
  RETURN jsonb_build_object('scoreRows', v_rows, 'physicalBoards', v_boards, 'remainder', v_part,
                            'platforms', v_plan->'platforms');
END
$$;
CREATE TABLE fixture.segmented_out (window_id text, rank_limit int, merged jsonb, whole jsonb);
SQL
psql_as postgres -q <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
INSERT INTO fixture.segmented_out
SELECT w, l, fixture.segmented(w, l), public.arena_score_inputs_publish_bundle_json(w, l, 48)
  FROM unnest(ARRAY['7D', '30D', '90D']) AS w, unnest(ARRAY[50, 1000, 3000]) AS l;
COMMIT;
SQL
assert_equal "segments: concatenated score rows equal the one-call rows, in order (9 cases)" "9" \
  "$(scalar "SELECT count(*) FILTER (WHERE merged->'scoreRows' = whole->'scoreRows') FROM fixture.segmented_out")"
assert_equal "segments: the physical boards are exactly the one-call boards, each once (9 cases)" "9" \
  "$(scalar "SELECT count(*) FILTER (WHERE
             (SELECT jsonb_agg(b ORDER BY b->>'registry_slug') FROM jsonb_array_elements(merged->'physicalBoards') b)
             IS NOT DISTINCT FROM
             (SELECT jsonb_agg(b ORDER BY b->>'registry_slug') FROM jsonb_array_elements(whole->'physicalBoards') b))
             FROM fixture.segmented_out")"
assert_equal "segments: the remainder (every planned platform excluded) is empty (9 cases)" "9" \
  "$(scalar "SELECT count(*) FILTER (WHERE merged->'remainder' = '{\"scoreRows\": [], \"physicalBoards\": []}')
               FROM fixture.segmented_out")"
assert_equal "segments: the large board's later windows carry rows but no boards; rows without a rank come last" \
  "true|true" \
  "$(scalar "BEGIN ISOLATION LEVEL REPEATABLE READ;
             SELECT (jsonb_array_length(s->'scoreRows') = 700 AND s->'physicalBoards' = '[]') || '|' ||
                    ((SELECT r->'board_rank' FROM jsonb_array_elements(t->'scoreRows') WITH ORDINALITY e(r, o) ORDER BY o DESC LIMIT 1) = 'null')
               FROM (SELECT public.arena_score_inputs_publish_bundle_segment_json('90D', 3000, 48, '{beta}', NULL, 700, 1400) AS s,
                            public.arena_score_inputs_publish_bundle_segment_json('90D', 3000, 48, '{beta}', NULL, 1400, NULL) AS t) x;
             COMMIT;" | tail -1)"
assert_equal "plan: platforms in the bundle's row order with their latest passed board counts" \
  "alpha:[400, 300]|beta:[2603]|bitget_bots_futures:[5]|delta:[]|epsilon:[40]|eta:[30]|gamma:[50]|gate_cfd:[1200]|gateio:[80]|iota:[20]|lambda:[10]|mu:[18]|null:[5]" \
  "$(scalar "SELECT string_agg(p->>'platform' || ':' || (p->'boardCounts')::text, '|' ORDER BY o)
               FROM jsonb_array_elements(public.arena_score_inputs_publish_bundle_segment_plan_json('90D')->'platforms') WITH ORDINALITY AS e(p, o)")"
assert_equal "segments: the columnar segment decodes to the object segment" "t" \
  "$(scalar "BEGIN ISOLATION LEVEL REPEATABLE READ;
             WITH s AS (SELECT public.arena_score_inputs_publish_bundle_segment_json('30D', 1000, 48, '{alpha,beta}', NULL, NULL, NULL) AS o,
                               public.arena_score_inputs_publish_bundle_segment_columnar_json('30D', 1000, 48, '{alpha,beta}', NULL, NULL, NULL) AS c)
             SELECT (SELECT jsonb_agg((SELECT jsonb_object_agg(col.name, v.value->((col.pos - 1)::int))
                                         FROM jsonb_array_elements_text(c->'scoreRowColumns') WITH ORDINALITY AS col(name, pos))
                                      ORDER BY v.ord)
                       FROM jsonb_array_elements(c->'scoreRowValues') WITH ORDINALITY AS v(value, ord)) = o->'scoreRows'
                    AND c->'physicalBoards' = o->'physicalBoards'
               FROM s;
             COMMIT;" | tail -1)"

# --- refuse ----------------------------------------------------------------------
expect_sql_failure "refuse: a partial read in READ COMMITTED" "REPEATABLE READ" \
  "SELECT public.arena_score_inputs_publish_bundle_segment_columnar_json('90D', 1000, 48, '{alpha}', NULL, NULL, NULL)"
expect_sql_failure "refuse: a remainder-only read in READ COMMITTED" "REPEATABLE READ" \
  "SELECT public.arena_score_inputs_publish_bundle_segment_json('90D', 1000, 48, NULL, '{alpha}', NULL, NULL)"
expect_sql_failure "refuse: a NULL platform" "must not contain NULL" \
  "BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT public.arena_score_inputs_publish_bundle_segment_json('90D', 1000, 48, ARRAY['alpha', NULL], NULL, NULL, NULL); COMMIT;"
expect_sql_failure "refuse: an empty rank window" "rank window is empty" \
  "BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT public.arena_score_inputs_publish_bundle_segment_json('90D', 1000, 48, '{beta}', NULL, 700, 700); COMMIT;"
expect_sql_failure "refuse: an invalid window in the plan" "invalid score-input publish window" \
  "SELECT public.arena_score_inputs_publish_bundle_segment_plan_json('1Y')"
assert_equal "the full read still works in READ COMMITTED; the plan reports the isolation level" \
  "true|read committed|off" \
  "$(scalar "SELECT (public.arena_score_inputs_publish_bundle_segment_columnar_json('90D', 1000, 48, NULL, NULL, NULL, NULL)
                     = public.arena_score_inputs_publish_bundle_columnar_json('90D', 1000, 48)) || '|' ||
                    (public.arena_score_inputs_publish_bundle_segment_plan_json('90D')->>'transactionIsolation') || '|' ||
                    (public.arena_score_inputs_publish_bundle_segment_plan_json('90D')->>'transactionReadOnly')")"

# --- acl -------------------------------------------------------------------------
acl_line() {
  scalar "SELECT string_agg(sig || ':' || has_function_privilege('anon', sig, 'EXECUTE') || has_function_privilege('authenticated', sig, 'EXECUTE')
                            || has_function_privilege('service_role', sig, 'EXECUTE') || ':' || pg_get_userbyid(p.proowner) || ':' || p.prosecdef
                            || ':' || array_to_string(p.proconfig, ';'), ' ' ORDER BY sig)
            FROM unnest(ARRAY[
              'arena.publication_score_rows_json(text,integer,integer)',
              'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_json(text,integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_plan_json(text)']) AS sig
            JOIN pg_proc p ON p.oid = to_regprocedure(sig)" | sed 's/true/t/g; s/false/f/g'
}
assert_equal "acl: anon/authenticated execute nothing; service_role only the public functions; owner, definer, search_path" \
  "arena.publication_score_rows_json(text,integer,integer):fff:postgres:t:search_path=pg_catalog, pg_temp arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer):fff:postgres:t:search_path=pg_catalog, pg_temp public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer):fft:postgres:t:search_path=pg_catalog, pg_temp public.arena_score_inputs_publish_bundle_json(text,integer,integer):fft:postgres:t:search_path=pg_catalog, pg_temp public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer):fft:postgres:t:search_path=pg_catalog, pg_temp public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer):fft:postgres:t:search_path=pg_catalog, pg_temp public.arena_score_inputs_publish_bundle_segment_plan_json(text):fft:postgres:t:search_path=pg_catalog, pg_temp" \
  "$(acl_line)"
assert_equal "acl: the 3-argument defaults are unchanged" \
  "p_window text, p_per_platform_limit integer DEFAULT 1000, p_max_age_hours integer DEFAULT 48|p_window text, p_per_platform_limit integer DEFAULT 1000, p_max_age_hours integer DEFAULT 48" \
  "$(scalar "SELECT pg_get_function_arguments('public.arena_score_inputs_publish_bundle_json(text,integer,integer)'::regprocedure) || '|' ||
                    pg_get_function_arguments('public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)'::regprocedure)")"

# --- reader: the real TypeScript reader, with concurrent writes --------------------
(cd "$ROOT_DIR" && PGHOST="$SOCKET_DIR" PGPORT="$PORT" npx --no-install tsx "$DRIVER") >"$TMP_ROOT/driver.out"
grep '^ok: ' "$TMP_ROOT/driver.out"
if grep -q '^FAIL' "$TMP_ROOT/driver.out" || ! grep -q '^DRIVER DONE$' "$TMP_ROOT/driver.out"; then
  cat "$TMP_ROOT/driver.out" >&2
  exit 1
fi

# --- replay ------------------------------------------------------------------------
SHAS_SQL="SELECT string_agg(coalesce(encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex'), 'none'), ',' ORDER BY sig)
            FROM unnest(ARRAY[
              'arena.publication_score_rows_json(text,integer,integer)',
              'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_json(text,integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer)',
              'public.arena_score_inputs_publish_bundle_segment_plan_json(text)']) AS sig
            LEFT JOIN pg_proc p ON p.oid = to_regprocedure(sig)"
SHAS_AFTER="$(scalar "$SHAS_SQL")"
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
assert_equal "replay: the migration is a no-op the second time" "$SHAS_AFTER" "$(scalar "$SHAS_SQL")"
psql_as postgres -q -c "CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_json(p_window text, p_per_platform_limit integer DEFAULT 1000, p_max_age_hours integer DEFAULT 48)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
  AS \$f\$ BEGIN RETURN '{}'::jsonb; END; \$f\$" >/dev/null
if output="$(psql_as postgres -q -f "$NEW_MIGRATION" 2>&1)"; then
  echo "replay: a drifted bundle body was not refused" >&2
  exit 1
fi
grep -q "is not the 20261122154211 body" <<<"$output"
echo "ok: replay: a drifted bundle body is refused"
psql_as postgres -q -c "BEGIN; $(statement_of "$NEW_MIGRATION" 'CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_json(' '$function$;') COMMIT;" >/dev/null
assert_equal "replay: the reviewed wrapper is restored for the rollback proof" "$SHAS_AFTER" "$(scalar "$SHAS_SQL")"

# --- rollback ----------------------------------------------------------------------
psql_as postgres -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback: the three previous bodies are back byte for byte; the new functions are gone" \
  "$ROWS6_SHA,none,$BUNDLE_OLD_SHA,none,$COLUMNAR_OLD_SHA,none,none" \
  "$(scalar "SELECT string_agg(coalesce(encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex'), 'none'), ',' ORDER BY o)
               FROM unnest(ARRAY[
                 'arena.publication_score_rows_json(text,integer,integer)',
                 'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_json(text,integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_plan_json(text)']) WITH ORDINALITY AS s(sig, o)
               LEFT JOIN pg_proc p ON p.oid = to_regprocedure(s.sig)")"
# The driver's concurrent writes changed the fixture: compare the restored
# bodies with the migrated ones on the same, current data.
capture_outputs rolled_back
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
capture_outputs reapplied
assert_equal "rollback: the restored bodies return what the migrated ones return (9 cases)" "t" \
  "$(outputs_equal rolled_back reapplied)"
psql_as postgres -q -f "$ROLLBACK" >/dev/null
psql_as postgres -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback: a second run is a no-op" \
  "$ROWS6_SHA,none,$BUNDLE_OLD_SHA,none,$COLUMNAR_OLD_SHA,none,none" \
  "$(scalar "SELECT string_agg(coalesce(encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex'), 'none'), ',' ORDER BY o)
               FROM unnest(ARRAY[
                 'arena.publication_score_rows_json(text,integer,integer)',
                 'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_json(text,integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_columnar_json(text,integer,integer,text[],text[],integer,integer)',
                 'public.arena_score_inputs_publish_bundle_segment_plan_json(text)']) WITH ORDINALITY AS s(sig, o)
               LEFT JOIN pg_proc p ON p.oid = to_regprocedure(s.sig)")"
assert_equal "rollback: the ACL of the restored functions is the reviewed one" \
  "fff|fft|fft" \
  "$(scalar "SELECT string_agg(has_function_privilege('anon', sig, 'EXECUTE')::text || has_function_privilege('authenticated', sig, 'EXECUTE')::text
                            || has_function_privilege('service_role', sig, 'EXECUTE')::text, '|' ORDER BY sig)
               FROM unnest(ARRAY['arena.publication_score_rows_json(text,integer,integer)',
                                 'public.arena_score_inputs_publish_bundle_json(text,integer,integer)',
                                 'public.arena_score_inputs_publish_bundle_columnar_json(text,integer,integer)']) AS sig" | sed 's/true/t/g; s/false/f/g')"
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
assert_equal "rollback: the migration applies again after it" "$SHAS_AFTER" "$(scalar "$SHAS_SQL")"

echo "score-bundle-platform-segments PG17 proof passed"
