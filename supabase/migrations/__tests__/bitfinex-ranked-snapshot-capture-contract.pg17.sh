#!/usr/bin/env bash
# PG17 proof for 20261130120413 (the ranked-snapshot exhausted-completeness
# proof and the postdeploy attempt-bound V3 registration of bitfinex, #731).
# The real metric-trust / attempt-ledger chain, 20261114193017,
# 20261114211033/211034, 20261115141050, 20261115160917, 20261118114230,
# 20261127101312 and 20261130113155 run on stub base tables first.
#
#   + the replaced validator is the 20261130113155 body and the replaced
#     proof is byte-for-byte the production body (sha256 of prosrc as read
#     from production 2026-11-30)
#   + metric contract, exhaustion contract and V3 capture rows equal the code
#     registry (lib/metric-trust.ts `bitfinex`, BITFINEX_LEADERBOARD_EXHAUSTION)
#     and page_size becomes BITFINEX_LEADERBOARD_PAGE_SIZE; nothing else changes
#   + the validator accepts ranked_snapshot only with short_page, re-read and
#     max_duplicate_rows 0; every earlier contract stays valid
#   + the proof holds for the measured snapshot (204 rows, ranks 1..204, 22
#     anonymous placeholders, 182 traders) and fails for a rank gap, a rank
#     not starting at 1, a repeated rank, two snapshots, a trader listed
#     twice, placeholders not matching the deduplicated rows, a rejected row,
#     a page at the ceiling, a moved re-read, or missing snapshot evidence
#   + earlier declarations judge exactly as before (gtrade cases)
#   + bitfinex stays shadow and outside every expected set; sealed serving
#     heads serve the same seasons and rows before and after
#   - a replay, an earlier registration, a re-adaptered, non-shadow or
#     re-configured bitfinex, a missing bitfinex, and replaced bodies other
#     than the reviewed ones refuse with no write

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261130120413_bitfinex_ranked_snapshot_capture_contract.sql"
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

TMP_ROOT="$(mktemp -d /tmp/bitfinex-ranked-snapshot-pg17.XXXXXX)"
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
  (33, 'bitfinex', 'bitfinex', 'active', 'shadow', 'USD', 'futures', 'local', '{7,30}', 250);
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
# identity-merge proof (registers bitget_cfd) and the gtrade root-array
# validator (registers gtrade).
for migration in \
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql \
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql \
  20261130113155_gtrade_attempt_bound_capture_contract.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# The serving read side (real expected set and serving seasons), so every case
# also runs against sealed-head bookkeeping; the cases below seal heads.
serving_read_side_install postgres

for db in main replay_db adapter_drift serving_drift page_drift absent body_drift proof_drift serving; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done
BEFORE="$(registry_rows main)"

prosrc_sha() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
      FROM pg_catalog.pg_proc WHERE oid = '$2'::pg_catalog.regprocedure"
}
VALIDATOR_SIG='arena.leaderboard_exhaustion_declaration_valid(jsonb)'
HOLDS_SIG='arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)'
echo "validator body before: $(prosrc_sha main "$VALIDATOR_SIG")"
assert_equal "the replaced proof is the production 20261127101312 body" \
  "5741d6148010aae3ec9c2170dc19c8e82c37582ea0608bd7215afa339681d6e3" \
  "$(prosrc_sha main "$HOLDS_SIG")"
assert_equal "the replaced validator is the body the migration pins" \
  "$(grep -o "IS DISTINCT FROM '[0-9a-f]\{64\}'" "$TARGET" | head -1 | grep -o '[0-9a-f]\{64\}')" \
  "$(prosrc_sha main "$VALIDATOR_SIG")"

# ── Earlier declarations before the replacement (gtrade) ──

C64="$(printf 'c%.0s' {1..64})"
D64="$(printf 'd%.0s' {1..64})"
gtrade_holds() {
  local db="$1" reread_keys="$2" row_count="$3"
  psql_db "$db" -Atq -v reread_keys="$reread_keys" -v row_count="$row_count" <<'SQL'
SELECT arena.leaderboard_exhaustion_completeness_holds(
  contract.source_id,
  pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', contract.declaration,
    'pages', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'ordinal', 1, 'request_sha256', pg_catalog.repeat('a', 64),
      'response_sha256', pg_catalog.repeat('b', 64), 'row_count', (:'row_count')::integer,
      'row_keys_sha256', pg_catalog.repeat('c', 64),
      'version_token_sha256', NULL, 'end_signal_value', NULL)),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', (:'row_count')::integer, 'distinct', (:'row_count')::integer, 'duplicate', 0),
    'board_version', pg_catalog.jsonb_build_object(
      'kind', 'first_page_reread',
      'reread', pg_catalog.jsonb_build_object(
        'request_sha256', pg_catalog.repeat('a', 64),
        'response_sha256', pg_catalog.repeat('b', 64),
        'http_status', 200, 'row_keys_sha256', :'reread_keys'))),
  'short_page', 1, 'unknown', (:'row_count')::integer, (:'row_count')::integer, 0, 0)
FROM arena.leaderboard_exhaustion_contracts AS contract
JOIN arena.sources AS source_row ON source_row.id = contract.source_id
WHERE source_row.slug = 'gtrade'
SQL
}
GTRADE_BEFORE="$(gtrade_holds main "$C64" 25)$(gtrade_holds main "$D64" 25)$(gtrade_holds main "$C64" 1000)"
assert_equal "gtrade judges t/f/f before the replacement" "tff" "$GTRADE_BEFORE"

SOURCES_OTHER_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'bitfinex'")"
CONTRACTS_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug || '=' || contract.declaration::text, '|' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id")"

psql_db main -q -f "$TARGET"
echo "ok: migration applies"

# ── Rows equal the code registry ──

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
import { BITFINEX_LEADERBOARD_EXHAUSTION, BITFINEX_LEADERBOARD_PAGE_SIZE } from "./lib/ingest/adapters/bitfinex"
const contract = getRegisteredMetricSourceContract("bitfinex")!
const metrics = contract.fields.map((f) => ({
  source: "bitfinex", version: contract.version, metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: [...f.currencies].sort(),
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))
console.log(JSON.stringify({
  metrics,
  declaration: BITFINEX_LEADERBOARD_EXHAUSTION,
  page_size: BITFINEX_LEADERBOARD_PAGE_SIZE,
}))
')"

assert_equal "bitfinex metric contract rows equal the lib/metric-trust.ts registry" "t" "$(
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
  WHERE contract.active AND NOT contract.allow_derived_population AND source_row.slug = 'bitfinex'
),
expected AS (SELECT pg_catalog.jsonb_array_elements((:'expected'::jsonb)->'metrics') AS item)
SELECT (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
SQL
)"

assert_equal "bitfinex exhaustion contract row equals BITFINEX_LEADERBOARD_EXHAUSTION" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
SELECT contract.declaration = ((:'expected'::jsonb)->'declaration')
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
 WHERE source_row.slug = 'bitfinex'
SQL
)"

assert_equal "bitfinex V3 capture is registered" "1" "$(psql_db main -Atqc "
  SELECT count(*)
    FROM arena.leaderboard_capture_contracts AS capture
    JOIN arena.sources AS source_row ON source_row.id = capture.source_id
   WHERE source_row.slug = 'bitfinex'
     AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
     AND capture.adapter_slug = 'bitfinex'
     AND capture.requires_runner_git_sha")"

assert_equal "bitfinex page_size is the request limit, everything else as it was" \
  "bitfinex:{7,30}:USD:$(node -e "console.log(JSON.parse(process.argv[1]).page_size)" "$EXPECTED_JSON"):211:active:shadow:local" \
  "$(psql_db main -Atqc "
    SELECT slug || ':' || timeframes_native::text || ':' || currency || ':' ||
           page_size::text || ':' || COALESCE(expected_count::text, 'null') || ':' ||
           status || ':' || serving_mode || ':' || fetch_region
      FROM arena.sources WHERE slug = 'bitfinex'")"
assert_equal "no other source row changes" "$SOURCES_OTHER_BEFORE" "$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'bitfinex'")"
assert_equal "earlier exhaustion contracts are untouched" "$CONTRACTS_BEFORE" "$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug || '=' || contract.declaration::text, '|' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE source_row.slug <> 'bitfinex'")"
assert_equal "the replaced functions keep owner, volatility and search_path" \
  "postgres:s:{\"search_path=pg_catalog, pg_temp\"}|postgres:i:{\"search_path=pg_catalog, pg_temp\"}" \
  "$(psql_db main -Atqc "
    SELECT string_agg(proowner::regrole::text || ':' || provolatile::text || ':' || proconfig::text, '|' ORDER BY proname)
      FROM pg_catalog.pg_proc
     WHERE oid IN ('$VALIDATOR_SIG'::pg_catalog.regprocedure, '$HOLDS_SIG'::pg_catalog.regprocedure)")"

# ── The validator ──

valid() {
  psql_db main -Atq -v declaration="$1" <<<"SELECT arena.leaderboard_exhaustion_declaration_valid(:'declaration'::jsonb)"
}
DECL="$(node -e "console.log(JSON.stringify(JSON.parse(process.argv[1]).declaration))" "$EXPECTED_JSON")"
variant() {
  node -e "const d = JSON.parse(process.argv[1]); $2; console.log(JSON.stringify(d))" "$DECL"
}
assert_equal "the bitfinex declaration is valid" "t" "$(valid "$DECL")"
assert_equal "ranked_snapshot with a duplicate allowance is invalid" "f" \
  "$(valid "$(variant x 'd.max_duplicate_rows = 1')")"
assert_equal "ranked_snapshot with a page-count end is invalid" "f" \
  "$(valid "$(variant x 'd.end_signal = { kind: "page_count", path: ["p"] }')")"
assert_equal "ranked_snapshot with a version token is invalid" "f" \
  "$(valid "$(variant x 'd.board_version = { kind: "token", path: ["v"] }')")"
assert_equal "ranked_snapshot with identity_merge is invalid" "f" \
  "$(valid "$(variant x 'd.identity_merge = { kind: "best_rank", identity_path: ["2"] }')")"
assert_equal "ranked_snapshot without placeholder keys is invalid" "f" \
  "$(valid "$(variant x 'd.ranked_snapshot.placeholder_keys = []')")"
assert_equal "ranked_snapshot with an unknown key is invalid" "f" \
  "$(valid "$(variant x 'd.ranked_snapshot.extra = 1')")"
assert_equal "ranked_snapshot of another kind is invalid" "f" \
  "$(valid "$(variant x 'd.ranked_snapshot.kind = "dense_rank"')")"
assert_equal "ranked_snapshot with an empty rank path is invalid" "f" \
  "$(valid "$(variant x 'd.ranked_snapshot.rank_path = []')")"
assert_equal "every registered contract stays valid" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_exhaustion_contracts
   WHERE NOT arena.leaderboard_exhaustion_declaration_valid(declaration)")"

# ── The proof against captured snapshots ──
#
# snap <rows> <placeholders> <distinct identities> <accepted> <dedup> <rejected>
#      <timestamps> <rank_min> <rank_max> <distinct_ranks> [reread keys] [latest ts]
#      [termination]
# One page of <rows> rows (short against page_size 2500 unless rows >= 2500).
psql_db main -q <<'SQL'
CREATE FUNCTION public.bitfinex_snapshot_holds(
  p_rows integer, p_placeholders integer, p_distinct integer, p_accepted integer,
  p_dedup integer, p_rejected integer, p_timestamps integer, p_rank_min integer,
  p_rank_max integer, p_distinct_ranks integer, p_reread_keys text, p_latest jsonb,
  p_termination text, p_with_snapshot boolean
) RETURNS boolean
LANGUAGE sql
AS $function$
  SELECT arena.leaderboard_exhaustion_completeness_holds(
    contract.source_id,
    pg_catalog.jsonb_build_object(
      'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
      'declaration', contract.declaration,
      'pages', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'ordinal', 1, 'request_sha256', pg_catalog.repeat('a', 64),
        'response_sha256', pg_catalog.repeat('b', 64), 'row_count', p_rows,
        'row_keys_sha256', pg_catalog.repeat('c', 64),
        'version_token_sha256', NULL, 'end_signal_value', NULL)),
      'row_keys', pg_catalog.jsonb_build_object(
        'observed', p_rows - p_placeholders, 'distinct', p_distinct,
        'duplicate', p_rows - p_placeholders - p_distinct),
      'board_version', pg_catalog.jsonb_build_object(
        'kind', 'first_page_reread',
        'reread', pg_catalog.jsonb_build_object(
          'request_sha256', pg_catalog.repeat('a', 64),
          'response_sha256', pg_catalog.repeat('b', 64),
          'http_status', 200, 'row_keys_sha256', p_reread_keys))
    ) || CASE WHEN p_with_snapshot THEN pg_catalog.jsonb_build_object(
      'ranked_snapshot', pg_catalog.jsonb_build_object(
        'placeholder_rows', p_placeholders, 'snapshot_timestamps', p_timestamps,
        'latest_timestamp', p_latest, 'rank_min', p_rank_min, 'rank_max', p_rank_max,
        'distinct_ranks', p_distinct_ranks)) ELSE '{}'::jsonb END,
    p_termination, 1, 'unknown', p_rows, p_accepted, p_rejected, p_dedup)
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
  WHERE source_row.slug = 'bitfinex'
$function$;
SQL
TS_JSON='1795996800000'
snap() {
  psql_db main -Atqc "SELECT public.bitfinex_snapshot_holds($1, $2, $3, $4, $5, $6, $7, $8, $9, ${10},
    '${11:-$C64}', '${12:-$TS_JSON}'::jsonb, '${13:-short_page}', ${14:-true})"
}

assert_equal "the measured snapshot (204 rows, 22 anonymous, 182 traders) holds" "t" \
  "$(snap 204 22 182 182 22 0 1 1 204 204)"
assert_equal "a snapshot without placeholders holds" "t" "$(snap 204 0 204 204 0 0 1 1 204 204)"
assert_equal "a rank gap (ranks up to 205) does not hold" "f" "$(snap 204 22 182 182 22 0 1 1 205 204)"
assert_equal "ranks not starting at 1 do not hold" "f" "$(snap 204 22 182 182 22 0 1 2 205 204)"
assert_equal "a repeated rank does not hold" "f" "$(snap 204 22 182 182 22 0 1 1 204 203)"
assert_equal "rows from two snapshots do not hold" "f" "$(snap 204 22 182 182 22 0 2 1 204 204)"
assert_equal "a trader listed twice does not hold" "f" "$(snap 204 22 181 181 23 0 1 1 204 204)"
assert_equal "placeholders that do not match the deduplicated rows do not hold" "f" \
  "$(snap 204 22 182 181 23 0 1 1 204 204)"
assert_equal "a rejected row does not hold" "f" "$(snap 204 22 182 181 22 1 1 1 204 204)"
assert_equal "a page at the 2500-row ceiling does not hold" "f" \
  "$(snap 2500 22 2478 2478 22 0 1 1 2500 2500)"
assert_equal "a moved re-read does not hold" "f" "$(snap 204 22 182 182 22 0 1 1 204 204 "$D64")"
assert_equal "a zero snapshot timestamp does not hold" "f" "$(snap 204 22 182 182 22 0 1 1 204 204 "$C64" 0)"
assert_equal "a block without snapshot evidence does not hold" "f" \
  "$(snap 204 22 182 182 22 0 1 1 204 204 "$C64" "$TS_JSON" short_page false)"
assert_equal "an empty board does not hold" "f" "$(snap 0 0 0 0 0 0 0 0 0 0 "$C64" "$TS_JSON" empty_page)"

assert_equal "gtrade judges exactly as before the replacement" "$GTRADE_BEFORE" \
  "$(gtrade_holds main "$C64" 25)$(gtrade_holds main "$D64" 25)$(gtrade_holds main "$C64" 1000)"

# ── Shadow: outside every expected set, serving unchanged ──

assert_equal "bitfinex is in no expected set" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.freshness_expected_sources_internal(true) WHERE registry_slug = 'bitfinex'")"

for season in 7D 30D 90D; do
  serving_seal serving "$season" 3
done
SERVING_BEFORE="$(serving_state serving)"
echo "serving before: $SERVING_BEFORE"
psql_db serving -q -f "$TARGET"
assert_equal "the same seasons serve the same number of public rows" \
  "$SERVING_BEFORE" "$(serving_state serving)"
assert_equal "no publication isolation is written" "0:0" "$(psql_db serving -Atqc "
  SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
         (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

# ── Refusals ──

AFTER="$(registry_rows main)"
expect_failure main "replay" "bitfinex capture registration requires the 20261130113155 validator"
assert_equal "refused replay changes nothing" "$AFTER" "$(registry_rows main)"

psql_db replay_db -q -c "
  INSERT INTO arena.leaderboard_capture_contracts (source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha)
  SELECT id, 'arena.ingest.leaderboard-acquisition-manifest@3', 'bitfinex',
         'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
    FROM arena.sources WHERE slug = 'bitfinex'"
REPLAY_BEFORE="$(registry_rows replay_db)"
expect_failure replay_db "an earlier bitfinex registration" "bitfinex capture registration already exists for: bitfinex"
assert_equal "refused earlier registration changes nothing" "$REPLAY_BEFORE" "$(registry_rows replay_db)"

psql_db adapter_drift -q -c "UPDATE arena.sources SET adapter_slug = 'bitfinex_v1' WHERE slug = 'bitfinex'"
expect_failure adapter_drift "adapter drift" "bitfinex capture registration source drift: bitfinex"
assert_equal "refused adapter drift leaves no rows" "$BEFORE" "$(registry_rows adapter_drift)"

psql_db serving_drift -q -c "UPDATE arena.sources SET serving_mode = 'serving' WHERE slug = 'bitfinex'"
expect_failure serving_drift "a serving bitfinex (would need serving continuity)" \
  "bitfinex capture registration source drift: bitfinex"
assert_equal "refused serving drift leaves no rows" "$BEFORE" "$(registry_rows serving_drift)"

psql_db page_drift -q -c "UPDATE arena.sources SET page_size = 100 WHERE slug = 'bitfinex'"
expect_failure page_drift "unexpected page_size" "bitfinex capture registration source drift: bitfinex"
assert_equal "refused page drift leaves the source configuration" "$BEFORE:100" \
  "$(registry_rows page_drift):$(psql_db page_drift -Atqc "SELECT page_size FROM arena.sources WHERE slug = 'bitfinex'")"

psql_db absent -q -c "DELETE FROM arena.sources WHERE slug = 'bitfinex'"
expect_failure absent "a missing bitfinex" "bitfinex capture registration source drift: bitfinex"
assert_equal "refused missing source leaves no rows" "$BEFORE" "$(registry_rows absent)"

psql_db body_drift -q -c "
  CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT true \$function\$"
expect_failure body_drift "a validator other than the reviewed body" \
  "bitfinex capture registration requires the 20261130113155 validator"
assert_equal "refused validator drift leaves no rows" "$BEFORE" "$(registry_rows body_drift)"

psql_db proof_drift -q -c "
  CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_completeness_holds(
    p_source_id smallint, p_completeness jsonb, p_termination_reason text,
    p_source_page_count integer, p_population_report_state text,
    p_observed_population integer, p_accepted_population integer,
    p_rejected_row_count integer, p_deduplicated_row_count integer)
  RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
  AS \$function\$ BEGIN RETURN true; END \$function\$"
expect_failure proof_drift "a proof other than the reviewed body" \
  "bitfinex capture registration requires the 20261130113155 validator and the 20261127101312 proof"
assert_equal "refused proof drift leaves no rows" "$BEFORE" "$(registry_rows proof_drift)"

echo "bitfinex ranked-snapshot capture contract PG17 proof passed"
