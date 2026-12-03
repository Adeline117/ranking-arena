#!/usr/bin/env bash
# PG17 proof for 20261202212443 (postdeploy registration of attempt-bound V3
# capture for bingx_futures, #711). The real metric-trust / attempt-ledger
# chain and the exhaustion chain through 20261130133327 (the
# reported_total_pages validator and proof, registering bitmart_futures) run
# on stub base tables first. This file replaces no function.
#
#   + metric contract, exhaustion contract and V3 capture rows equal the code
#     registry (lib/metric-trust.ts `bingx_futures`,
#     BINGX_FUTURES_LEADERBOARD_EXHAUSTION); expected_count becomes 1012;
#     page_size, windows, status, serving_mode and meta stay; no other source
#     and no earlier contract changes
#   + every native window has exactly its own roi and pnl contract row
#   + the registered declaration is valid, and the proof holds for the probed
#     boards (total 1091 / 1100, 91 / 92 pages of at most 12 rows, fewer rows
#     than the total, the empty page after them, a stable re-read)
#   + it fails for an account listed twice, a total that moves between pages
#     (a recompute mid-pass), rows on the page that must be empty, a page not
#     read, a moved re-read, a page over the page size, and another ending
#   + bingx_futures stays shadow and outside every expected set; sealed
#     serving heads serve the same seasons and rows before and after
#   - a replay, a re-adaptered, non-shadow, inactive, re-paged, re-counted or
#     re-windowed bingx_futures, a missing one, and a validator without
#     reported_total_pages refuse with no write

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261202212443_bingx_futures_attempt_bound_capture_contract.sql"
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

TMP_ROOT="$(mktemp -d /tmp/bitmart-capture-contract-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((44000 + ($$ % 5000)))}"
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

expect_failure() {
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

registry_rows() {
  psql_db "$1" -Atqc "
    SELECT (SELECT count(*) FROM arena.metric_source_contracts) || '/' ||
           (SELECT count(*) FROM arena.leaderboard_capture_contracts) || '/' ||
           (SELECT count(*) FROM arena.leaderboard_exhaustion_contracts)"
}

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
  (36, 'bitmart_futures', 'bitmart', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30}', 20),
  (17, 'bingx_futures', 'bingx', 'active', 'shadow', 'USDT', 'futures', 'local', '{7,30,90}', 12),
  (37, 'signed_board', 'bitget', 'active', 'shadow', 'USDT', 'futures', 'local', '{7,30,90}', 30);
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
-- bitmart_futures as production holds it (read-only 2026-11-30, #712):
-- active/serving/vps_sg, USDT, native {7,30}, derived {90}, page_size 20,
-- expected_count 85, no contract rows.
UPDATE arena.sources SET expected_count = 85, timeframes_derived = '{90}',
       meta = '{"list_order": 5}'
 WHERE slug = 'bitmart_futures';
-- bingx_futures as production holds it (read-only 2026-12-03 04:58Z, #711):
-- active/shadow/local, USDT, native {7,30,90}, derived {}, page_size 12,
-- expected_count 2511, quarantine meta, no contract rows.
UPDATE arena.sources SET expected_count = 2511,
       meta = '{"rank_visibility": "shadow", "rank_visibility_contract": "bingx-ranking-quarantine@1", "blockers": ["population_authority_unverified", "native_window_boundary_unverified", "record_history_completeness_unverified"]}'
 WHERE slug = 'bingx_futures';
GRANT USAGE ON SCHEMA arena TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;
SQL

for migration in \
  20260721120000_metric_trust_shadow_gate.sql \
  20260721150000_metric_trust_raw_artifact_identity.sql \
  20260721180903_metric_rankable_score_inputs_shadow.sql \
  20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql \
  20260722040000_leaderboard_acquisition_manifest_v3_compat.sql \
  20260722042000_leaderboard_terminal_publication_fence.sql \
  20260722050000_metric_trust_attempt_outcome_authority.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# 20261114193017 foundations (20261113110430 shapes), then the real predicate,
# the #477 registrations and the exhaustion registry.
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
  20261115141050_leaderboard_exhaustion_completeness_evidence.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

psql_db postgres -q -f "$MIGRATIONS/20261115160917_public_source_exhaustion_and_total_capture_contracts.sql" >/dev/null

# The exhaustion chain this file replaces the end of: the drift proof, the
# identity-merge proof (registers bitget_cfd), the gtrade root-array
# validator (registers gtrade) and the ranked-snapshot proof (registers
# bitfinex).
for migration in \
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql \
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql \
  20261130113155_gtrade_attempt_bound_capture_contract.sql \
  20261130120413_bitfinex_ranked_snapshot_capture_contract.sql \
  20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# The serving read side (real expected set and serving seasons), so every case
# also runs against sealed-head bookkeeping; the cases below seal heads.
serving_read_side_install postgres

# The reported_total_pages validator and proof (registers bitmart_futures).
# A copy without it proves the refusal when that migration is missing.
"$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres no_validator
psql_db postgres -q -f "$MIGRATIONS/20261130133327_bitmart_attempt_bound_capture_contract.sql" >/dev/null

for db in main adapter_drift serving_drift status_drift page_drift count_drift window_drift derived_drift absent serving; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done
BEFORE="$(registry_rows main)"

other_sources() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
      FROM arena.sources AS source_row WHERE slug <> 'bingx_futures'"
}
other_contracts() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.concat_ws('#',
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c.id) FROM arena.metric_source_contracts AS c
        WHERE c.source_id <> 17),
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c.source_id) FROM arena.leaderboard_capture_contracts AS c
        WHERE c.source_id <> 17),
      (SELECT pg_catalog.string_agg(c::text, '|' ORDER BY c.source_id) FROM arena.leaderboard_exhaustion_contracts AS c
        WHERE c.source_id <> 17)))"
}
bingx_row() {
  psql_db "$1" -Atqc "
    SELECT slug || ':' || adapter_slug || ':' || timeframes_native::text || ':' ||
           timeframes_derived::text || ':' || currency || ':' || page_size::text || ':' ||
           COALESCE(expected_count::text, 'null') || ':' || status || ':' || serving_mode ||
           ':' || fetch_region || ':' || pg_catalog.md5(meta::text)
      FROM arena.sources WHERE slug = 'bingx_futures'"
}
SOURCES_OTHER_BEFORE="$(other_sources main)"
CONTRACTS_OTHER_BEFORE="$(other_contracts main)"
ROW_BEFORE="$(bingx_row main)"

psql_db main -q -f "$TARGET"
AFTER="$(registry_rows main)"

# ── Rows equal the code registry ──

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
import { BINGX_FUTURES_LEADERBOARD_EXHAUSTION, BINGX_LEADERBOARD_PAGE_SIZE } from "./lib/ingest/adapters/bingx"
const contract = getRegisteredMetricSourceContract("bingx_futures")!
const metrics = contract.fields.map((f) => ({
  source: "bingx_futures", version: contract.version, metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: [...f.currencies].sort(),
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))
console.log(JSON.stringify({
  metrics,
  declaration: BINGX_FUTURES_LEADERBOARD_EXHAUSTION,
  page_size: BINGX_LEADERBOARD_PAGE_SIZE,
}))
')"

assert_equal "the code registry holds six bingx_futures metric fields" "6" \
  "$(node -e "console.log(JSON.parse(process.argv[1]).metrics.length)" "$EXPECTED_JSON")"

assert_equal "bingx_futures metric contract rows equal the lib/metric-trust.ts registry" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
WITH actual AS (
  SELECT pg_catalog.jsonb_build_object(
    'source', source_row.slug, 'version', contract.contract_version, 'metric', contract.metric,
    'field_path', contract.field_path, 'provenance', contract.provenance,
    'methodology_version', contract.methodology_version, 'metric_set_id', contract.metric_set_id,
    'timeframes', (SELECT pg_catalog.jsonb_agg(t ORDER BY t) FROM pg_catalog.unnest(contract.timeframes) AS t),
    'value_unit', contract.value_unit,
    'currencies', (SELECT pg_catalog.jsonb_agg(c ORDER BY c) FROM pg_catalog.unnest(contract.currencies) AS c),
    'required_raw_roles', (SELECT pg_catalog.jsonb_agg(r ORDER BY r) FROM pg_catalog.unnest(contract.required_raw_roles) AS r),
    'scope', contract.source_payload_scope,
    'freshness_ms', (EXTRACT(EPOCH FROM contract.max_freshness) * 1000)::bigint,
    'lag_ms', (EXTRACT(EPOCH FROM contract.max_window_end_lag) * 1000)::bigint
  ) AS item
  FROM arena.metric_source_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
  WHERE contract.active AND NOT contract.allow_derived_population
    AND source_row.slug = 'bingx_futures'
),
expected AS (SELECT pg_catalog.jsonb_array_elements((:'expected'::jsonb)->'metrics') AS item)
SELECT (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
   AND NOT EXISTS (SELECT item FROM actual EXCEPT SELECT item FROM expected)
SQL
)"

assert_equal "every native window has exactly its own roi and pnl row" \
  "7:pnl,roi|30:pnl,roi|90:pnl,roi" "$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(w::text || ':' || metrics, '|' ORDER BY w)
    FROM (
      SELECT w, pg_catalog.string_agg(contract.metric, ',' ORDER BY contract.metric) AS metrics
        FROM arena.sources AS source_row
        CROSS JOIN LATERAL pg_catalog.unnest(source_row.timeframes_native) AS w
        JOIN arena.metric_source_contracts AS contract
          ON contract.source_id = source_row.id AND contract.active
         AND w::smallint = ANY (contract.timeframes)
       WHERE source_row.slug = 'bingx_futures'
       GROUP BY w
    ) AS per_window")"

assert_equal "bingx_futures exhaustion contract row equals BINGX_FUTURES_LEADERBOARD_EXHAUSTION" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
SELECT contract.declaration = ((:'expected'::jsonb)->'declaration')
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
 WHERE source_row.slug = 'bingx_futures'
   AND contract.completeness_contract = 'arena.ingest.leaderboard-exhaustion-completeness@1'
SQL
)"

assert_equal "bingx_futures V3 capture is registered" "1" "$(psql_db main -Atqc "
  SELECT count(*)
    FROM arena.leaderboard_capture_contracts AS capture
    JOIN arena.sources AS source_row ON source_row.id = capture.source_id
   WHERE source_row.slug = 'bingx_futures'
     AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
     AND capture.adapter_slug = 'bingx'
     AND capture.attempt_binding_contract = 'arena.ingest.leaderboard-acquisition-attempt-binding@1'
     AND capture.requires_runner_git_sha")"

assert_equal "the registry grows by six metric rows, one capture row and one exhaustion row" \
  "6/1/1" "$(psql_db main -Atqc "
  SELECT (SELECT count(*) FROM arena.metric_source_contracts WHERE source_id = 17) || '/' ||
         (SELECT count(*) FROM arena.leaderboard_capture_contracts WHERE source_id = 17) || '/' ||
         (SELECT count(*) FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 17)")"

PAGE_SIZE="$(node -e "console.log(JSON.parse(process.argv[1]).page_size)" "$EXPECTED_JSON")"
assert_equal "bingx_futures: only expected_count changes (2511 -> 1012)" \
  "${ROW_BEFORE/:2511:/:1012:}" "$(bingx_row main)"
assert_equal "bingx_futures page_size is the adapter's page size" \
  "$PAGE_SIZE" "$(psql_db main -Atqc "SELECT page_size FROM arena.sources WHERE slug = 'bingx_futures'")"
assert_equal "no other source row changes" "$SOURCES_OTHER_BEFORE" "$(other_sources main)"
assert_equal "no earlier contract row changes" "$CONTRACTS_OTHER_BEFORE" "$(other_contracts main)"
assert_equal "every registered declaration is valid" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_exhaustion_contracts AS contract
   WHERE NOT arena.leaderboard_exhaustion_declaration_valid(contract.declaration)")"

# ── The proof against the probed boards ──
#
# bx <rows per page> <total per page, null allowed> [termination] [reread] [distinct]
psql_db main -q <<'SQL'
CREATE SCHEMA proof_fixture;
CREATE FUNCTION proof_fixture.bingx_holds(
  p_rows integer[], p_totals jsonb, p_termination text, p_reread text, p_distinct integer
) RETURNS boolean LANGUAGE plpgsql AS $function$
DECLARE
  v_pages jsonb := '[]'::jsonb;
  v_observed integer := 0;
  v_source_id smallint;
  v_declaration jsonb;
BEGIN
  SELECT contract.source_id, contract.declaration INTO v_source_id, v_declaration
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE source_row.slug = 'bingx_futures';
  FOR i IN 1..pg_catalog.cardinality(p_rows) LOOP
    v_observed := v_observed + p_rows[i];
    v_pages := v_pages || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'ordinal', i,
      'request_sha256', pg_catalog.lpad(pg_catalog.to_hex(i), 64, 'a'),
      'response_sha256', pg_catalog.lpad(pg_catalog.to_hex(i), 64, 'b'),
      'row_count', p_rows[i],
      'row_keys_sha256', CASE WHEN i = 1 THEN pg_catalog.repeat('c', 64)
                              ELSE pg_catalog.lpad(pg_catalog.to_hex(i), 64, 'f') END,
      'end_signal_value', p_totals->(i - 1),
      'version_token_sha256', NULL));
  END LOOP;
  RETURN arena.leaderboard_exhaustion_completeness_holds(
    v_source_id,
    pg_catalog.jsonb_build_object(
      'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
      'declaration', v_declaration,
      'pages', v_pages,
      'row_keys', pg_catalog.jsonb_build_object(
        'observed', v_observed, 'distinct', COALESCE(p_distinct, v_observed),
        'duplicate', v_observed - COALESCE(p_distinct, v_observed)),
      'board_version', pg_catalog.jsonb_build_object(
        'kind', 'first_page_reread',
        'reread', pg_catalog.jsonb_build_object(
          'request_sha256', pg_catalog.lpad('1', 64, 'a'),
          'response_sha256', pg_catalog.lpad('1', 64, 'b'),
          'http_status', 200, 'row_keys_sha256', p_reread))),
    p_termination, pg_catalog.cardinality(p_rows), 'unknown', v_observed,
    COALESCE(p_distinct, v_observed), 0, v_observed - COALESCE(p_distinct, v_observed));
END
$function$;
-- <pages> pages of <rows> rows (the last short by <short>), then one empty page.
CREATE FUNCTION proof_fixture.board(p_pages integer, p_rows integer, p_last integer)
RETURNS integer[] LANGUAGE sql AS $function$
  SELECT pg_catalog.array_agg(CASE WHEN i = p_pages + 1 THEN 0
                                   WHEN i = p_pages THEN p_last ELSE p_rows END ORDER BY i)
    FROM pg_catalog.generate_series(1, p_pages + 1) AS i
$function$;
CREATE FUNCTION proof_fixture.totals(p_pages integer, p_total integer)
RETURNS jsonb LANGUAGE sql AS $function$
  SELECT pg_catalog.jsonb_agg(p_total) FROM pg_catalog.generate_series(1, p_pages) AS i
$function$;
SQL
C64="$(printf 'c%.0s' {1..64})"
D64="$(printf 'd%.0s' {1..64})"
bx() {
  psql_db main -Atqc "SELECT proof_fixture.bingx_holds($1, $2,
    '${3:-empty_page}', '${4:-$C64}', ${5:-NULL})"
}
# Shaped like pass 5 of the 2026-12-03 probe: total 1091, so 91 pages and an
# empty page 92. The fixture spreads 1,002 rows as 90 pages of 11 and one of
# 12 (the probe read 1,012 in pages of 8 to 12): the proof only requires each
# page to hold at most the page size and the rows not to exceed the total, so
# the exact split does not matter to it.
B91="proof_fixture.board(91, 11, 12)"
T92="proof_fixture.totals(92, 1091)"
assert_equal "the probed board (total 1091, 91 pages of at most 12 rows, fewer rows than the total, empty page 92, stable re-read) holds" \
  "t" "$(bx "$B91" "$T92")"
assert_equal "the other clean pass (total 1100, 92 pages, empty page 93) holds" \
  "t" "$(bx "proof_fixture.board(92, 11, 8)" "proof_fixture.totals(93, 1100)")"
assert_equal "an empty page 92 that reports no total holds" "t" \
  "$(bx "$B91" "proof_fixture.totals(91, 1091) || 'null'::jsonb")"
assert_equal "an account listed twice does not hold" "f" "$(bx "$B91" "$T92" empty_page "$C64" 1001)"
assert_equal "a total that moves between pages (a recompute mid-pass) does not hold" "f" \
  "$(bx "$B91" "proof_fixture.totals(49, 1091) || proof_fixture.totals(43, 1090)")"
assert_equal "the probed recompute (1100 for 49 pages, then 1090) does not hold" "f" \
  "$(bx "proof_fixture.board(91, 11, 12)" "proof_fixture.totals(49, 1100) || proof_fixture.totals(43, 1090)" empty_page "$C64" 971)"
assert_equal "rows on the page that must be empty do not hold" "f" \
  "$(bx "proof_fixture.board(91, 11, 12) || ARRAY[3]" "proof_fixture.totals(92, 1091) || '[1091]'::jsonb" short_page)"
assert_equal "rows on that page under degenerate_page do not hold" "f" \
  "$(bx "(proof_fixture.board(91, 11, 12))[1:91] || ARRAY[3]" "$T92" degenerate_page)"
assert_equal "a page the total implies that was not read does not hold" "f" \
  "$(bx "proof_fixture.board(90, 11, 12)" "proof_fixture.totals(91, 1091)")"
assert_equal "a capture that began on the second page and so read one page fewer does not hold" "f" \
  "$(bx "(proof_fixture.board(91, 11, 12))[2:92]" "proof_fixture.totals(91, 1091)")"
assert_equal "a moved re-read does not hold" "f" "$(bx "$B91" "$T92" empty_page "$D64")"
assert_equal "a page holding more rows than the page size does not hold" "f" \
  "$(bx "proof_fixture.board(91, 11, 13)" "$T92")"
assert_equal "more rows than the total do not hold" "f" \
  "$(bx "proof_fixture.board(2, 12, 12)" "proof_fixture.totals(3, 23)")"
for reason in short_page reported_population_reached caller_limit safety_limit upstream_error; do
  assert_equal "a capture ending in $reason does not hold" "f" "$(bx "$B91" "$T92" "$reason")"
done
assert_equal "an empty board does not hold" "f" "$(bx "ARRAY[0]" "'[0]'::jsonb")"

# ── Shadow: outside every expected set, serving unchanged ──

assert_equal "bingx_futures is in no expected set" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.freshness_expected_sources_internal(true) WHERE registry_slug = 'bingx_futures'")"
for season in 7D 30D 90D; do
  serving_seal serving "$season" 3
done
SERVING_BEFORE="$(serving_state serving)"
psql_db serving -q -f "$TARGET"
assert_equal "sealed serving heads serve the same seasons and rows after the registration" \
  "$SERVING_BEFORE" "$(serving_state serving)"
assert_equal "the registration writes no publication isolation" "0:0" "$(psql_db serving -Atqc "
  SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
         (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

# ── Refusals ──

expect_failure main "replay" "bingx capture registration source drift: bingx_futures"
assert_equal "refused replay changes nothing" "$AFTER" "$(registry_rows main)"

refuse_drift() {
  local db="$1" label="$2" change="$3" row_before
  psql_db "$db" -q -c "$change"
  row_before="$(bingx_row "$db")"
  expect_failure "$db" "$label" "bingx capture registration source drift: bingx_futures"
  assert_equal "refused $label leaves no rows and the source as it was" \
    "$BEFORE|$row_before" "$(registry_rows "$db")|$(bingx_row "$db")"
}
refuse_drift adapter_drift "a re-adaptered bingx_futures" \
  "UPDATE arena.sources SET adapter_slug = 'bitget' WHERE slug = 'bingx_futures'"
refuse_drift serving_drift "a serving bingx_futures" \
  "UPDATE arena.sources SET serving_mode = 'serving' WHERE slug = 'bingx_futures'"
refuse_drift status_drift "an inactive bingx_futures" \
  "UPDATE arena.sources SET status = 'inactive' WHERE slug = 'bingx_futures'"
refuse_drift page_drift "a re-paged bingx_futures" \
  "UPDATE arena.sources SET page_size = 20 WHERE slug = 'bingx_futures'"
refuse_drift count_drift "a re-counted bingx_futures" \
  "UPDATE arena.sources SET expected_count = 1012 WHERE slug = 'bingx_futures'"
refuse_drift window_drift "a re-windowed bingx_futures" \
  "UPDATE arena.sources SET timeframes_native = '{30}' WHERE slug = 'bingx_futures'"
refuse_drift derived_drift "a bingx_futures with derived windows" \
  "UPDATE arena.sources SET timeframes_native = '{30}', timeframes_derived = '{7,90}' WHERE slug = 'bingx_futures'"

psql_db absent -q -c "DELETE FROM arena.sources WHERE slug = 'bingx_futures'"
expect_failure absent "a missing bingx_futures" "bingx capture registration source drift: bingx_futures"
assert_equal "refused missing source leaves no rows" "$BEFORE" "$(registry_rows absent)"

NO_VALIDATOR_BEFORE="$(registry_rows no_validator)"
expect_failure no_validator "a validator without reported_total_pages" \
  "bingx capture registration requires the reported_total_pages validator (20261130133327)"
assert_equal "refused missing validator leaves no rows and the source as it was" \
  "$NO_VALIDATOR_BEFORE|$ROW_BEFORE" "$(registry_rows no_validator)|$(bingx_row no_validator)"

# An earlier registration of the source refuses, whichever registry holds it.
"$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres earlier
psql_db earlier -q -c "
  INSERT INTO arena.leaderboard_capture_contracts (
    source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha
  ) VALUES (17, 'arena.ingest.leaderboard-acquisition-manifest@3', 'bingx',
            'arena.ingest.leaderboard-acquisition-attempt-binding@1', true)"
EARLIER_BEFORE="$(registry_rows earlier)"
expect_failure earlier "an earlier bingx_futures registration" \
  "bingx capture registration already exists for: bingx_futures"
assert_equal "refused earlier registration changes nothing" "$EARLIER_BEFORE" "$(registry_rows earlier)"

echo "PASS: bingx_futures attempt-bound capture registration (20261202212443)"
