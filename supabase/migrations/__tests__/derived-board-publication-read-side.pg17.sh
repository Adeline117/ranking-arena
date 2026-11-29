#!/usr/bin/env bash
# PostgreSQL 17 proof for 20261128214042_derived_board_publication_read_side
# and its rollback (#616, step 3 of 4). Owns an isolated cluster on a private
# socket; never connects to application data.
#
# Like Supabase, the cluster superuser is supabase_admin; every fixture object,
# the migrations and the rollback run as a NOSUPERUSER postgres role. The
# superuser is used only to simulate a purged profile outcome (the ledger's
# append-only trigger and RESTRICT edge make that impossible otherwise) and to
# capture nested plans with auto_explain.
#
# Prerequisites are the real migrations and bodies: the publication evidence
# chain (20261113110430, 20261114193017, 20261116210657), the native trust rule
# (20261115141050's body upgraded by 20261118144144), the score-input pointer
# and profile ledger (20261116205144, 20261116215328), the three profile
# contract registrations, publication_score_rows_json@4 (the exact
# 20261120233328 body) and the derived evidence ledger (20261128211446). The
# fixture tables follow the step-2 proof (derived-leaderboard-evidence.pg17.sh).
#
# Proves:
#   guards   - a drifted trust / record / score-rows body is refused; the
#              migration replays; the native helper is the a2ab3a86 body;
#   gate     - the catalog of arena.leaderboard_snapshots / arena.sources is
#              unchanged (worker startup gate);
#   native   - trust evidence, score rows (7D/30D/90D) and a native seal's
#              evidence row are byte-identical before and after;
#   derived  - a derived board with recorded evidence is trust_bound, seals
#              (evidence @4 with its derived identity) and COMMITs; it is
#              untrusted when its evidence is missing, its cohort snapshot is
#              pruned or purged, its own snapshot is purged, a profile outcome
#              is purged, an entry is missing or extra, or a headline changed;
#   rows@5   - proven derived headlines are used; unproven ones (changed,
#              purged or stale capture, no evidence) are NULL (no trader_stats
#              fallback) and named in unevidenced_metrics; the row is kept;
#   cost     - trust evidence on a 300-row derived board with a 300-row cohort
#              (plan printed);
#   rollback - restores the three previous bodies (sha), drops the helper and
#              column, is a no-op on a second run, the migration applies again;
#              refused while a seal names a derived board.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROLLBACKS="$ROOT_DIR/scripts/maintenance/rollbacks"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
EVIDENCE_BINDING=20261113110430_rank_publication_source_evidence_binding.sql
EVIDENCE_REQUIRED=20261114193017_rank_publication_requires_attempt_bound_evidence.sql
EVIDENCE_DIGEST=20261116210657_rank_publication_evidence_score_input_digest.sql
TRUST_PREVIOUS=20261115141050_leaderboard_exhaustion_completeness_evidence.sql
TRUST=20261118144144_rank_publication_trust_requires_run.sql
STEP2A=20261116205144_trader_stats_score_input_evidence_pointer.sql
LEDGER=20261116215328_profile_acquisition_evidence_ledger.sql
REGISTER_FIRST=20261117015119_register_profile_capture_contracts.sql
REGISTER_BLOFIN_SPOT=20261120235710_register_blofin_spot_profile_capture_contract.sql
REGISTER_BTCC_OKX=20261128180606_register_btcc_okx_profile_capture_contracts.sql
SCORE_ROWS=20261120233328_publication_score_rows_board_attested_freshness.sql
DERIVED_LEDGER=20261128211446_derived_leaderboard_evidence_ledger.sql
MIGRATION=20261128214042_derived_board_publication_read_side.sql
ROLLBACK=20261128214042_derived_board_publication_read_side.rollback.sql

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

TMP_ROOT="$(mktemp -d /tmp/derived-board-read-side-pg17.XXXXXX)"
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
    -d "${ADMIN_DB:-postgres}" "$@"
}
scalar() { psql_in "$1" -Atc "$2"; }
# Last output line of a script run as postgres (for BEGIN ... ROLLBACK probes).
last_line() { psql_in "$1" -At <<<"$2" | tail -1; }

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
prosrc_sha() {
  scalar "$1" "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex')
    FROM pg_proc WHERE oid = to_regprocedure('$2')"
}
extract_function() {
  # file, function name (regex-escaped)
  sed -n "/^CREATE OR REPLACE FUNCTION $2(/,/^\\\$function\\\$;/p" "$MIGRATIONS/$1"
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
# Fixture relations (the step-2 proof's, plus the serving / publication
# substrate the evidence chain reads).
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
  currency text NOT NULL DEFAULT 'USDT',
  timeframes_native int[] NOT NULL DEFAULT '{7,30,90}',
  timeframes_derived int[] NOT NULL DEFAULT '{}',
  deep_profile_topn int NOT NULL DEFAULT 300,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  trader_kind text,
  nickname text,
  avatar_url_mirror text,
  avatar_url_origin text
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

-- Seal receipts and the serving substrate 20261113110430 reads.
CREATE TABLE arena.leaderboard_rank_publications (
  id uuid PRIMARY KEY,
  season_id text NOT NULL,
  proofs jsonb NOT NULL,
  UNIQUE (id, season_id)
);
CREATE TABLE arena.public_ranked_leaderboard_serving_heads (
  season_id text PRIMARY KEY, score_cohort_id uuid NOT NULL
);
CREATE TABLE arena.public_ranked_leaderboard_serving_sources (
  season_id text NOT NULL, score_cohort_id uuid NOT NULL, source text NOT NULL,
  source_as_of timestamptz NOT NULL
);
CREATE FUNCTION arena.public_ranked_leaderboard_serving_seasons(p_at timestamptz)
RETURNS TABLE (season_id text) LANGUAGE sql STABLE AS $$ SELECT NULL::text WHERE false $$;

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
  (34, 'okx_futures', 'okx', 'active', 'futures', '{90}', '{7,30}', 300),
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', 300);
INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind, nickname)
SELECT id, source_id, key, 'human', 'n-' || key
FROM (VALUES
  (101, 1, 'BN-1'), (102, 1, 'BN-2'), (103, 1, 'BN-3'),
  (3401, 34, 'OKX-1'), (3402, 34, 'OKX-2'), (3403, 34, 'OKX-3')
) AS trader(id, source_id, key);
-- 300 okx_spot traders for the cost fixture.
INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind)
SELECT 350000 + n, 35, 'OKXS-' || n, 'human' FROM generate_series(1, 300) AS n;
CREATE SEQUENCE public.raw_ids START 9001;
SQL

# The publication evidence chain (record @1 -> @2 -> @3, the COMMIT fence),
# then the reviewed native trust bodies.
for migration in "$EVIDENCE_BINDING" "$EVIDENCE_REQUIRED" "$EVIDENCE_DIGEST"; do
  psql_db -f "$MIGRATIONS/$migration" >/dev/null
done
{
  echo "SET search_path = pg_catalog, pg_temp;"
  extract_function "$TRUST_PREVIOUS" 'public.rank_publication_trust_evidence'
  echo "ALTER FUNCTION public.rank_publication_trust_evidence(bigint[]) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION public.rank_publication_trust_evidence(bigint[]) FROM PUBLIC, anon, authenticated, service_role;"
  echo "GRANT EXECUTE ON FUNCTION public.rank_publication_trust_evidence(bigint[]) TO service_role;"
} | psql_db
psql_db -f "$MIGRATIONS/$TRUST" >/dev/null
for migration in "$STEP2A" "$LEDGER" "$REGISTER_FIRST" "$REGISTER_BLOFIN_SPOT" "$REGISTER_BTCC_OKX"; do
  psql_db -f "$MIGRATIONS/$migration" >/dev/null
done
# publication_score_rows_json@4, exactly as 20261120233328 installs it.
{
  echo "SET search_path = pg_catalog, pg_temp;"
  extract_function "$SCORE_ROWS" 'arena.publication_score_rows_json'
  echo "ALTER FUNCTION arena.publication_score_rows_json(text, int, int) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION arena.publication_score_rows_json(text, int, int) FROM PUBLIC, anon, authenticated, service_role;"
} | psql_db
psql_db -f "$MIGRATIONS/$DERIVED_LEDGER" >/dev/null

TRUST_BEFORE_SHA=a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5
RECORD_BEFORE_SHA=a30a9702f61f60f206f441ba62379ae1701a45d3673219684e5c8606bcaf5c40
ROWS_BEFORE_SHA=d7fc97d626c831e0eb3d3a1e5adf9354d37d89bfbcad300b9e147de9ea865b18
expect_equal 'the fixture holds the reviewed bodies (trust | record@3 | rows@4)' \
  "$TRUST_BEFORE_SHA|$RECORD_BEFORE_SHA|$ROWS_BEFORE_SHA" \
  "$(prosrc_sha postgres 'public.rank_publication_trust_evidence(bigint[])')|$(prosrc_sha postgres 'public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)')|$(prosrc_sha postgres 'arena.publication_score_rows_json(text,integer,integer)')"

# ---------------------------------------------------------------------------
# Boards and captures.
#   Native (RAW, complete attempt-bound outcome, metric-trust run):
#     1001 okx_futures 90D  3401, 3402, 3403        cohort of 2001
#     1101 / 1102 / 1103 binance_futures 7D / 30D / 90D  101, 102, 103
#     1201 okx_spot 90D, 300 entries                 cohort of 2201 (cost)
#   Derived (is_derived, raw_object_id NULL), scraped after the captures:
#     2001 okx_futures 7D   3401 roi 50 pnl 1000, 3402 roi 20 pnl 300  (evidence)
#     2201 okx_spot 7D, 300 entries                                    (evidence)
# ---------------------------------------------------------------------------
psql_db <<'SQL'
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
VALUES
  (1001, 34, 90, now() - interval '1 hour', 3, true, false, 5001),
  (1101, 1, 7, now() - interval '30 minutes', 3, true, false, 5101),
  (1102, 1, 30, now() - interval '30 minutes', 3, true, false, 5102),
  (1103, 1, 90, now() - interval '30 minutes', 3, true, false, 5103),
  (1201, 35, 90, now() - interval '1 hour', 300, true, false, 5201);
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl, headline_win_rate)
SELECT snapshot.scraped_at, snapshot.id, entry.trader_id, snapshot.timeframe, entry.rank,
       entry.roi, entry.pnl, entry.win_rate
FROM arena.leaderboard_snapshots AS snapshot
JOIN (VALUES
  (1001, 3401, 1, 300::numeric, 9000::numeric, NULL::numeric),
  (1001, 3402, 2, 200, 8000, NULL),
  (1001, 3403, 3, 100, 7000, NULL),
  (1101, 101, 1, 120, 5000, 61),
  (1101, 102, 2, 80, 2500, NULL),
  (1101, 103, 3, -5, NULL, 40),
  (1102, 101, 1, 220, 9000, 62),
  (1102, 102, 2, 15000, 100, NULL),
  (1102, 103, 3, 10, 50, 30),
  (1103, 101, 1, 320, 19000, 63),
  (1103, 102, 2, 90, 1000, 55),
  (1103, 103, 3, 1, 1, 1)
) AS entry(snapshot_id, trader_id, rank, roi, pnl, win_rate) ON entry.snapshot_id = snapshot.id;
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, snapshot.id, 350000 + n, 90, n, 1000 - n, 50000 - n
FROM arena.leaderboard_snapshots AS snapshot, generate_series(1, 300) AS n
WHERE snapshot.id = 1201;

INSERT INTO arena.leaderboard_acquisition_attempts VALUES
  (1, 34, 90, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (11, 1, 7, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (12, 1, 30, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (13, 1, 90, 'arena.ingest.leaderboard-acquisition-manifest@4'),
  (21, 35, 90, 'arena.ingest.leaderboard-acquisition-manifest@4');
INSERT INTO arena.leaderboard_acquisition_outcomes VALUES
  (1, 'complete', 'run-1', 6001, 5001),
  (11, 'complete', '00000000000000000000000000000000000000000000000000000000000000b7', 6101, 5101),
  (12, 'complete', '0000000000000000000000000000000000000000000000000000000000000b30', 6102, 5102),
  (13, 'complete', '0000000000000000000000000000000000000000000000000000000000000b90', 6103, 5103),
  (21, 'complete', 'run-s90', 6201, 5201);
INSERT INTO arena.metric_trust_runs VALUES
  ('run-1', 1001), ('00000000000000000000000000000000000000000000000000000000000000b7', 1101), ('0000000000000000000000000000000000000000000000000000000000000b30', 1102), ('0000000000000000000000000000000000000000000000000000000000000b90', 1103), ('run-s90', 1201);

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
  ('b', public.capture(34, 3402, 7, 20, 300));
INSERT INTO public.seq
SELECT 's' || n, public.capture(35, 350000 + n, 7, 500 - n, 20000 - n)
FROM generate_series(1, 300) AS n;

-- Derived boards, scraped after the captures finished.
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
VALUES
  (2001, 34, 7, clock_timestamp() + interval '1 minute', 2, true, true, NULL),
  (2201, 35, 7, clock_timestamp() + interval '1 minute', 300, true, true, NULL);
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, 2001, entry.trader_id, 7, entry.rank, entry.roi, entry.pnl
FROM arena.leaderboard_snapshots AS snapshot
JOIN (VALUES (3401, 1, 50::numeric, 1000::numeric), (3402, 2, 20, 300))
  AS entry(trader_id, rank, roi, pnl) ON true
WHERE snapshot.id = 2001;
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, 2201, 350000 + n, 7, n, 500 - n, 20000 - n
FROM arena.leaderboard_snapshots AS snapshot, generate_series(1, 300) AS n
WHERE snapshot.id = 2201;

-- trader_stats: board-attested values on the native 7D board, an unattested
-- sharpe, and (okx 3401 7D) a profile-attested roi / pnl that @5 must not use
-- as a fallback for a derived headline.
INSERT INTO arena.trader_stats
  (trader_id, timeframe, as_of, roi, pnl, win_rate, mdd, sharpe, copier_count,
   evidence_raw_object_id, evidence_source_run_id, evidence_metrics)
VALUES
  (101, 7, now() - interval '30 days', 120, 5000, 61, 12, 1.5, 7, 5101, '00000000000000000000000000000000000000000000000000000000000000b7', '{mdd,copier_count}'),
  (102, 7, now(), 80, 2500, 44, 3, 2.5, NULL, 5101, '00000000000000000000000000000000000000000000000000000000000000b7', '{win_rate}'),
  (103, 7, now(), -5, 77, 40, NULL, 0.5, NULL, NULL, NULL, NULL),
  (101, 90, now(), 320, 19000, 63, 22, NULL, NULL, 5103, '0000000000000000000000000000000000000000000000000000000000000b90', '{mdd}');
INSERT INTO arena.trader_stats
  (trader_id, timeframe, as_of, roi, pnl, profile_evidence_attempt_seq, profile_evidence_metrics)
SELECT 3401, 7, now(), 50, 1000, attempt_seq, '{pnl,roi}' FROM public.seq WHERE name = 'a';
SQL
expect_equal 'okx 3401 7D trader_stats is profile-attested (fallback bait)' '{pnl,roi}' \
  "$(scalar postgres "SELECT profile_evidence_metrics FROM arena.trader_stats WHERE trader_id = 3401")"

A="$(scalar postgres "SELECT attempt_seq FROM public.seq WHERE name = 'a'")"
B="$(scalar postgres "SELECT attempt_seq FROM public.seq WHERE name = 'b'")"

# Step-2 evidence, recorded through its RPC as service_role.
psql_db -At >/dev/null <<SQL
SET ROLE service_role;
SELECT * FROM arena.record_derived_leaderboard_evidence(2001,
  'arena.ingest.derived-leaderboard-evidence@1', ARRAY[1001]::bigint[], 'roi',
  '[{"trader_id":3401,"profile_attempt_seq":$A,"metrics":["pnl","roi"]},
    {"trader_id":3402,"profile_attempt_seq":$B,"metrics":["pnl","roi"]}]'::jsonb);
SQL
psql_db -At >/dev/null <<'SQL'
SET ROLE postgres;
SELECT * FROM arena.record_derived_leaderboard_evidence(2201,
  'arena.ingest.derived-leaderboard-evidence@1', ARRAY[1201]::bigint[], 'roi',
  (SELECT jsonb_agg(jsonb_build_object('trader_id', 350000 + n,
     'profile_attempt_seq', (SELECT attempt_seq FROM public.seq WHERE name = 's' || n),
     'metrics', '["pnl","roi"]'::jsonb))
   FROM generate_series(1, 300) AS n));
SQL
expect_equal 'step-2 evidence recorded for both derived boards' '2|302' \
  "$(scalar postgres "SELECT (SELECT count(*) FROM arena.derived_leaderboard_evidence) || '|'
     || (SELECT count(*) FROM arena.derived_leaderboard_entry_evidence)")"

# ---------------------------------------------------------------------------
# Golden captures before the migration.
# ---------------------------------------------------------------------------
NATIVE_IDS='ARRAY[1001,1101,1102,1103,1201,424242]::bigint[]'
ALL_IDS='ARRAY[1001,1101,1102,1103,1201,2001,2201,424242]::bigint[]'
trust_rows() {
  scalar "$1" "SELECT string_agg(format('%s:%s:%s:%s:%s', snapshot_id, trust_bound, raw_object_id,
       source_run_id, manifest_raw_object_id), ',' ORDER BY snapshot_id)
     FROM public.rank_publication_trust_evidence($2)"
}
score_rows_native() {
  scalar "$1" "SELECT coalesce(jsonb_agg(row ORDER BY ordinality), '[]')::text
     FROM jsonb_array_elements(arena.publication_score_rows_json('$2', 1000, 48))
       WITH ORDINALITY AS r(row, ordinality)
     WHERE row->>'platform' NOT IN ('okx_futures', 'okx_spot')"
}
NATIVE_SEAL_ID='aaaaaaaa-0000-4000-8000-000000000001'
native_seal() {
  # One native seal inside a rolled-back transaction: the evidence row (without
  # the cohort id / time and the new column) and the result minus its contract.
  last_line "$1" "BEGIN;
INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
VALUES ('$NATIVE_SEAL_ID', '7D', '[{\"source\":\"binance_futures\"}]');
CREATE TEMP TABLE result ON COMMIT DROP AS
SELECT public.record_leaderboard_rank_publication_evidence('7D', '$NATIVE_SEAL_ID',
  '[{\"source\":\"binance_futures\",\"snapshot_ids\":[1101],\"score_input_sha256\":\"$(printf 'a%.0s' {1..64})\"}]'::jsonb)
  AS value;
SELECT concat_ws('|', evidence.season_id, evidence.source, evidence.evidence_grade,
         evidence.snapshot_ids, evidence.raw_object_ids, evidence.source_run_ids,
         evidence.manifest_raw_object_ids, evidence.score_input_sha256,
         (SELECT value - 'contract' FROM result))
FROM arena.leaderboard_rank_publication_source_evidence AS evidence
WHERE evidence.score_cohort_id = '$NATIVE_SEAL_ID';
ROLLBACK;"
}

TRUST_NATIVE_BEFORE="$(trust_rows postgres "$NATIVE_IDS")"
expect_equal 'before: native boards trusted, derived boards not (the isolation #616 removes)' \
  '1001:t:5001:run-1:6001,1101:t:5101:00000000000000000000000000000000000000000000000000000000000000b7:6101,1102:t:5102:0000000000000000000000000000000000000000000000000000000000000b30:6102,1103:t:5103:0000000000000000000000000000000000000000000000000000000000000b90:6103,1201:t:5201:run-s90:6201,2001:f:::,2201:f:::,424242:f:::' \
  "$(trust_rows postgres "$ALL_IDS")"
ROWS_7_BEFORE="$(score_rows_native postgres 7D)"
ROWS_30_BEFORE="$(score_rows_native postgres 30D)"
ROWS_90_BEFORE="$(score_rows_native postgres 90D)"
SEAL_BEFORE="$(native_seal postgres)"
expect_equal 'before: the native golden fixture is not empty' 't|t|t|t' \
  "$([[ "$ROWS_7_BEFORE" == *BN-3* ]] && echo t)|$([[ "$ROWS_30_BEFORE" == *BN-2* ]] && echo t)|$([[ "$ROWS_90_BEFORE" == *max_drawdown\":\ 22* ]] && echo t)|$([[ "$SEAL_BEFORE" == 7D\|binance_futures\|attempt_bound\|\{1101\}\|\{5101\}\|\{00000000000000000000000000000000000000000000000000000000000000b7\}\|\{6101\}* ]] && echo t)"
expect_failure_in postgres 'before: a derived board cannot be sealed' 'has 0 of 1 boards bound' \
  "BEGIN;
   INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
   VALUES ('bbbbbbbb-0000-4000-8000-000000000001', '7D', '[{\"source\":\"okx_futures\"}]');
   SELECT public.record_leaderboard_rank_publication_evidence('7D', 'bbbbbbbb-0000-4000-8000-000000000001',
     '[{\"source\":\"okx_futures\",\"snapshot_ids\":[2001],\"score_input_sha256\":\"$(printf 'b%.0s' {1..64})\"}]'::jsonb);
   COMMIT;"
okx_rows() {
  scalar "$1" "SELECT string_agg(format('%s:%s:%s:%s:%s', row->>'trader_key', row->>'roi_pct',
       row->>'pnl_usd', row->>'win_rate', row->'unevidenced_metrics'), ',' ORDER BY ordinality)
     FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48))
       WITH ORDINALITY AS r(row, ordinality)
     WHERE row->>'platform' = 'okx_futures'"
}
expect_equal 'before: @4 serves the derived headlines without asking for evidence' \
  'OKX-1:50:1000::[],OKX-2:20:300::[]' "$(okx_rows postgres)"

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
      SELECT concat_ws('|', 'column', attrelid::regclass, attname, atttypid::regtype, attnotnull)
      FROM pg_attribute
      WHERE attrelid IN ('arena.leaderboard_snapshots'::regclass, 'arena.sources'::regclass)
        AND attnum > 0 AND NOT attisdropped
    ) AS catalog"
}
PINNED_BEFORE="$(pinned_catalog postgres)"

# Clone the pre-migration database for the guard cases.
psql_in template1 -c 'CREATE DATABASE premigration TEMPLATE postgres'

# ---------------------------------------------------------------------------
# guards: each replaced body is pinned.
# ---------------------------------------------------------------------------
drift_case() {
  local label="$1" pattern="$2" sql="$3"
  psql_in template1 -c "DROP DATABASE IF EXISTS drift" -c "CREATE DATABASE drift TEMPLATE premigration"
  psql_in drift -c "$sql"
  expect_failure_in drift "$label" "$pattern" "\\i $MIGRATIONS/$MIGRATION"
}
drift_case 'a drifted trust body is refused' 'is not the reviewed 20261118144144 body' \
  "CREATE OR REPLACE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint[])
   RETURNS TABLE (snapshot_id bigint, trust_bound boolean, raw_object_id bigint, source_run_id text, manifest_raw_object_id bigint)
   LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
   AS \$f\$ SELECT NULL::bigint, true, NULL::bigint, NULL::text, NULL::bigint WHERE false \$f\$"
drift_case 'a drifted record body is refused' 'is not the reviewed @3 body' \
  "CREATE OR REPLACE FUNCTION public.record_leaderboard_rank_publication_evidence(p_season_id text, p_score_cohort_id uuid, p_source_publications jsonb)
   RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
   AS \$f\$ BEGIN RETURN '{}'::jsonb; END \$f\$"
drift_case 'a drifted score-rows body is refused' 'is not the reviewed @4 body' \
  "CREATE OR REPLACE FUNCTION arena.publication_score_rows_json(p_window text, p_per_platform_limit int, p_max_age_hours int)
   RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
   AS \$f\$ SELECT '[]'::jsonb \$f\$"
drift_case 'a drifted COMMIT fence is refused' 'require_rank_publication_evidence is not the reviewed' \
  "CREATE OR REPLACE FUNCTION arena.require_rank_publication_evidence()
   RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
   AS \$f\$ BEGIN RETURN NULL; END \$f\$"
psql_in template1 -c "DROP DATABASE drift"

# ---------------------------------------------------------------------------
# Apply.
# ---------------------------------------------------------------------------
psql_db -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - the migration applies as a non-superuser'
psql_db -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - the migration replays'
expect_equal 'the pinned snapshot / source catalog is unchanged (gate)' \
  "$PINNED_BEFORE" "$(pinned_catalog postgres)"
expect_equal 'the native helper is the reviewed 20261118144144 body, verbatim' \
  "$TRUST_BEFORE_SHA" "$(prosrc_sha postgres 'arena.rank_publication_native_trust_evidence(bigint[])')"
expect_equal 'the native helper is owner-only' 'f|f|f' "$(scalar postgres "
  SELECT concat_ws('|',
    has_function_privilege('service_role', 'arena.rank_publication_native_trust_evidence(bigint[])', 'EXECUTE'),
    has_function_privilege('anon', 'arena.rank_publication_native_trust_evidence(bigint[])', 'EXECUTE'),
    has_function_privilege('authenticated', 'arena.rank_publication_native_trust_evidence(bigint[])', 'EXECUTE'))")"
TRUST_AFTER_SHA="$(prosrc_sha postgres 'public.rank_publication_trust_evidence(bigint[])')"
RECORD_AFTER_SHA="$(prosrc_sha postgres 'public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)')"
ROWS_AFTER_SHA="$(prosrc_sha postgres 'arena.publication_score_rows_json(text,integer,integer)')"
echo "  trust  $TRUST_BEFORE_SHA -> $TRUST_AFTER_SHA"
echo "  record $RECORD_BEFORE_SHA -> $RECORD_AFTER_SHA"
echo "  rows   $ROWS_BEFORE_SHA -> $ROWS_AFTER_SHA"

# ---------------------------------------------------------------------------
# native: byte-identical.
# ---------------------------------------------------------------------------
expect_equal 'native trust evidence is byte-identical' "$TRUST_NATIVE_BEFORE" \
  "$(trust_rows postgres "$NATIVE_IDS")"
expect_equal 'native score rows 7D are byte-identical' "$ROWS_7_BEFORE" "$(score_rows_native postgres 7D)"
expect_equal 'native score rows 30D are byte-identical' "$ROWS_30_BEFORE" "$(score_rows_native postgres 30D)"
expect_equal 'native score rows 90D are byte-identical' "$ROWS_90_BEFORE" "$(score_rows_native postgres 90D)"
expect_equal 'a native seal records a byte-identical evidence row (@4)' "$SEAL_BEFORE" \
  "$(native_seal postgres)"
expect_equal 'a native seal stores no derived identity' '{}' "$(last_line postgres "BEGIN;
INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
VALUES ('$NATIVE_SEAL_ID', '7D', '[{\"source\":\"binance_futures\"}]');
SELECT public.record_leaderboard_rank_publication_evidence('7D', '$NATIVE_SEAL_ID',
  '[{\"source\":\"binance_futures\",\"snapshot_ids\":[1101],\"score_input_sha256\":\"$(printf 'a%.0s' {1..64})\"}]'::jsonb)->>'contract';
SELECT derived_evidence_snapshot_ids FROM arena.leaderboard_rank_publication_source_evidence
WHERE score_cohort_id = '$NATIVE_SEAL_ID';
ROLLBACK;")"

# ---------------------------------------------------------------------------
# derived: trust.
# ---------------------------------------------------------------------------
expect_equal 'after: a derived board with recorded evidence is trust_bound' \
  '1001:t:5001:run-1:6001,1101:t:5101:00000000000000000000000000000000000000000000000000000000000000b7:6101,1102:t:5102:0000000000000000000000000000000000000000000000000000000000000b30:6102,1103:t:5103:0000000000000000000000000000000000000000000000000000000000000b90:6103,1201:t:5201:run-s90:6201,2001:t:::,2201:t:::,424242:f:::' \
  "$(trust_rows postgres "$ALL_IDS")"
trust_2001_after() {
  # Runs $1 (mutations) in a transaction, reads 2001's grade, rolls back.
  last_line postgres "BEGIN; $1;
SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[2001]::bigint[]);
ROLLBACK;"
}
untrusted() {
  expect_equal "$1" 'f' "$(trust_2001_after "$2")"
}
expect_equal 'untrusted: a derived board with no evidence row at all' 'f' "$(last_line postgres "BEGIN;
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived)
VALUES (2003, 34, 7, now(), 1, true, true);
INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT scraped_at, 2003, 3401, 7, 1, 50, 1000 FROM arena.leaderboard_snapshots WHERE id = 2003;
SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[2003]::bigint[]);
ROLLBACK;")"
untrusted 'untrusted: the cohort snapshot was pruned (decision: pruned = untrusted)' \
  "DELETE FROM arena.leaderboard_snapshots WHERE id = 1001"
untrusted 'untrusted: the cohort snapshot is inside a retention purge' \
  "INSERT INTO arena.trust_evidence_retention_purges VALUES (1001, 'snapshot', 'in_progress')"
untrusted 'untrusted: the cohort snapshot lost its metric-trust run' \
  "DELETE FROM arena.metric_trust_runs WHERE snapshot_id = 1001"
untrusted 'untrusted: the derived snapshot itself is a runs_only retention purge' \
  "INSERT INTO arena.trust_evidence_retention_purges VALUES (2001, 'runs_only', 'complete')"
untrusted 'untrusted: the derived snapshot itself has a purge in progress' \
  "INSERT INTO arena.trust_evidence_retention_purges VALUES (2001, 'snapshot', 'in_progress')"
untrusted 'untrusted: an entry is gone (entry-evidence count > entries)' \
  "DELETE FROM arena.leaderboard_entries WHERE snapshot_id = 2001 AND trader_id = 3402"
untrusted 'untrusted: an extra entry has no evidence (entries > entry-evidence count)' \
  "INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
   SELECT scraped_at, 2001, 3403, 7, 3, 1, 1 FROM arena.leaderboard_snapshots WHERE id = 2001"
untrusted 'untrusted: an entry was swapped for another trader (same count)' \
  "UPDATE arena.leaderboard_entries SET trader_id = 3403 WHERE snapshot_id = 2001 AND trader_id = 3402"
untrusted 'untrusted: a headline no longer equals the captured value' \
  "UPDATE arena.leaderboard_entries SET headline_roi = 51 WHERE snapshot_id = 2001 AND trader_id = 3401"
untrusted 'untrusted: the snapshot no longer passes its count check' \
  "UPDATE arena.leaderboard_snapshots SET count_check_passed = false WHERE id = 2001"
expect_equal 'untrusted: a profile outcome was purged (simulated as superuser)' 'f' \
  "$(psql_admin -At <<SQL | tail -1
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM arena.profile_acquisition_outcomes WHERE attempt_seq = $A;
SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[2001]::bigint[]);
ROLLBACK;
SQL
)"
expect_equal 'the probes rolled back: 2001 is trusted again' 't' "$(trust_2001_after "SELECT 1")"

# ---------------------------------------------------------------------------
# derived: seal (@4) and the COMMIT fence.
# ---------------------------------------------------------------------------
DERIVED_SEAL_ID='cccccccc-0000-4000-8000-000000000001'
psql_db -At >/dev/null <<SQL
BEGIN;
INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
VALUES ('$DERIVED_SEAL_ID', '7D', '[{"source":"okx_futures"},{"source":"binance_futures"}]');
SELECT public.record_leaderboard_rank_publication_evidence('7D', '$DERIVED_SEAL_ID',
  '[{"source":"okx_futures","snapshot_ids":[2001],"score_input_sha256":"$(printf 'c%.0s' {1..64})"},
    {"source":"binance_futures","snapshot_ids":[1101],"score_input_sha256":"$(printf 'd%.0s' {1..64})"}]'::jsonb);
COMMIT;
SQL
echo 'ok - a derived board seals and the COMMIT fence passes'
expect_equal 'the derived seal stores its derived identity, no RAW / run / manifest' \
  'binance_futures|attempt_bound|{1101}|{5101}|{00000000000000000000000000000000000000000000000000000000000000b7}|{6101}|{};okx_futures|attempt_bound|{2001}|{}|{}|{}|{2001}' \
  "$(scalar postgres "SELECT string_agg(concat_ws('|', source, evidence_grade, snapshot_ids,
       raw_object_ids, source_run_ids, manifest_raw_object_ids, derived_evidence_snapshot_ids), ';'
       ORDER BY source)
     FROM arena.leaderboard_rank_publication_source_evidence WHERE score_cohort_id = '$DERIVED_SEAL_ID'")"
expect_equal 'the recorder reports @4' 'leaderboard-rank-publication-evidence@4' "$(last_line postgres "BEGIN;
INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
VALUES ('dddddddd-0000-4000-8000-000000000001', '7D', '[{\"source\":\"okx_futures\"}]');
SELECT public.record_leaderboard_rank_publication_evidence('7D', 'dddddddd-0000-4000-8000-000000000001',
  '[{\"source\":\"okx_futures\",\"snapshot_ids\":[2001],\"score_input_sha256\":\"$(printf 'e%.0s' {1..64})\"}]'::jsonb)->>'contract';
ROLLBACK;")"
expect_failure_in postgres 'a derived board without evidence cannot be sealed' 'has 0 of 1 boards bound' \
  "BEGIN;
   INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived)
   VALUES (2004, 34, 7, now(), 1, true, true);
   INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
   VALUES ('eeeeeeee-0000-4000-8000-000000000001', '7D', '[{\"source\":\"okx_futures\"}]');
   SELECT public.record_leaderboard_rank_publication_evidence('7D', 'eeeeeeee-0000-4000-8000-000000000001',
     '[{\"source\":\"okx_futures\",\"snapshot_ids\":[2004],\"score_input_sha256\":\"$(printf 'f%.0s' {1..64})\"}]'::jsonb);
   COMMIT;"
expect_failure_in postgres 'a seal without evidence still fails at COMMIT' 'lacks attempt-bound evidence' \
  "BEGIN;
   INSERT INTO arena.leaderboard_rank_publications (id, season_id, proofs)
   VALUES ('ffffffff-0000-4000-8000-000000000001', '7D', '[{\"source\":\"okx_futures\"}]');
   COMMIT;"
expect_failure_in postgres 'the derived identity CHECK refuses a NULL element' 'violates check constraint' \
  "INSERT INTO arena.leaderboard_rank_publication_source_evidence
     (score_cohort_id, season_id, source, evidence_grade, snapshot_ids, derived_evidence_snapshot_ids)
   VALUES ('$DERIVED_SEAL_ID', '7D', 'x_y', 'attempt_bound', '{1}', '{NULL}')"
expect_failure_in postgres 'the derived identity CHECK refuses an id outside snapshot_ids' 'violates check constraint' \
  "INSERT INTO arena.leaderboard_rank_publication_source_evidence
     (score_cohort_id, season_id, source, evidence_grade, snapshot_ids, derived_evidence_snapshot_ids)
   VALUES ('$DERIVED_SEAL_ID', '7D', 'x_y', 'attempt_bound', '{1}', '{2}')"

# ---------------------------------------------------------------------------
# rows@5.
# ---------------------------------------------------------------------------
okx_rows_after() {
  last_line postgres "BEGIN; $1;
SELECT string_agg(format('%s:%s:%s:%s:%s', row->>'trader_key', row->>'roi_pct', row->>'pnl_usd',
         row->>'win_rate', row->'unevidenced_metrics'), ',' ORDER BY ordinality)
FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48))
  WITH ORDINALITY AS r(row, ordinality)
WHERE row->>'platform' = 'okx_futures';
ROLLBACK;"
}
expect_equal 'rows@5: proven derived headlines are used' \
  'OKX-1:50:1000::[],OKX-2:20:300::[]' "$(okx_rows postgres)"
expect_equal 'rows@5: a derived row is as old as the capture that proved it' 't' "$(scalar postgres "
  SELECT bool_and((row->>'as_of')::timestamptz < (row->>'board_as_of')::timestamptz)
  FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48)) AS r(row)
  WHERE row->>'platform' = 'okx_futures'")"
expect_equal 'rows@5: a headline that no longer equals its capture is NULL and named' \
  'OKX-1:50:::["pnl_usd"],OKX-2:20:300::[]' \
  "$(okx_rows_after "UPDATE arena.leaderboard_entries SET headline_pnl = 1001 WHERE snapshot_id = 2001 AND trader_id = 3401")"
expect_equal 'rows@5: an unproven win rate is NULL and named' \
  'OKX-1:50:1000::["win_rate"],OKX-2:20:300::[]' \
  "$(okx_rows_after "UPDATE arena.leaderboard_entries SET headline_win_rate = 70 WHERE snapshot_id = 2001 AND trader_id = 3401")"
expect_equal 'rows@5: a derived board without evidence serves no headline, and no trader_stats fallback' \
  'OKX-1::::["roi_pct", "pnl_usd"],OKX-2::::["roi_pct", "pnl_usd"]' \
  "$(okx_rows_after "INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived)
     SELECT 2005, 34, 7, scraped_at + interval '1 second', 2, true, true FROM arena.leaderboard_snapshots WHERE id = 2001;
     INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
     SELECT snapshot.scraped_at, 2005, entry.trader_id, 7, entry.rank, entry.headline_roi, entry.headline_pnl
     FROM arena.leaderboard_entries AS entry JOIN arena.leaderboard_snapshots AS snapshot ON snapshot.id = 2005
     WHERE entry.snapshot_id = 2001")"
expect_equal 'rows@5: a purged profile outcome un-proves its row (superuser simulation)' \
  'OKX-1::::["roi_pct", "pnl_usd"],OKX-2:20:300::[]' \
  "$(psql_admin -At <<SQL | tail -1
BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM arena.profile_acquisition_outcomes WHERE attempt_seq = $A;
SELECT string_agg(format('%s:%s:%s:%s:%s', row->>'trader_key', row->>'roi_pct', row->>'pnl_usd',
         row->>'win_rate', row->'unevidenced_metrics'), ',' ORDER BY ordinality)
FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48))
  WITH ORDINALITY AS r(row, ordinality)
WHERE row->>'platform' = 'okx_futures';
ROLLBACK;
SQL
)"
expect_equal 'rows@5: a capture outside the freshness window un-proves its row, which is kept' \
  'OKX-1::::["roi_pct", "pnl_usd"],OKX-2:20:300::[]' \
  "$(psql_admin -At <<SQL | tail -1
BEGIN;
SET LOCAL session_replication_role = replica;
UPDATE arena.profile_acquisition_attempts SET recorded_started_at = now() - interval '3 days'
WHERE attempt_seq = $A;
SELECT string_agg(format('%s:%s:%s:%s:%s', row->>'trader_key', row->>'roi_pct', row->>'pnl_usd',
         row->>'win_rate', row->'unevidenced_metrics'), ',' ORDER BY ordinality)
FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48))
  WITH ORDINALITY AS r(row, ordinality)
WHERE row->>'platform' = 'okx_futures';
ROLLBACK;
SQL
)"
expect_equal 'rows@5: the 300-row derived board is served whole' '300|300' "$(scalar postgres "
  SELECT count(*) || '|' || count(*) FILTER (WHERE row->>'roi_pct' IS NOT NULL AND row->>'pnl_usd' IS NOT NULL)
  FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48)) AS r(row)
  WHERE row->>'platform' = 'okx_spot'")"
expect_equal 'rows@5: the row key set is unchanged (columnar bundle)' \
  'as_of,avatar_url,board_as_of,board_rank,calmar_ratio,copiers,currency,handle,market_type,max_drawdown,platform,pnl_usd,roi_pct,sharpe_ratio,sortino_ratio,trader_key,trader_kind,trades_count,unevidenced_metrics,volatility_pct,win_rate' \
  "$(scalar postgres "SELECT string_agg(DISTINCT keys, ';') FROM (
     SELECT (SELECT string_agg(key, ',' ORDER BY key) FROM jsonb_object_keys(row) AS key) AS keys
     FROM jsonb_array_elements(arena.publication_score_rows_json('7D', 1000, 48)) AS r(row)) AS k")"

# ---------------------------------------------------------------------------
# cost: a 300-row derived board with a 300-row cohort.
# ---------------------------------------------------------------------------
# Production-like volume around the board: 180,000 other entries, 180,000
# other entry-evidence rows and 100,000 other (incomplete) profile outcomes, so the planner sees the real
# selectivity. The ledger rows are bulk-loaded as the superuser with
# triggers off (the fixture shortcut the RPCs would take hours for).
psql_db >/dev/null <<'SQL'
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
SELECT 100000 + n, 35, 30, now() - interval '90 days' + n * interval '1 hour', 300, false, false, NULL
FROM generate_series(1, 600) AS n;
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, snapshot.id, 350000 + n, 30, n, n, n
FROM arena.leaderboard_snapshots AS snapshot, generate_series(1, 300) AS n
WHERE snapshot.id > 100000;
SQL
psql_admin >/dev/null <<'SQL'
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO arena.profile_acquisition_attempts
  (attempt_id, source_id, trader_id, timeframe, capture_contract, recorded_started_at)
SELECT gen_random_uuid(), 35, 350000 + (n % 300) + 1, 30, contract.capture_contract,
       now() - interval '30 days'
FROM generate_series(1, 100000) AS n,
     (SELECT capture_contract FROM arena.profile_capture_contracts WHERE source_id = 35) AS contract;
INSERT INTO arena.profile_acquisition_outcomes
  (attempt_seq, terminal_state, reason_code, attested_metrics, recorded_completed_at)
SELECT attempt.attempt_seq, 'abandoned', 'fixture_filler', '{}', now() - interval '30 days'
FROM arena.profile_acquisition_attempts AS attempt
WHERE NOT EXISTS (
  SELECT 1 FROM arena.profile_acquisition_outcomes AS outcome
  WHERE outcome.attempt_seq = attempt.attempt_seq
);
-- Earlier derived boards' evidence (600 headers, 180,000 entry rows).
INSERT INTO arena.derived_leaderboard_evidence
  (snapshot_id, contract, cohort_snapshot_ids, sort_metric, eligible_count)
SELECT 100000 + n, 'arena.ingest.derived-leaderboard-evidence@1', '{1201}', 'roi', 300
FROM generate_series(1, 600) AS n;
INSERT INTO arena.derived_leaderboard_entry_evidence
  (snapshot_id, trader_id, profile_attempt_seq, metrics)
SELECT 100000 + n, 350000 + m, (SELECT min(attempt_seq) FROM arena.profile_acquisition_attempts), '{roi}'
FROM generate_series(1, 600) AS n, generate_series(1, 300) AS m;
COMMIT;
SQL
psql_admin -c 'ANALYZE' >/dev/null
TIMING="$(psql_db -At <<'SQL' | grep -E '^Execution Time' | head -1
EXPLAIN (ANALYZE, TIMING ON)
SELECT * FROM public.rank_publication_trust_evidence(ARRAY[1001,1101,1102,1103,1201,2001,2201]::bigint[]);
SQL
)"
echo "  trust evidence over 7 boards (one 300-row derived board): $TIMING"
EXECUTION_MS="$(sed -E 's/^Execution Time: ([0-9.]+) ms$/\1/' <<<"$TIMING")"
expect_equal 'cost: trust evidence for a 300-row derived board stays under 500 ms' 't' \
  "$(awk -v ms="$EXECUTION_MS" 'BEGIN { print (ms < 500) ? "t" : "f" }')"
PLAN_FILE="${DERIVED_READ_SIDE_PLAN_OUT:-}"
psql_admin -At -c "SET client_min_messages = notice; LOAD 'auto_explain';
  SET auto_explain.log_min_duration = 0; SET auto_explain.log_nested_statements = on;
  SET auto_explain.log_analyze = on; SET auto_explain.log_level = notice;
  SELECT count(*) FROM public.rank_publication_trust_evidence(ARRAY[2201]::bigint[])" \
  >"$TMP_ROOT/plan.txt" 2>&1
if [[ -n "$PLAN_FILE" ]]; then cp "$TMP_ROOT/plan.txt" "$PLAN_FILE"; fi
expect_equal 'cost: entry checks use the entry and evidence primary keys (no seq scan)' '0' \
  "$(grep -c -E 'Seq Scan on (leaderboard_entries|derived_leaderboard_entry_evidence|profile_acquisition_outcomes|profile_acquisition_attempts)' "$TMP_ROOT/plan.txt" || true)"

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while a seal names a derived board' \
  'name derived boards; refusing' "\\i $ROLLBACKS/$ROLLBACK"
expect_equal 'the refused rollback changed nothing' "$TRUST_AFTER_SHA" \
  "$(prosrc_sha postgres 'public.rank_publication_trust_evidence(bigint[])')"

# A migrated copy without the derived seal: clone premigration and apply.
psql_in template1 -c 'CREATE DATABASE migrated TEMPLATE premigration'
psql_in migrated -f "$MIGRATIONS/$MIGRATION" >/dev/null
psql_in migrated -f "$ROLLBACKS/$ROLLBACK" >/dev/null
echo 'ok - the rollback applies as a non-superuser'
expect_equal 'the rollback restores the three previous bodies' \
  "$TRUST_BEFORE_SHA|$RECORD_BEFORE_SHA|$ROWS_BEFORE_SHA" \
  "$(prosrc_sha migrated 'public.rank_publication_trust_evidence(bigint[])')|$(prosrc_sha migrated 'public.record_leaderboard_rank_publication_evidence(text,uuid,jsonb)')|$(prosrc_sha migrated 'arena.publication_score_rows_json(text,integer,integer)')"
expect_equal 'the rollback drops the helper and the column' 'true|0' "$(scalar migrated "
  SELECT (to_regprocedure('arena.rank_publication_native_trust_evidence(bigint[])') IS NULL)::text
    || '|' || (SELECT count(*) FROM pg_attribute
       WHERE attrelid = 'arena.leaderboard_rank_publication_source_evidence'::regclass
         AND attname = 'derived_evidence_snapshot_ids' AND NOT attisdropped)")"
expect_equal 'after the rollback: outputs equal the pre-migration ones' \
  "$TRUST_NATIVE_BEFORE|$ROWS_7_BEFORE|$SEAL_BEFORE" \
  "$(trust_rows migrated "$NATIVE_IDS")|$(score_rows_native migrated 7D)|$(native_seal migrated)"
expect_equal 'after the rollback: the derived board is untrusted again' 'f' "$(scalar migrated "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[2001]::bigint[])")"
expect_equal 'the rollback restores the grants' 't|f|f' "$(scalar migrated "
  SELECT concat_ws('|',
    has_function_privilege('service_role', 'public.rank_publication_trust_evidence(bigint[])', 'EXECUTE'),
    has_function_privilege('anon', 'public.rank_publication_trust_evidence(bigint[])', 'EXECUTE'),
    has_function_privilege('service_role', 'arena.publication_score_rows_json(text,integer,integer)', 'EXECUTE'))")"
psql_in migrated -f "$ROLLBACKS/$ROLLBACK" >/dev/null
echo 'ok - a second rollback is a no-op'
psql_in migrated -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - the migration applies again after the rollback'
expect_equal 'and the derived board is trusted again' 't' "$(scalar migrated "
  SELECT trust_bound FROM public.rank_publication_trust_evidence(ARRAY[2001]::bigint[])")"

echo 'derived-board-publication-read-side.pg17: all checks passed'
