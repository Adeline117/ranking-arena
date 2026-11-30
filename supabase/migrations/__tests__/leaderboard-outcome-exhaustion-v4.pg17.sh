#!/usr/bin/env bash
# PG17 proof for 20261130140429 (postdeploy: the exhausted-outcome check
# accepts a V4 capture with a signed_boundary completeness block, #715). The
# real chain runs on stub base tables: the attempt ledger and metric-trust
# authority (20260721120000..20260722050000), the V4 manifest admission
# (20260729012000), the publication predicate and exhaustion evidence
# (20261114193017, 20261115141050), the exhaustion chain through
# 20261130120413 (#739) and the signed_boundary proof 20261130132622 (#745),
# with the serving read side installed. Every outcome goes through the real
# start and finish RPCs; the proof is recorded with the real
# arena.record_leaderboard_exhaustion_evidence.
#
#   - before 20261130132622, over another outcome-check body, or replayed: refused
#   + the replaced body is the 20261115141050 one the migration pins (sha256
#     of prosrc read from this cluster)
#   + a V4 attempt whose manifest carries a holding signed_boundary block
#     (30D 405 + 701, 7 merged) records its proof and binds
#     rank_publication_trust_evidence; before the migration it did neither
#   - V4 with the board moved before the re-read, with deduplicated rows that
#     are not merged + excluded, or with a single-sequence (flag) block: no
#     proof, no binding; a V4 attempt whose manifest RAW names another
#     contract is refused by the finish RPC itself
#   - a V3 attempt with a signed_boundary block: no proof (a single page
#     sequence is never two segments)
#   = every V3 outcome (flag + token board: holding, gap, moved token) is
#     judged exactly as before
#   = no table, constraint, trigger, registration or grant changes; the
#     function keeps its owner and ACL

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
SIGNED_BOUNDARY="$MIGRATIONS/20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql"
TARGET="$MIGRATIONS/20261130140429_leaderboard_outcome_exhaustion_holds_accepts_v4.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql createdb; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done
if [[ "$("$PG_BIN/psql" --version)" != psql\ \(PostgreSQL\)\ 17.* ]]; then
  echo "This integration proof requires PostgreSQL 17" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d /tmp/outcome-exhaustion-v4-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((49000 + ($$ % 5000)))}"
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

psql_db() {
  local db="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -d "$db" "$@"
}

expect_target_failure() {
  local db="$1" label="$2" expected="$3"
  if psql_db "$db" -q -f "$TARGET" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label unexpectedly succeeded" >&2
    exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "FAIL: $label failed for the wrong reason; expected: $expected" >&2
    cat "$ERROR_FILE" >&2
    exit 1
  fi
  echo "ok: $label refused"
}

# shellcheck source=lib/serving-read-side.sh
source "$ROOT_DIR/supabase/migrations/__tests__/lib/serving-read-side.sh"

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1" >&2
    echo "  expected: $2" >&2
    echo "  actual:   $3" >&2
    exit 1
  fi
  echo "ok: $1"
}

clone_db() {
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T "$1" "$2"
}
prosrc_sha() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
      FROM pg_catalog.pg_proc WHERE oid = '$2'::pg_catalog.regprocedure"
}
OUTCOME_HOLDS_SIG='arena.leaderboard_outcome_exhaustion_holds(bigint)'

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

# Base tables as the 20260610/20260721 foundations shape them; the sources are
# the 20260610223356 seed rows (adapter, windows, currency, page_size).
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('USDT', 'USDx', 'USDC', 'USD')),
  product_type text NOT NULL,
  fetch_region text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native integer[] NOT NULL DEFAULT '{}',
  timeframes_derived integer[] NOT NULL DEFAULT '{}',
  page_size int
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  nickname text,
  avatar_url_mirror text,
  avatar_url_origin text,
  trader_kind text NOT NULL DEFAULT 'human'
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL,
  count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false,
  raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL,
  snapshot_id bigint NOT NULL,
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  timeframe smallint NOT NULL,
  rank int NOT NULL,
  currency text NOT NULL,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE TABLE arena.raw_objects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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
INSERT INTO arena.sources (
  id, slug, adapter_slug, status, serving_mode, currency, product_type,
  fetch_region, timeframes_native, page_size
) VALUES
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30,90}', 20),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USDT', 'onchain', 'local', '{7,30,90}', 24),
  (3, 'bitget_futures', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (4, 'bitget_spot', 'bitget', 'active', 'serving', 'USDT', 'spot', 'local', '{7,30,90}', 30),
  (5, 'bitget_cfd', 'bitget', 'active', 'serving', 'USDT', 'cfd', 'local', '{7,30,90}', 30),
  (6, 'kucoin_futures', 'kucoin', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 12),
  (7, 'okx_futures', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL),
  (8, 'okx_spot', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'spot', 'vps_sg', '{7,30,90}', NULL),
  (9, 'toobit_futures', 'toobit', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL),
  (10, 'xt_futures', 'xt', 'inactive', 'legacy', 'USDT', 'futures', 'local', '{7,30,90}', 10),
  (11, 'xt_spot', 'xt', 'inactive', 'legacy', 'USDT', 'spot', 'local', '{7,30,90}', 10),
  (12, 'lbank_futures', 'lbank', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30}', 20),
  (13, 'gmx', 'gmx', 'active', 'serving', 'USDC', 'onchain', 'local', '{7,30,90}', 20),
  (32, 'gtrade', 'gtrade', 'active', 'shadow', 'USDC', 'onchain', 'local', '{7,30,90}', 25),
  (33, 'bitfinex', 'bitfinex', 'active', 'shadow', 'USD', 'futures', 'local', '{7,30}', 250),
  (34, 'signed_board', 'bitget', 'active', 'shadow', 'USDT', 'futures', 'local', '{7,30,90}', 30);
-- gmx as production holds it (read-only 2026-11-18): active/serving/local,
-- USDC, native {7,30,90}, page_size 20, expected_count 60, realized-net
-- contract declared in meta, no gmx metric contract rows.
ALTER TABLE arena.sources ADD COLUMN expected_count int;
UPDATE arena.sources
   SET expected_count = 60,
       meta = '{"pnl_basis_board": "gmx_period_realized_net", "roi_basis_board": "max_capital_usd", "pnl_contract_version": 2}'
 WHERE slug = 'gmx';
-- gtrade and bitfinex as production holds them (read-only 2026-11-30):
-- active/shadow/local; bitfinex USD, native {7,30}, page_size 250,
-- expected_count 211, no contract rows.
UPDATE arena.sources SET expected_count = 25, meta = '{"chain_id": "42161"}'
 WHERE slug = 'gtrade';
UPDATE arena.sources SET expected_count = 211,
       meta = '{"symbol": "tGLOBAL", "board_key": "plu_diff"}'
 WHERE slug = 'bitfinex';
GRANT USAGE ON SCHEMA arena TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;
SQL

# The V4 admission (20260729012000) checks the two canonical Bitget bot
# sources; the fixture adds the columns its preflight reads. Sources 35 (a V3
# flag + token board) and 36 (a V3 board declaring signed_boundary) are
# fixtures for the unchanged V3 path.
psql_db postgres -q <<'SQL'
ALTER TABLE arena.sources
  ADD COLUMN trader_kind_scope text,
  ADD COLUMN pagination_kind text;
INSERT INTO arena.sources (
  id, slug, adapter_slug, status, serving_mode, currency, product_type, fetch_region,
  timeframes_native, page_size, trader_kind_scope, pagination_kind, meta
) VALUES
  (40, 'bitget_bots_futures', 'bitget_bots', 'active', 'serving', 'USDT', 'futures', 'local',
   '{30}', 20, 'bot', 'numeric', '{"boards":["futures_grid","futures_martingale"]}'),
  (41, 'bitget_bots_spot', 'bitget_bots', 'active', 'serving', 'USDT', 'spot', 'local',
   '{30}', 20, 'bot', 'numeric', '{"boards":["spot_grid","spot_martingale"]}'),
  (35, 'flag_board', 'binance', 'active', 'shadow', 'USDT', 'futures', 'local',
   '{30}', 2, 'human', 'numeric', '{}'),
  (36, 'signed_board_v3', 'bitget', 'active', 'shadow', 'USDT', 'futures', 'local',
   '{30}', 30, 'human', 'numeric', '{}');
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES (10, 34, 't10');
SQL

for migration in \
  20260721120000_metric_trust_shadow_gate.sql \
  20260721150000_metric_trust_raw_artifact_identity.sql \
  20260721180903_metric_rankable_score_inputs_shadow.sql \
  20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql \
  20260722040000_leaderboard_acquisition_manifest_v3_compat.sql \
  20260722042000_leaderboard_terminal_publication_fence.sql \
  20260722050000_metric_trust_attempt_outcome_authority.sql \
  20260729012000_partitioned_bot_acquisition_manifest_v4.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# 20261114193017 foundations (20261113110430 shapes), then the real predicate,
# the #477 registrations, the exhaustion registry and its chain.
psql_db postgres -q <<'SQL'
CREATE TABLE arena.leaderboard_rank_publications (
  id uuid PRIMARY KEY, season_id text NOT NULL, proofs jsonb NOT NULL
);
CREATE TABLE arena.leaderboard_rank_publication_source_evidence (
  score_cohort_id uuid, season_id text, source text, evidence_grade text,
  snapshot_ids bigint[], raw_object_ids bigint[], source_run_ids text[],
  manifest_raw_object_ids bigint[]
);
CREATE FUNCTION public.record_leaderboard_rank_publication_evidence(text, uuid, jsonb)
RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
SQL
for migration in \
  20261114193017_rank_publication_requires_attempt_bound_evidence.sql \
  20261114211033_public_source_board_metric_contracts.sql \
  20261114211034_public_source_attempt_bound_capture_contracts.sql \
  20261115141050_leaderboard_exhaustion_completeness_evidence.sql \
  20261115160917_public_source_exhaustion_and_total_capture_contracts.sql \
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql \
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql \
  20261130113155_gtrade_attempt_bound_capture_contract.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done
serving_read_side_install postgres
psql_db postgres -q -f "$MIGRATIONS/20261130120413_bitfinex_ranked_snapshot_capture_contract.sql" >/dev/null

# ── Before 20261130132622 the migration is refused ──
clone_db postgres before_signed_boundary
expect_target_failure before_signed_boundary "before 20261130132622" \
  "V4 exhausted outcomes require the signed_boundary proof (20261130132622)"
psql_db postgres -q -f "$SIGNED_BOUNDARY" >/dev/null

assert_equal "the replaced body is the 20261115141050 one the migration pins" \
  "$(grep -o "IS DISTINCT FROM '[0-9a-f]\{64\}'" "$TARGET" | head -1 | grep -o '[0-9a-f]\{64\}')" \
  "$(prosrc_sha postgres "$OUTCOME_HOLDS_SIG")"

# ── Fixture registrations and evidence builders ──

SB_DECL='{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["portfolioId"], "row_key_fallback_path": ["traderUid"], "end_signal": {"kind": "signed_boundary", "value_column": {"list_path": ["itemVoList"], "match_path": ["showColumnCode"], "match_value": "profit_rate", "value_path": ["comparedValue"]}}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0, "identity_merge": {"kind": "best_rank", "identity_path": ["traderUid"]}}'
FLAG_DECL='{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["uid"], "end_signal": {"kind": "flag", "path": ["data", "nextFlag"], "end_values": [false]}, "board_version": {"kind": "token", "path": ["data", "dataVer"]}, "max_duplicate_rows": 1}'

psql_db postgres -q -v sb="$SB_DECL" -v flag="$FLAG_DECL" <<'SQL'
INSERT INTO arena.leaderboard_capture_contracts (
  source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha
) VALUES
  (34, 'arena.ingest.leaderboard-acquisition-manifest@4', 'bitget',
   'arena.ingest.leaderboard-acquisition-attempt-binding@1', true),
  (35, 'arena.ingest.leaderboard-acquisition-manifest@3', 'binance',
   'arena.ingest.leaderboard-acquisition-attempt-binding@1', true),
  (36, 'arena.ingest.leaderboard-acquisition-manifest@3', 'bitget',
   'arena.ingest.leaderboard-acquisition-attempt-binding@1', true);
INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
VALUES
  (34, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'sb'::jsonb),
  (35, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'flag'::jsonb),
  (36, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'sb'::jsonb);

-- sb_block(source, desc in-scope, asc in-scope, merged, moved): the block the
-- worker records for a board read in pages of 30, segment 1 then 2, each full
-- in-scope pages then a boundary page; identities = in-scope - merged. moved:
-- segment 1's boundary page answers other in-scope rows on its re-read.
CREATE FUNCTION public.sb_block(
  p_source smallint, p_desc integer, p_asc integer, p_merged integer, p_moved boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
AS $function$
DECLARE
  v_pages jsonb := '[]';
  v_rereads jsonb := '[]';
  v_ordinal integer := 0;
  v_segment integer;
  v_in_scope integer;
  v_full integer;
  v_page integer;
  v_page_in_scope integer;
  v_observed integer := 0;
  v_first jsonb;
  v_last jsonb;
BEGIN
  FOREACH v_segment IN ARRAY ARRAY[1, 2] LOOP
    v_in_scope := CASE v_segment WHEN 1 THEN p_desc ELSE p_asc END;
    v_full := v_in_scope / 30;
    v_first := NULL;
    FOR v_page IN 1 .. v_full + 1 LOOP
      v_ordinal := v_ordinal + 1;
      v_page_in_scope := CASE WHEN v_page <= v_full THEN 30 ELSE v_in_scope % 30 END;
      v_last := pg_catalog.jsonb_build_object(
        'ordinal', v_ordinal,
        'request_sha256', pg_catalog.md5('request' || v_ordinal) || pg_catalog.md5('a'),
        'response_sha256', pg_catalog.md5('response' || v_ordinal) || pg_catalog.md5('b'),
        'row_count', 30,
        'row_keys_sha256', pg_catalog.md5('keys' || v_ordinal) || pg_catalog.md5('c'),
        'end_signal_value', NULL,
        'version_token_sha256', NULL,
        'segment', v_segment,
        'segment_page_index', v_page,
        'in_scope_rows', v_page_in_scope,
        'leading_in_scope_rows', v_page_in_scope,
        'order_breaks', 0,
        'in_scope_keys_sha256', pg_catalog.md5('in scope' || v_ordinal) || pg_catalog.md5('d')
      );
      v_pages := v_pages || pg_catalog.jsonb_build_array(v_last);
      v_observed := v_observed + 30;
      IF v_first IS NULL THEN
        v_first := v_last;
      END IF;
    END LOOP;
    v_rereads := v_rereads || pg_catalog.jsonb_build_array(v_first);
    IF v_last IS DISTINCT FROM v_first THEN
      v_rereads := v_rereads || pg_catalog.jsonb_build_array(v_last);
    END IF;
  END LOOP;
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'segment', page.value->'segment',
             'segment_page_index', page.value->'segment_page_index',
             'request_sha256', pg_catalog.md5('reread' || page.position) || pg_catalog.md5('e'),
             'response_sha256', pg_catalog.md5('reread-response' || page.position) || pg_catalog.md5('f'),
             'http_status', 200,
             'leading_in_scope_rows', page.value->'leading_in_scope_rows',
             'in_scope_keys_sha256', CASE
               WHEN p_moved AND page.position = 2
               THEN to_jsonb(pg_catalog.md5('moved') || pg_catalog.md5('d'))
               ELSE page.value->'in_scope_keys_sha256' END
           ) ORDER BY page.position)
    INTO v_rereads
    FROM pg_catalog.jsonb_array_elements(v_rereads) WITH ORDINALITY AS page(value, position);
  RETURN pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', (SELECT declaration FROM arena.leaderboard_exhaustion_contracts WHERE source_id = p_source),
    'pages', v_pages,
    'scope', pg_catalog.jsonb_build_object(
      'in_scope_rows', p_desc + p_asc, 'excluded_rows', v_observed - p_desc - p_asc),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', p_desc + p_asc, 'distinct', p_desc + p_asc, 'duplicate', 0),
    'identity_merge', pg_catalog.jsonb_build_object(
      'identities', p_desc + p_asc - p_merged, 'merged_rows', p_merged),
    'board_version', pg_catalog.jsonb_build_object('kind', 'segment_reread', 'rereads', v_rereads)
  );
END
$function$;

-- flag_block(pages, distinct, token change on the last page, gap): a V3
-- flag + token board of 2-row pages, as 20261115141050's proof builds it.
CREATE FUNCTION public.flag_block(
  p_pages integer, p_distinct integer, p_token_moves boolean DEFAULT false,
  p_gap boolean DEFAULT false
) RETURNS jsonb
LANGUAGE sql
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', (SELECT declaration FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 35),
    'pages', (
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'ordinal', CASE WHEN p_gap AND n = p_pages THEN n + 1 ELSE n END,
        'request_sha256', pg_catalog.md5('req' || n) || pg_catalog.md5('a'),
        'response_sha256', pg_catalog.md5('resp' || n) || pg_catalog.md5('b'),
        'row_count', 2,
        'end_signal_value', to_jsonb(n < p_pages),
        'version_token_sha256', to_jsonb(pg_catalog.md5(CASE WHEN p_token_moves AND n = p_pages
          THEN 'v2' ELSE 'v1' END) || pg_catalog.md5('t')),
        'row_keys_sha256', pg_catalog.md5('keys' || n) || pg_catalog.md5('c')
      ) ORDER BY n)
      FROM pg_catalog.generate_series(1, p_pages) AS n
    ),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', 2 * p_pages, 'distinct', p_distinct, 'duplicate', 2 * p_pages - p_distinct),
    'board_version', '{"kind": "token"}'::jsonb
  )
$function$;

CREATE TABLE public.outcome_cases (
  label text PRIMARY KEY, attempt_id uuid UNIQUE, attempt_seq bigint, snapshot_id bigint UNIQUE,
  started_at timestamptz, completed_at timestamptz, source_run_id text, payload_id bigint,
  manifest_id bigint, summary jsonb
);

-- outcome_case: one attempt through the real start and finish RPCs, with a
-- payload and a manifest RAW whose meta carries the completeness block, and a
-- snapshot of the payload for the publication predicate.
CREATE FUNCTION public.outcome_case(
  p_label text, p_source smallint, p_contract text, p_manifest_contract text,
  p_termination text, p_pages integer, p_observed integer, p_accepted integer,
  p_deduplicated integer, p_completeness jsonb
) RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  v_n integer := (SELECT pg_catalog.count(*) FROM public.outcome_cases) + 1;
  v_attempt_id uuid := ('00000000-0000-4000-8000-' || pg_catalog.lpad(v_n::text, 12, '0'))::uuid;
  v_attempt arena.leaderboard_acquisition_attempts%ROWTYPE;
  v_completed_at timestamptz;
  v_run text := pg_catalog.md5(p_label) || pg_catalog.md5(p_label || ':manifest');
  v_summary jsonb;
  v_payload bigint;
  v_manifest bigint;
BEGIN
  PERFORM arena.start_leaderboard_acquisition_attempt(
    v_attempt_id, p_source, 30, 'outcome:' || p_label, 'outcome-job-' || v_n, 0,
    p_contract, pg_catalog.repeat('1', 40), 'local');
  SELECT * INTO STRICT v_attempt FROM arena.leaderboard_acquisition_attempts
   WHERE attempt_id = v_attempt_id;
  v_completed_at := pg_catalog.clock_timestamp();
  v_summary := pg_catalog.jsonb_build_object(
    'binding_contract', v_attempt.attempt_binding_contract,
    'attempt_id', v_attempt.attempt_id,
    'attempt_seq', v_attempt.attempt_seq,
    'runner_git_sha', v_attempt.runner_git_sha,
    'capture_started_at', v_attempt.recorded_started_at,
    'capture_completed_at', v_completed_at,
    'capture_evidence_state', 'verified',
    'termination_reason', p_termination,
    'source_page_count', p_pages,
    'population_report_state', 'unknown',
    'reported_population', NULL,
    'page_count_report_state', 'unknown',
    'reported_page_count', NULL,
    'observed_population', p_observed,
    'accepted_population', p_accepted,
    'rejected_row_count', 0,
    'deduplicated_row_count', p_deduplicated,
    'caller_limited', false,
    'safety_limited', false,
    'acquisition_state', 'complete',
    'population_state', 'unknown',
    'completeness', p_completeness
  );
  INSERT INTO arena.raw_objects (source_id, job_type, timeframe, fetched_at, storage_path,
    bytes, content_hash, meta, source_run_id, trust_artifact_role)
  VALUES (p_source, 'tier_a', 30, v_completed_at, v_attempt_id || '/payload.json.gz', 100,
    pg_catalog.repeat('a', 64),
    pg_catalog.jsonb_build_object('surface', 'tier_a_leaderboard', 'source_run_id', v_run,
      'observation_cycle_id', v_attempt.observation_cycle_id, 'acquisition_attempt', v_summary,
      'raw_integrity', pg_catalog.jsonb_build_object('hash_algorithm', 'sha256',
        'hash_scope', 'json_utf8', 'serialization_contract', 'arena.strict-canonical-json@1')),
    v_run, 'source_payload')
  RETURNING id INTO STRICT v_payload;
  INSERT INTO arena.raw_objects (source_id, job_type, timeframe, fetched_at, storage_path,
    bytes, content_hash, meta, source_run_id, trust_artifact_role)
  VALUES (p_source, 'tier_a_manifest', 30, v_completed_at, v_attempt_id || '/manifest.json.gz',
    100, v_run,
    pg_catalog.jsonb_build_object('surface', 'tier_a_leaderboard', 'source_run_id', v_run,
      'observation_cycle_id', v_attempt.observation_cycle_id,
      'data_contract', p_manifest_contract, 'acquisition_attempt', v_summary,
      'raw_integrity', pg_catalog.jsonb_build_object('hash_algorithm', 'sha256',
        'hash_scope', 'json_utf8', 'serialization_contract', 'arena.strict-canonical-json@1')),
    v_run, 'population_manifest')
  RETURNING id INTO STRICT v_manifest;
  INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count,
    count_check_passed, is_derived, raw_object_id)
  VALUES (1000 + v_n, p_source, 30, v_completed_at, p_accepted, true, false, v_payload);

  PERFORM arena.finish_leaderboard_acquisition_attempt(
    v_attempt_id, 'unknown', 'complete', 'unknown', 'verified', p_termination,
    v_attempt.recorded_started_at, v_completed_at, v_run, v_payload, v_manifest, NULL,
    NULL, 'unknown', p_pages, NULL, 'unknown', p_observed, p_accepted, 0, p_deduplicated,
    false, false, NULL, 'population_unknown');

  INSERT INTO public.outcome_cases VALUES (p_label, v_attempt_id, v_attempt.attempt_seq,
    1000 + v_n, v_attempt.recorded_started_at, v_completed_at, v_run, v_payload, v_manifest,
    v_summary);
END
$function$;
SQL

V3='arena.ingest.leaderboard-acquisition-manifest@3'
V4='arena.ingest.leaderboard-acquisition-manifest@4'
# 30D as measured on 2026-11-30: 405 rows above zero (14 pages), 701 below
# (24 pages), 38 pages of 30 = 1,140 rows, 34 past the boundaries; 7 traders
# lead two portfolios, so 1,099 accepted and 41 deduplicated (34 + 7).
psql_db postgres -q -v v3="$V3" -v v4="$V4" <<'SQL'
SELECT public.outcome_case('v4_holds', 34::smallint, :'v4', :'v4', 'cursor_exhausted', 38, 1140,
  1099, 41, public.sb_block(34::smallint, 405, 701, 7));
SELECT public.outcome_case('v4_moved', 34::smallint, :'v4', :'v4', 'cursor_exhausted', 38, 1140,
  1099, 41, public.sb_block(34::smallint, 405, 701, 7, true));
SELECT public.outcome_case('v4_excluded_only', 34::smallint, :'v4', :'v4', 'cursor_exhausted', 38,
  1140, 1106, 34, public.sb_block(34::smallint, 405, 701, 7));
SELECT public.outcome_case('v4_flag_block', 34::smallint, :'v4', :'v4', 'cursor_exhausted', 3, 6,
  6, 0, public.flag_block(3, 6));
SELECT public.outcome_case('v3_signed_boundary', 36::smallint, :'v3', :'v3', 'cursor_exhausted',
  38, 1140, 1099, 41, public.sb_block(36::smallint, 405, 701, 7));
SELECT public.outcome_case('v3_flag_holds', 35::smallint, :'v3', :'v3', 'cursor_exhausted', 3, 6,
  5, 1, public.flag_block(3, 5));
SELECT public.outcome_case('v3_flag_gap', 35::smallint, :'v3', :'v3', 'cursor_exhausted', 3, 6,
  6, 0, public.flag_block(3, 6, false, true));
SELECT public.outcome_case('v3_flag_moved', 35::smallint, :'v3', :'v3', 'cursor_exhausted', 3, 6,
  6, 0, public.flag_block(3, 6, true));
SQL

# A V4 attempt whose manifest RAW names another contract never becomes an
# outcome: the finish RPC refuses it before any proof is asked.
if psql_db postgres -q -v v3="$V3" -v v4="$V4" >"$ERROR_FILE" 2>&1 <<'SQL'; then
SELECT public.outcome_case('v4_manifest_v3', 34::smallint, :'v4', :'v3', 'cursor_exhausted', 38,
  1140, 1099, 41, public.sb_block(34::smallint, 405, 701, 7));
SQL
  echo "FAIL: a V4 attempt finished with a V3 manifest RAW" >&2
  exit 1
fi
if [[ "$(<"$ERROR_FILE")" != *"population manifest RAW does not match the acquisition attempt"* ]]; then
  echo "FAIL: a V4 attempt with a V3 manifest RAW failed for the wrong reason" >&2
  cat "$ERROR_FILE" >&2
  exit 1
fi
echo "ok: a V4 attempt with a V3 manifest RAW is refused by the finish RPC"

holds_all() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.string_agg(label || '=' || arena.leaderboard_outcome_exhaustion_holds(attempt_seq)::text, ' ' ORDER BY label)
      FROM public.outcome_cases"
}
catalog_state() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.string_agg(item, '|' ORDER BY item)) FROM (
      SELECT 'rel:' || c.oid::regclass::text || ':' || c.relkind::text || ':' || COALESCE(c.relacl::text, '')
        FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'arena'
      UNION ALL
      SELECT 'con:' || conrelid::regclass::text || ':' || conname || ':' || pg_catalog.pg_get_constraintdef(oid)
        FROM pg_catalog.pg_constraint WHERE connamespace = 'arena'::regnamespace
      UNION ALL
      SELECT 'trg:' || tgrelid::regclass::text || ':' || tgname
        FROM pg_catalog.pg_trigger WHERE NOT tgisinternal
      UNION ALL
      SELECT 'fn:' || p.oid::regprocedure::text || ':' || p.proowner::regrole::text || ':' ||
             COALESCE(p.proacl::text, '') || ':' ||
             CASE WHEN p.oid = 'arena.leaderboard_outcome_exhaustion_holds(bigint)'::regprocedure
                  THEN 'replaced' ELSE pg_catalog.md5(p.prosrc) END
        FROM pg_catalog.pg_proc AS p WHERE p.pronamespace = 'arena'::regnamespace
      UNION ALL
      SELECT 'reg:' || pg_catalog.count(*) FROM arena.leaderboard_capture_contracts
      UNION ALL
      SELECT 'exh:' || pg_catalog.count(*) FROM arena.leaderboard_exhaustion_contracts
    ) AS catalog(item)"
}
record_ok() {
  local attempt_id
  attempt_id="$(psql_db postgres -Atqc "SELECT attempt_id FROM public.outcome_cases WHERE label = '$1'")"
  if psql_db postgres -q -c "SELECT attempt_seq FROM arena.record_leaderboard_exhaustion_evidence('$attempt_id')" \
    >"$ERROR_FILE" 2>&1; then
    echo recorded
  elif [[ "$(<"$ERROR_FILE")" == *"has no holding exhaustion evidence"* ]]; then
    echo refused
  else
    cat "$ERROR_FILE" >&2
    exit 1
  fi
}
trust_bound() {
  psql_db postgres -Atqc "
    SELECT trust_bound FROM public.rank_publication_trust_evidence(
      ARRAY[(SELECT snapshot_id FROM public.outcome_cases WHERE label = '$1')]::bigint[])"
}

EXPECTED_BEFORE='v3_flag_gap=false v3_flag_holds=true v3_flag_moved=false v3_signed_boundary=true v4_excluded_only=false v4_flag_block=false v4_holds=false v4_moved=false'
EXPECTED_AFTER='v3_flag_gap=false v3_flag_holds=true v3_flag_moved=false v3_signed_boundary=false v4_excluded_only=false v4_flag_block=false v4_holds=true v4_moved=false'

assert_equal "before the migration: only V3 outcomes can hold" "$EXPECTED_BEFORE" "$(holds_all postgres)"
assert_equal "before the migration: a holding V4 board records no proof" "refused" "$(record_ok v4_holds)"
assert_equal "before the migration: it binds no publication" "f" "$(trust_bound v4_holds)"
CATALOG_BEFORE="$(catalog_state postgres)"
ACL_BEFORE="$(psql_db postgres -Atqc "SELECT proowner::regrole || ':' || COALESCE(proacl::text, '') FROM pg_catalog.pg_proc WHERE oid = '$OUTCOME_HOLDS_SIG'::regprocedure")"

# ── Over another outcome-check body the migration is refused ──
clone_db postgres drifted
psql_db drifted -q -c "CREATE OR REPLACE FUNCTION arena.leaderboard_outcome_exhaustion_holds(p_attempt_seq bigint)
  RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS \$\$ SELECT false \$\$"
expect_target_failure drifted "over another outcome-check body" \
  "V4 exhausted outcomes require the 20261115141050 outcome check body"

# ── The migration ──
psql_db postgres -q -f "$TARGET" >/dev/null
echo "ok: migration applies"
expect_target_failure postgres "replayed" \
  "V4 exhausted outcomes require the 20261115141050 outcome check body"

assert_equal "after the migration: V4 holds only with a holding signed_boundary block; V3 never with one; every other V3 result unchanged" \
  "$EXPECTED_AFTER" "$(holds_all postgres)"
assert_equal "no table, constraint, trigger, registration or other function changed" \
  "$CATALOG_BEFORE" "$(catalog_state postgres)"
assert_equal "the function keeps its owner and ACL" "$ACL_BEFORE" \
  "$(psql_db postgres -Atqc "SELECT proowner::regrole || ':' || COALESCE(proacl::text, '') FROM pg_catalog.pg_proc WHERE oid = '$OUTCOME_HOLDS_SIG'::regprocedure")"

for refused in v4_moved v4_excluded_only v4_flag_block v3_signed_boundary v3_flag_gap; do
  assert_equal "$refused records no proof" "refused" "$(record_ok "$refused")"
  assert_equal "$refused binds no publication" "f" "$(trust_bound "$refused")"
done
assert_equal "a holding V4 signed_boundary board records its proof" "recorded" "$(record_ok v4_holds)"
assert_equal "and binds rank_publication_trust_evidence" "t" "$(trust_bound v4_holds)"
assert_equal "a holding V3 board still records its proof" "recorded" "$(record_ok v3_flag_holds)"
assert_equal "and still binds" "t" "$(trust_bound v3_flag_holds)"

echo "PASS: 20261130140429 V4 exhausted outcomes (signed_boundary) proof"
