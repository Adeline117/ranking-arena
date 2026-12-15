#!/usr/bin/env bash
# PostgreSQL 17 end-to-end proof for #616 step 4: the REAL worker code
# (worker/src/ingest/processors/derive-boards.ts -> publishDerivedLeaderboardSnapshot
# in lib/ingest/serving/publish.ts) runs against a disposable cluster that has
# the real step-1 (20261128180606) and step-2 (20261128211446) migrations, and
# arena.record_derived_leaderboard_evidence accepts what the worker produces.
# Owns an isolated cluster on 127.0.0.1 and a private port; never connects to
# application data.
#
# Fixture: the step-2 proof's relations (derived-leaderboard-evidence.pg17.sh),
# widened with the columns the worker reads/writes (arena.sources loader,
# trader upsert, snapshot identity, ingest cursors). Profile captures go
# through the ledger's own start / finish RPCs, and Tier-B stats carry the
# evidence pointer through the real trader_stats_profile_evidence trigger.
#
# The driver (worker/tests/derived-board-worker-evidence.pg17.ts) proves:
#   proven   - only proven rows are ranked (a stale capture and a row without
#              evidence are dropped), win_rate is published NULL, coverage is
#              counted on proven rows, and the RPC records the board;
#   rollback - an RPC refusal (cohort no longer trust-bound) rolls the whole
#              derived publication back;
#   legacy   - a source with no profile capture contract (hyperliquid) keeps
#              its pre-#616 board (fresh stats, win_rate as stored) and the
#              RPC is never called for it, even though it is deployed;
#   fallback - with the RPC dropped (worker deployed before the migration) the
#              board is published exactly as before, with no evidence.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
TSX_BIN="${TSX_BIN:-$ROOT_DIR/node_modules/.bin/tsx}"
STEP2A=20261116205144_trader_stats_score_input_evidence_pointer.sql
LEDGER=20261116215328_profile_acquisition_evidence_ledger.sql
REGISTER_FIRST=20261117015119_register_profile_capture_contracts.sql
REGISTER_BLOFIN_SPOT=20261120235710_register_blofin_spot_profile_capture_contract.sql
REGISTER_BTCC_OKX=20261128180606_register_btcc_okx_profile_capture_contracts.sql
TRUST_PREVIOUS=20261115141050_leaderboard_exhaustion_completeness_evidence.sql
TRUST=20261118144144_rank_publication_trust_requires_run.sql
MIGRATION=20261128211446_derived_leaderboard_evidence_ledger.sql

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ ! -x "$TSX_BIN" ]]; then
  echo "Repository tsx executable not found: $TSX_BIN" >&2
  exit 1
fi
if [[ "$("$PG_BIN/psql" --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This integration proof requires PostgreSQL 17" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d /tmp/derived-board-worker-evidence-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
# The worker step connects over TCP, so the cluster binds a real port. Keep it
# below every ephemeral range (Linux 32768-60999, macOS 49152-65535): a port in
# there can already be held by an outgoing connection (#1188: CI bind failure
# on 54180).
PORT="${PGPORT_OVERRIDE:-$((20000 + ($$ % 12000)))}"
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
psql_db() {
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}
psql_admin() {
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin \
    -d postgres "$@"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=127.0.0.1" \
  -l "$LOG_FILE" -w start >/dev/null

psql_admin <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEDB CREATEROLE NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

# ---------------------------------------------------------------------------
# Fixture: the step-2 proof's relations plus what the worker touches.
# ---------------------------------------------------------------------------
psql_db <<'SQL'
CREATE SCHEMA arena;
GRANT USAGE ON SCHEMA public, arena TO anon, authenticated, service_role;

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id smallint,
  product_type text NOT NULL DEFAULT 'futures',
  trader_kind_scope text NOT NULL DEFAULT 'human',
  adapter_slug text NOT NULL,
  leaderboard_url text,
  timeframes_native int[] NOT NULL DEFAULT '{7,30,90}',
  timeframes_derived int[] NOT NULL DEFAULT '{}',
  tf_label_map jsonb NOT NULL DEFAULT '{}',
  expected_count int,
  deep_profile_topn int NOT NULL DEFAULT 300,
  positions_topn int NOT NULL DEFAULT 0,
  profile_cache_ttl interval NOT NULL DEFAULT '1 hour',
  copier_table_depth int NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USDT',
  page_size int NOT NULL DEFAULT 20,
  pagination_kind text NOT NULL DEFAULT 'page',
  cadence_tier_a interval NOT NULL DEFAULT '6 hours',
  cadence_tier_b interval NOT NULL DEFAULT '18 hours',
  cadence_tier_d interval NOT NULL DEFAULT '1 hour',
  fetch_region text NOT NULL DEFAULT 'local',
  rate_budget_ms int NOT NULL DEFAULT 1000,
  phase int NOT NULL DEFAULT 1,
  serving_mode text NOT NULL DEFAULT 'serving',
  status text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  nickname text,
  avatar_url_origin text,
  wallet_address text,
  trader_kind text NOT NULL DEFAULT 'human',
  bot_strategy text,
  meta jsonb NOT NULL DEFAULT '{}',
  last_seen_at timestamptz,
  UNIQUE (source_id, exchange_trader_id)
);
CREATE TABLE arena.ingest_cursors (
  trader_id bigint NOT NULL,
  kind text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (trader_id, kind)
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
  id bigint GENERATED BY DEFAULT AS IDENTITY (START WITH 5000) PRIMARY KEY,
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
  (34, 'okx_futures', 'okx', 'active', 'futures', '{90}', '{7,30}', 300),
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', 300),
  -- No profile capture contract (code or database): stays on the legacy board.
  -- Windows simplified to one native and one derived (production: {7,30}/{90}).
  (19, 'hyperliquid', 'hyperliquid', 'active', 'futures', '{7}', '{30}', 300);
INSERT INTO arena.traders (id, source_id, exchange_trader_id)
SELECT 1900 + n, 19, 'HL-' || n FROM generate_series(1, 5) AS n;
-- okx_futures: 20 native members 3401..3420.
INSERT INTO arena.traders (id, source_id, exchange_trader_id)
SELECT 3400 + n, 34, 'OKX-' || n FROM generate_series(1, 20) AS n;
CREATE SEQUENCE public.raw_ids START 9001;
SQL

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
psql_db -f "$MIGRATIONS/$REGISTER_BTCC_OKX" >/dev/null
psql_db -f "$MIGRATIONS/$MIGRATION" >/dev/null
echo 'ok - step 1 (20261128180606) and step 2 (20261128211446) applied as a non-superuser'

# The native okx_futures 90D board (trust-bound: attempt-bound outcome + run),
# and the ledger-backed profile capture helper of the step-2 proof.
psql_db <<'SQL'
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
VALUES (1001, 34, 90, now() - interval '1 hour', 20, true, false, 5001);
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, 1001, 3400 + n, 90, n, 1000 - n, 90000 - n
FROM arena.leaderboard_snapshots AS snapshot, generate_series(1, 20) AS n
WHERE snapshot.id = 1001;
INSERT INTO arena.leaderboard_acquisition_attempts VALUES
  (1, 34, 90, 'arena.ingest.leaderboard-acquisition-manifest@4');
INSERT INTO arena.leaderboard_acquisition_outcomes VALUES (1, 'complete', 'run-1', 6001, 5001);
INSERT INTO arena.metric_trust_runs VALUES ('run-1', 1001);

-- hyperliquid 7D native board (not even trust-bound; legacy never asks).
INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
VALUES (1101, 19, 7, now() - interval '1 hour', 5, true, false, 5101);
INSERT INTO arena.leaderboard_entries
  (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, 1101, 1900 + n, 7, n, 500 - n, 5000 - n
FROM arena.leaderboard_snapshots AS snapshot, generate_series(1, 5) AS n
WHERE snapshot.id = 1101;

CREATE FUNCTION public.capture(
  p_source integer, p_trader bigint, p_timeframe integer, p_roi numeric, p_pnl numeric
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

-- A Tier-B stats write with the evidence pointer, through the real trigger.
CREATE FUNCTION public.tier_b_stats(
  p_trader bigint, p_timeframe integer, p_roi numeric, p_pnl numeric, p_win_rate numeric,
  p_attempt_seq bigint
) RETURNS void LANGUAGE sql AS $stats$
  INSERT INTO arena.trader_stats
    (trader_id, timeframe, as_of, roi, pnl, win_rate,
     profile_evidence_attempt_seq, profile_evidence_metrics)
  VALUES (p_trader, p_timeframe, now() + interval '1 hour', p_roi, p_pnl, p_win_rate,
          p_attempt_seq, CASE WHEN p_attempt_seq IS NULL THEN NULL ELSE ARRAY['pnl', 'roi'] END)
  ON CONFLICT (trader_id, timeframe) DO UPDATE SET
    as_of = EXCLUDED.as_of, roi = EXCLUDED.roi, pnl = EXCLUDED.pnl,
    win_rate = EXCLUDED.win_rate,
    profile_evidence_attempt_seq = EXCLUDED.profile_evidence_attempt_seq,
    profile_evidence_metrics = EXCLUDED.profile_evidence_metrics
$stats$;
SQL
echo 'ok - native cohort and ledger fixture ready'

DRIVER="$ROOT_DIR/worker/tests/derived-board-worker-evidence.pg17.ts"
(cd "$ROOT_DIR" && \
  INGEST_DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/postgres" \
  "$TSX_BIN" "$DRIVER")
echo 'ok: derive-boards evidence chain proven end to end on PostgreSQL 17'
