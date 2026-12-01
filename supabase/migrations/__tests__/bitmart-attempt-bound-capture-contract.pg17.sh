#!/usr/bin/env bash
# PG17 proof for 20261130133327 (the reported_total_pages exhausted-
# completeness end signal and the postdeploy attempt-bound V3 registration of
# bitmart_futures, #712). The real metric-trust / attempt-ledger chain,
# 20261114193017, 20261114211033/211034, 20261115141050, 20261115160917,
# 20261118114230, 20261127101312, 20261130113155, 20261130120413 and
# 20261130132622 run on
# stub base tables first.
#
#   + both replaced functions are the 20261130132622 bodies the migration pins
#   + signed_boundary (20261130132622, a fixture contract) judges its measured
#     boards and counterexamples exactly as before the replacement
#   + every registered exhaustion contract (bitget_cfd, gtrade, bitfinex and
#     the 20261115160917 rows) judges a matrix of completeness blocks exactly
#     as before the replacement, and every registered declaration stays valid
#   + metric contract, exhaustion contract and V3 capture rows equal the code
#     registry (lib/metric-trust.ts `bitmart_futures`,
#     BITMART_LEADERBOARD_EXHAUSTION); bitmart_futures becomes native
#     {7,30,90} / derived {} / expected_count 21; nothing else changes
#   + the validator accepts reported_total_pages, not with a drifting total
#   + the proof holds for the probed board (total 98, page size 20, 9/7/2/1/2
#     visible rows, empty page 6) and fails for a page not read, rows past
#     the derived page count, a moved total, a moved re-read, more rows than
#     the total, a page over the page size, a duplicate, or another ending
#   + serving continuity: sealed serving heads serve the same seasons and
#     rows before and after (without the isolation step every season goes
#     dark), bitmart_futures is isolated awaiting its first capture under the
#     head's cohort, and later publications clear or keep that as usual
#   - a replay, an earlier registration, a re-adaptered, non-serving or
#     re-configured bitmart_futures, a missing one, and replaced bodies other
#     than the reviewed ones refuse with no write

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261130133327_bitmart_attempt_bound_capture_contract.sql"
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

# Judgment matrices over every registered exhaustion contract, installed in the
# template so every database below carries them.
psql_db postgres -q <<'SQL'
CREATE SCHEMA proof_fixture;

-- One completeness block for contract p_source_id: p_pages pages (the first
-- p_pages - 1 full at the source page size, the last p_rows rows), every page
-- reporting p_end, evidence shaped as the declaration requires.
CREATE FUNCTION proof_fixture.block_holds(
  p_source_id smallint, p_pages integer, p_rows integer, p_end jsonb,
  p_termination text, p_reread text
) RETURNS boolean LANGUAGE plpgsql AS $function$
DECLARE
  v_declaration jsonb;
  v_page_size integer;
  v_full integer;
  v_observed integer;
  v_pages jsonb := '[]'::jsonb;
  v_block jsonb;
  v_version text;
BEGIN
  SELECT contract.declaration, COALESCE(source_row.page_size, 30)
    INTO v_declaration, v_page_size
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE contract.source_id = p_source_id;
  v_full := v_page_size;
  v_version := v_declaration->'board_version'->>'kind';
  FOR i IN 1..p_pages LOOP
    v_pages := v_pages || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'ordinal', i, 'request_sha256', pg_catalog.repeat('a', 63) || (i % 10)::text,
      'response_sha256', pg_catalog.repeat('b', 63) || (i % 10)::text,
      'row_count', CASE WHEN i < p_pages THEN v_full ELSE p_rows END,
      'row_keys_sha256', pg_catalog.repeat('c', 64),
      'end_signal_value', p_end,
      'version_token_sha256',
        CASE WHEN v_version = 'token' THEN pg_catalog.to_jsonb(pg_catalog.repeat('e', 64))
             ELSE 'null'::jsonb END));
  END LOOP;
  v_observed := (p_pages - 1) * v_full + p_rows;
  v_block := pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', v_declaration,
    'pages', v_pages,
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', v_observed, 'distinct', v_observed, 'duplicate', 0),
    'board_version', CASE v_version
      WHEN 'token' THEN '{"kind": "token"}'::jsonb
      WHEN 'first_page_reread' THEN pg_catalog.jsonb_build_object(
        'kind', 'first_page_reread',
        'reread', pg_catalog.jsonb_build_object(
          'request_sha256', pg_catalog.repeat('a', 63) || '1',
          'response_sha256', pg_catalog.repeat('b', 63) || '1',
          'http_status', 200, 'row_keys_sha256', p_reread))
      ELSE pg_catalog.jsonb_build_object(
        'kind', 'reported_total_drift',
        'reported_totals', pg_catalog.jsonb_build_object(
          'min', v_observed, 'max', v_observed, 'last', v_observed))
    END);
  IF v_declaration ? 'identity_merge' THEN
    v_block := v_block || pg_catalog.jsonb_build_object('identity_merge',
      pg_catalog.jsonb_build_object('identities', v_observed, 'merged_rows', 0));
  END IF;
  IF v_declaration ? 'ranked_snapshot' THEN
    v_block := v_block || pg_catalog.jsonb_build_object('ranked_snapshot',
      pg_catalog.jsonb_build_object(
        'placeholder_rows', 0, 'snapshot_timestamps', 1,
        'latest_timestamp', 1795996800000, 'rank_min', 1,
        'rank_max', v_observed, 'distinct_ranks', v_observed));
  END IF;
  RETURN arena.leaderboard_exhaustion_completeness_holds(
    p_source_id, v_block, p_termination, p_pages, 'unknown',
    v_observed, v_observed, 0, 0);
END
$function$;

CREATE FUNCTION proof_fixture.holds_matrix() RETURNS text LANGUAGE sql AS $function$
  SELECT pg_catalog.string_agg(
    source_row.slug || ':' || pages::text || ':' || rows_case::text || ':' || end_value::text ||
      ':' || termination || ':' || pg_catalog.left(reread, 1) || '=' ||
      proof_fixture.block_holds(source_row.id, pages,
        CASE rows_case WHEN 0 THEN 0 WHEN 1 THEN 1 WHEN 5 THEN 5
          ELSE COALESCE(source_row.page_size, 30) END,
        end_value, termination, reread)::text,
    '|' ORDER BY source_row.slug, pages, rows_case, end_value::text, termination, reread)
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
  CROSS JOIN (VALUES (1), (2)) AS page_case(pages)
  CROSS JOIN (VALUES (0), (1), (5), (-1)) AS row_case(rows_case)
  CROSS JOIN (VALUES ('null'::jsonb), ('false'::jsonb), ('true'::jsonb), ('1'::jsonb),
                     ('2'::jsonb), ('98'::jsonb)) AS end_case(end_value)
  CROSS JOIN (VALUES ('short_page'), ('empty_page'), ('cursor_exhausted'),
                     ('reported_page_count_reached')) AS termination_case(termination)
  CROSS JOIN (VALUES (pg_catalog.repeat('c', 64)), (pg_catalog.repeat('d', 64))) AS reread_case(reread)
$function$;

-- Every registered declaration and variants of it under every end signal and
-- board version that existed before (reported_total_pages is new).
CREATE FUNCTION proof_fixture.validity_matrix() RETURNS text LANGUAGE sql AS $function$
  SELECT pg_catalog.string_agg(
    source_row.slug || ':' || variant.label || '=' ||
      arena.leaderboard_exhaustion_declaration_valid(variant.declaration)::text,
    '|' ORDER BY source_row.slug, variant.label)
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
  CROSS JOIN LATERAL (VALUES
    ('as_registered', contract.declaration),
    ('short_page', pg_catalog.jsonb_set(contract.declaration, '{end_signal}', '{"kind": "short_page"}')),
    ('page_count', pg_catalog.jsonb_set(contract.declaration, '{end_signal}', '{"kind": "page_count", "path": ["data", "pages"]}')),
    ('flag', pg_catalog.jsonb_set(contract.declaration, '{end_signal}', '{"kind": "flag", "path": ["data", "next"], "end_values": [false]}')),
    ('bogus_end', pg_catalog.jsonb_set(contract.declaration, '{end_signal}', '{"kind": "bogus", "path": ["x"]}')),
    ('token', pg_catalog.jsonb_set(contract.declaration, '{board_version}', '{"kind": "token", "path": ["v"]}')),
    ('reread', pg_catalog.jsonb_set(contract.declaration, '{board_version}', '{"kind": "first_page_reread"}')),
    ('drift', pg_catalog.jsonb_set(contract.declaration, '{board_version}', '{"kind": "reported_total_drift", "path": ["t"], "max_drift_bps": 50}')),
    ('dup1', pg_catalog.jsonb_set(contract.declaration, '{max_duplicate_rows}', '1')),
    ('extra_key', contract.declaration || '{"extra": 1}'::jsonb)
  ) AS variant(label, declaration)
$function$;
SQL

# A signed_boundary contract on a fixture source (the bitget_futures shape,
# #715), so the replacement is also proven to keep that proof.
SB_DECL='{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["portfolioId"], "row_key_fallback_path": ["traderUid"], "end_signal": {"kind": "signed_boundary", "value_column": {"list_path": ["itemVoList"], "match_path": ["showColumnCode"], "match_value": "profit_rate", "value_path": ["comparedValue"]}}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0, "identity_merge": {"kind": "best_rank", "identity_path": ["traderUid"]}}'
psql_db postgres -q -v decl="$SB_DECL" <<'SQL'
INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
VALUES (37, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'decl'::jsonb);
CREATE FUNCTION public.sb_block(
  p_desc integer, p_asc integer, p_merged integer, p_edits jsonb DEFAULT '{}'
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
  v_total_in_scope integer := p_desc + p_asc;
  v_duplicate integer := COALESCE((p_edits->>'duplicate')::integer, 0);
  v_distinct integer;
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
      IF p_edits ? 'page_edit' AND (p_edits->'page_edit'->>'ordinal')::integer = v_ordinal THEN
        v_last := v_last || pg_catalog.jsonb_build_object(
          p_edits->'page_edit'->>'key', p_edits->'page_edit'->'value');
      END IF;
      IF p_edits ? 'page_edit_2' AND (p_edits->'page_edit_2'->>'ordinal')::integer = v_ordinal THEN
        v_last := v_last || pg_catalog.jsonb_build_object(
          p_edits->'page_edit_2'->>'key', p_edits->'page_edit_2'->'value');
      END IF;
      v_pages := v_pages || pg_catalog.jsonb_build_array(v_last);
      v_observed := v_observed + (v_last->>'row_count')::integer;
      IF v_first IS NULL THEN
        v_first := v_last;
      END IF;
    END LOOP;
    v_rereads := v_rereads || pg_catalog.jsonb_build_array(v_first);
    IF v_last IS DISTINCT FROM v_first THEN
      v_rereads := v_rereads || pg_catalog.jsonb_build_array(v_last);
    END IF;
  END LOOP;
  -- Re-reads answer what the pages answered.
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'segment', page.value->'segment',
             'segment_page_index', page.value->'segment_page_index',
             'request_sha256', pg_catalog.md5('reread' || page.position) || pg_catalog.md5('e'),
             'response_sha256', pg_catalog.md5('reread-response' || page.position) || pg_catalog.md5('f'),
             'http_status', 200,
             'leading_in_scope_rows', page.value->'leading_in_scope_rows',
             'in_scope_keys_sha256', page.value->'in_scope_keys_sha256'
           ) || CASE
                  WHEN p_edits ? 'reread_edit'
                   AND (p_edits->'reread_edit'->>'position')::integer = page.position
                  THEN pg_catalog.jsonb_build_object(
                    p_edits->'reread_edit'->>'key', p_edits->'reread_edit'->'value')
                  ELSE '{}'::jsonb
                END
           ORDER BY page.position)
    INTO v_rereads
    FROM pg_catalog.jsonb_array_elements(v_rereads) WITH ORDINALITY AS page(value, position);
  IF (p_edits->>'drop_reread')::boolean THEN
    v_rereads := v_rereads - (pg_catalog.jsonb_array_length(v_rereads) - 1);
  END IF;
  v_total_in_scope := (
    SELECT pg_catalog.sum((page.value->>'in_scope_rows')::integer)
      FROM pg_catalog.jsonb_array_elements(v_pages) AS page(value)
  );
  v_distinct := v_total_in_scope - v_duplicate;
  RETURN pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', (SELECT declaration FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 37),
    'pages', v_pages,
    'scope', pg_catalog.jsonb_build_object(
      'in_scope_rows', v_total_in_scope,
      'excluded_rows', COALESCE((p_edits->>'scope_excluded')::integer, v_observed - v_total_in_scope)
    ),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', v_total_in_scope, 'distinct', v_distinct, 'duplicate', v_duplicate
    ),
    'identity_merge', pg_catalog.jsonb_build_object(
      'identities', v_distinct - p_merged, 'merged_rows', p_merged
    ),
    'board_version', pg_catalog.jsonb_build_object('kind', 'segment_reread', 'rereads', v_rereads)
  );
END
$function$;

-- sb_holds: the block judged with outcome facts that match it unless overridden.
CREATE FUNCTION public.sb_holds(
  p_block jsonb,
  p_termination text DEFAULT 'cursor_exhausted',
  p_accepted_shift integer DEFAULT 0,
  p_deduplicated_shift integer DEFAULT 0,
  p_rejected integer DEFAULT 0,
  p_population_state text DEFAULT 'unknown'
) RETURNS boolean
LANGUAGE sql
AS $function$
  SELECT arena.leaderboard_exhaustion_completeness_holds(
    37::smallint,
    p_block,
    p_termination,
    pg_catalog.jsonb_array_length(p_block->'pages'),
    p_population_state,
    (SELECT pg_catalog.sum((page.value->>'row_count')::integer)::integer
       FROM pg_catalog.jsonb_array_elements(p_block->'pages') AS page(value)),
    (p_block->'identity_merge'->>'identities')::integer + p_accepted_shift,
    p_rejected,
    (p_block->'identity_merge'->>'merged_rows')::integer
      + (p_block->'scope'->>'excluded_rows')::integer + p_deduplicated_shift
  )
$function$;
CREATE FUNCTION public.signed_cases() RETURNS text LANGUAGE sql AS $function$
  SELECT pg_catalog.concat_ws('|',
    '7d=' || public.sb_holds(public.sb_block(491, 459, 5)),
    '30d=' || public.sb_holds(public.sb_block(405, 701, 7)),
    '90d=' || public.sb_holds(public.sb_block(588, 1044, 6)),
    'first_page_boundary=' || public.sb_holds(public.sb_block(12, 701, 0)),
    'no_desc_boundary=' || public.sb_holds(public.sb_block(405, 701, 7,
      '{"page_edit": {"ordinal": 14, "key": "in_scope_rows", "value": 30}, "page_edit_2": {"ordinal": 14, "key": "leading_in_scope_rows", "value": 30}}')),
    'zero_inside_run=' || public.sb_holds(public.sb_block(405, 701, 7,
      '{"page_edit": {"ordinal": 14, "key": "leading_in_scope_rows", "value": 14}}')),
    'reread_moved=' || public.sb_holds(public.sb_block(405, 701, 7,
      '{"reread_edit": {"position": 4, "key": "leading_in_scope_rows", "value": 10}}')),
    'dedup_only_merged=' || public.sb_holds(public.sb_block(405, 701, 7),
      p_deduplicated_shift => -(public.sb_block(405, 701, 7)->'scope'->>'excluded_rows')::integer),
    'other_termination=' || public.sb_holds(public.sb_block(405, 701, 7), p_termination => 'empty_page'))
$function$;
SQL

for db in main replay_db adapter_drift serving_drift page_drift count_drift window_drift absent body_drift proof_drift serving serving_unfixed no_heads; do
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
pinned() {
  grep -o "IS DISTINCT FROM '[0-9a-f]\{64\}'" "$TARGET" | sed -n "${1}p" | grep -o '[0-9a-f]\{64\}'
}
echo "validator body before: $(prosrc_sha main "$VALIDATOR_SIG")"
echo "proof body before:     $(prosrc_sha main "$HOLDS_SIG")"
assert_equal "the replaced validator is the 20261130132622 body the migration pins" \
  "$(pinned 1)" "$(prosrc_sha main "$VALIDATOR_SIG")"
assert_equal "the replaced proof is the 20261130132622 body the migration pins" \
  "$(pinned 2)" "$(prosrc_sha main "$HOLDS_SIG")"

CONTRACTS_REGISTERED="$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug, ',' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id")"
echo "registered exhaustion contracts: $CONTRACTS_REGISTERED"
HOLDS_BEFORE="$(psql_db main -Atqc "SELECT proof_fixture.holds_matrix()")"
VALID_BEFORE="$(psql_db main -Atqc "SELECT proof_fixture.validity_matrix()")"
HOLDING_CASES="$(tr '|' '\n' <<<"$HOLDS_BEFORE" | grep -c '=true$' || true)"
echo "holds matrix: $(tr '|' '\n' <<<"$HOLDS_BEFORE" | wc -l | tr -d ' ') cases, $HOLDING_CASES holding"
if ((HOLDING_CASES == 0)); then
  echo "FAIL: the judgment matrix never holds, so it proves nothing" >&2
  exit 1
fi

SOURCES_OTHER_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'bitmart_futures'")"
CONTRACTS_BEFORE="$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug || '=' || contract.declaration::text, '|' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id")"

SIGNED_BEFORE="$(psql_db main -Atqc "SELECT public.signed_cases()")"
assert_equal "signed_boundary holds for the measured boards and refuses its counterexamples" \
  "7d=true|30d=true|90d=true|first_page_boundary=true|no_desc_boundary=false|zero_inside_run=false|reread_moved=false|dedup_only_merged=false|other_termination=false" \
  "$SIGNED_BEFORE"

psql_db main -q -f "$TARGET"
echo "ok: migration applies"
assert_equal "signed_boundary judges every case exactly as before" \
  "$SIGNED_BEFORE" "$(psql_db main -Atqc "SELECT public.signed_cases()")"

# ── Registered sources judge exactly as before ──

assert_equal "every earlier exhaustion contract judges the block matrix exactly as before" \
  "$HOLDS_BEFORE" \
  "$(psql_db main -Atqc "
    SELECT proof_fixture.holds_matrix()" | tr '|' '\n' | grep -v '^bitmart_futures:' | paste -sd'|' -)"
assert_equal "every earlier declaration and its variants validate exactly as before" \
  "$VALID_BEFORE" \
  "$(psql_db main -Atqc "
    SELECT proof_fixture.validity_matrix()" | tr '|' '\n' | grep -v '^bitmart_futures:' | paste -sd'|' -)"
assert_equal "earlier exhaustion contracts are untouched" "$CONTRACTS_BEFORE" "$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(source_row.slug || '=' || contract.declaration::text, '|' ORDER BY source_row.slug)
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE source_row.slug <> 'bitmart_futures'")"
assert_equal "every registered contract stays valid" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_exhaustion_contracts
   WHERE NOT arena.leaderboard_exhaustion_declaration_valid(declaration)")"
assert_equal "the replaced functions keep owner, volatility and search_path" \
  "postgres:s:{\"search_path=pg_catalog, pg_temp\"}|postgres:i:{\"search_path=pg_catalog, pg_temp\"}" \
  "$(psql_db main -Atqc "
    SELECT string_agg(proowner::regrole::text || ':' || provolatile::text || ':' || proconfig::text, '|' ORDER BY proname)
      FROM pg_catalog.pg_proc
     WHERE oid IN ('$VALIDATOR_SIG'::pg_catalog.regprocedure, '$HOLDS_SIG'::pg_catalog.regprocedure)")"

# ── Rows equal the code registry ──

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
import { BITMART_LEADERBOARD_EXHAUSTION, BITMART_LEADERBOARD_PAGE_SIZE } from "./lib/ingest/adapters/bitmart"
const contract = getRegisteredMetricSourceContract("bitmart_futures")!
const metrics = contract.fields.map((f) => ({
  source: "bitmart_futures", version: contract.version, metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: [...f.currencies].sort(),
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))
console.log(JSON.stringify({
  metrics,
  declaration: BITMART_LEADERBOARD_EXHAUSTION,
  page_size: BITMART_LEADERBOARD_PAGE_SIZE,
}))
')"

assert_equal "bitmart_futures metric contract rows equal the lib/metric-trust.ts registry" "t" "$(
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
    AND source_row.slug = 'bitmart_futures'
),
expected AS (SELECT pg_catalog.jsonb_array_elements((:'expected'::jsonb)->'metrics') AS item)
SELECT (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
SQL
)"

assert_equal "bitmart_futures exhaustion contract row equals BITMART_LEADERBOARD_EXHAUSTION" "t" "$(
  psql_db main -Atq -v expected="$EXPECTED_JSON" <<'SQL'
SELECT contract.declaration = ((:'expected'::jsonb)->'declaration')
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
 WHERE source_row.slug = 'bitmart_futures'
   AND contract.completeness_contract = 'arena.ingest.leaderboard-exhaustion-completeness@1'
SQL
)"

assert_equal "bitmart_futures V3 capture is registered" "1" "$(psql_db main -Atqc "
  SELECT count(*)
    FROM arena.leaderboard_capture_contracts AS capture
    JOIN arena.sources AS source_row ON source_row.id = capture.source_id
   WHERE source_row.slug = 'bitmart_futures'
     AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
     AND capture.adapter_slug = 'bitmart'
     AND capture.attempt_binding_contract = 'arena.ingest.leaderboard-acquisition-attempt-binding@1'
     AND capture.requires_runner_git_sha")"

assert_equal "bitmart_futures: three native windows, visible-row count, everything else as it was" \
  "bitmart_futures:{7,30,90}:{}:USDT:$(node -e "console.log(JSON.parse(process.argv[1]).page_size)" "$EXPECTED_JSON"):21:active:serving:vps_sg" \
  "$(psql_db main -Atqc "
    SELECT slug || ':' || timeframes_native::text || ':' || timeframes_derived::text || ':' ||
           currency || ':' || page_size::text || ':' || COALESCE(expected_count::text, 'null') ||
           ':' || status || ':' || serving_mode || ':' || fetch_region
      FROM arena.sources WHERE slug = 'bitmart_futures'")"
assert_equal "no other source row changes" "$SOURCES_OTHER_BEFORE" "$(psql_db main -Atqc "
  SELECT pg_catalog.md5(pg_catalog.string_agg(source_row::text, '|' ORDER BY source_row.id))
    FROM arena.sources AS source_row WHERE slug <> 'bitmart_futures'")"

# ── The validator ──

valid() {
  psql_db main -Atq -v declaration="$1" <<<"SELECT arena.leaderboard_exhaustion_declaration_valid(:'declaration'::jsonb)"
}
DECL="$(node -e "console.log(JSON.stringify(JSON.parse(process.argv[1]).declaration))" "$EXPECTED_JSON")"
variant() {
  node -e "const d = JSON.parse(process.argv[1]); $1; console.log(JSON.stringify(d))" "$DECL"
}
assert_equal "the bitmart_futures declaration is valid" "t" "$(valid "$DECL")"
assert_equal "reported_total_pages with a version token is valid" "t" \
  "$(valid "$(variant 'd.board_version = { kind: "token", path: ["v"] }')")"
assert_equal "reported_total_pages with a drifting total is invalid" "f" \
  "$(valid "$(variant 'd.board_version = { kind: "reported_total_drift", path: ["data", "total"], max_drift_bps: 0 }')")"
assert_equal "reported_total_pages with an empty path is invalid" "f" \
  "$(valid "$(variant 'd.end_signal.path = []')")"
assert_equal "reported_total_pages without a path is invalid" "f" \
  "$(valid "$(variant 'delete d.end_signal.path')")"
assert_equal "reported_total_pages with an unknown key is invalid" "f" \
  "$(valid "$(variant 'd.end_signal.extra = 1')")"

# ── The proof against captured boards ──
#
# bm <rows per page> <total per page, null allowed> [termination] [reread] [distinct]
psql_db main -q <<'SQL'
CREATE FUNCTION proof_fixture.bitmart_holds(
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
   WHERE source_row.slug = 'bitmart_futures';
  FOR i IN 1..pg_catalog.cardinality(p_rows) LOOP
    v_observed := v_observed + p_rows[i];
    v_pages := v_pages || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'ordinal', i, 'request_sha256', pg_catalog.repeat('a', 63) || (i % 10)::text,
      'response_sha256', pg_catalog.repeat('b', 63) || (i % 10)::text,
      'row_count', p_rows[i],
      'row_keys_sha256', CASE WHEN i = 1 THEN pg_catalog.repeat('c', 64)
                              ELSE pg_catalog.repeat('f', 63) || (i % 10)::text END,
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
          'request_sha256', pg_catalog.repeat('a', 63) || '1',
          'response_sha256', pg_catalog.repeat('b', 63) || '1',
          'http_status', 200, 'row_keys_sha256', p_reread))),
    p_termination, pg_catalog.cardinality(p_rows), 'unknown', v_observed,
    COALESCE(p_distinct, v_observed), 0, v_observed - COALESCE(p_distinct, v_observed));
END
$function$;
SQL
C64="$(printf 'c%.0s' {1..64})"
D64="$(printf 'd%.0s' {1..64})"
bm() {
  psql_db main -Atqc "SELECT proof_fixture.bitmart_holds('$1'::integer[], '$2'::jsonb,
    '${3:-empty_page}', '${4:-$C64}', ${5:-NULL})"
}
T6='[98, 98, 98, 98, 98, 98]'
assert_equal "the probed board (total 98, 9/7/2/1/2 rows, empty page 6, stable re-read) holds" \
  "t" "$(bm '{9,7,2,1,2,0}' "$T6")"
assert_equal "an empty page 6 that reports no total holds" "t" \
  "$(bm '{9,7,2,1,2,0}' '[98, 98, 98, 98, 98, null]')"
assert_equal "an empty page inside the derived page count holds" "t" \
  "$(bm '{9,7,0,3,2,0}' "$T6")"
assert_equal "every row visible, the total filling the last page, holds" "t" \
  "$(bm '{20,20,0}' '[40, 40, 40]')"
assert_equal "a page the total implies that was not read does not hold" "f" \
  "$(bm '{9,7,2,1,0}' '[98, 98, 98, 98, 98]')"
assert_equal "rows on the page past the derived count do not hold" "f" \
  "$(bm '{9,7,2,1,2,1}' "$T6")"
assert_equal "rows past the derived count under degenerate_page do not hold" "f" \
  "$(bm '{9,7,2,1,2,1}' "$T6" degenerate_page)"
assert_equal "a page read past the empty page does not hold" "f" \
  "$(bm '{9,7,2,1,2,0,0}' '[98, 98, 98, 98, 98, 98, 98]')"
assert_equal "a moved re-read does not hold" "f" "$(bm '{9,7,2,1,2,0}' "$T6" empty_page "$D64")"
assert_equal "a total that moves between pages does not hold" "f" \
  "$(bm '{9,7,2,1,2,0}' '[98, 98, 99, 98, 98, 98]')"
assert_equal "a moved total on the empty page does not hold" "f" \
  "$(bm '{9,7,2,1,2,0}' '[98, 98, 98, 98, 98, 97]')"
assert_equal "a page inside the board without a total does not hold" "f" \
  "$(bm '{9,7,2,1,2,0}' '[98, 98, null, 98, 98, 98]')"
assert_equal "a total given as a string does not hold" "f" \
  "$(bm '{9,7,2,1,2,0}' '["98", "98", "98", "98", "98", "98"]')"
assert_equal "more rows than the total do not hold" "f" "$(bm '{20,3,0}' '[22, 22, 22]')"
assert_equal "a page holding more rows than the page size does not hold" "f" \
  "$(bm '{21,0}' '[20, 20]')"
assert_equal "a master listed twice does not hold" "f" "$(bm '{9,7,2,1,2,0}' "$T6" empty_page "$C64" 20)"
for reason in short_page reported_page_count_reached cursor_exhausted caller_limit; do
  assert_equal "a capture ending in $reason does not hold" "f" "$(bm '{9,7,2,1,2,0}' "$T6" "$reason")"
done
assert_equal "an empty board does not hold" "f" "$(bm '{0}' '[0]')"

# ── Serving continuity (2026-11-29 P0) ──

assert_equal "bitmart_futures is now expected in every season" \
  "30D:bitmart_futures|7D:bitmart_futures|90D:bitmart_futures" "$(psql_db main -Atqc "
    SELECT string_agg(season_id || ':' || filter_source, '|' ORDER BY season_id COLLATE \"C\")
      FROM arena.freshness_expected_sources_internal(false) WHERE registry_slug = 'bitmart_futures'")"

for season in 7D 30D 90D; do
  serving_seal serving "$season" 3
  serving_seal serving_unfixed "$season" 3
done
SERVING_BEFORE="$(serving_state serving)"
echo "serving before: $SERVING_BEFORE"

UNFIXED="$TMP_ROOT/unfixed.sql"
awk '
  /^-- BEGIN serving continuity$/ || /^  -- BEGIN serving continuity postflight$/ { skip = 1 }
  !skip { print }
  /^-- END serving continuity$/ || /^  -- END serving continuity postflight$/ { skip = 0 }
' "$TARGET" >"$UNFIXED"
psql_db serving_unfixed -q -f "$UNFIXED"
assert_equal "without the isolation step the registration empties every season" \
  "30D:none|7D:none|90D:none" "$(serving_state serving_unfixed)"

psql_db serving -q -f "$TARGET"
assert_equal "with it, the same seasons serve the same number of public rows" \
  "$SERVING_BEFORE" "$(serving_state serving)"
assert_equal "bitmart is isolated awaiting its first capture in every season, under the head's cohort" \
  "30D:bitmart_futures:{awaiting_first_capture}:true|7D:bitmart_futures:{awaiting_first_capture}:true|90D:bitmart_futures:{awaiting_first_capture}:true" \
  "$(psql_db serving -Atqc "
    SELECT string_agg(isolation.season_id || ':' || isolation.filter_source || ':' ||
                      isolation.reasons::text || ':' ||
                      (isolation.score_cohort_id = head.score_cohort_id)::text,
                      '|' ORDER BY isolation.season_id COLLATE \"C\")
      FROM arena.leaderboard_publication_source_isolations AS isolation
      JOIN arena.public_ranked_leaderboard_serving_heads AS head USING (season_id)")"
assert_equal "one 'isolated' event per season" "3:isolated:awaiting_first_capture" \
  "$(psql_db serving -Atqc "
    SELECT count(*) || ':' || string_agg(DISTINCT action, ',') || ':' ||
           string_agg(DISTINCT pg_catalog.array_to_string(reasons, ','), ',')
      FROM arena.leaderboard_publication_source_isolation_events WHERE filter_source = 'bitmart_futures'")"
assert_equal "the expected set equals every serving head again" "0" \
  "$(psql_db serving -Atqc "
    SELECT count(*)
      FROM arena.public_ranked_leaderboard_serving_heads AS head
      JOIN public.arena_freshness_expected_sources() AS expected USING (season_id)
     WHERE NOT (expected.filter_source = ANY (head.expected_sources))")"

# Next publication without fresh bitmart evidence keeps it isolated; one with
# fresh evidence lifts the isolation and serves it.
serving_seal serving 7D 4 '{bitmart_futures}'
assert_equal "a publication that keeps bitmart isolated still serves the season" \
  "7D:bitmart_futures:true" "$(psql_db serving -Atqc "
    SELECT '7D:' || isolation.filter_source || ':' ||
           (isolation.score_cohort_id = head.score_cohort_id)::text
      FROM arena.leaderboard_publication_source_isolations AS isolation
      JOIN arena.public_ranked_leaderboard_serving_heads AS head USING (season_id)
     WHERE isolation.season_id = '7D'")"
assert_equal "the 7D season still serves" "yes" "$(serving_state serving | tr '|' '\n' | grep -q '^7D:[0-9]' && echo yes)"
serving_seal serving 30D 4
assert_equal "a publication with fresh bitmart evidence lifts the isolation and serves bitmart" \
  "4:0" "$(psql_db serving -Atqc "
    SELECT (SELECT count(*) FROM public.public_ranked_leaderboard
             WHERE season_id = '30D' AND source = 'bitmart_futures') ||
           ':' || (SELECT count(*) FROM arena.leaderboard_publication_source_isolations
                    WHERE season_id = '30D')")"

psql_db no_heads -q -f "$TARGET"
assert_equal "no serving head, no isolation" "0:0" \
  "$(psql_db no_heads -Atqc "
    SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
           (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

# ── Refusals ──

AFTER="$(registry_rows main)"
expect_failure main "replay" "bitmart capture registration requires the 20261130132622 validator and proof"
assert_equal "refused replay changes nothing" "$AFTER" "$(registry_rows main)"

psql_db replay_db -q -c "
  INSERT INTO arena.leaderboard_capture_contracts (source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha)
  SELECT id, 'arena.ingest.leaderboard-acquisition-manifest@3', 'bitmart',
         'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
    FROM arena.sources WHERE slug = 'bitmart_futures'"
REPLAY_BEFORE="$(registry_rows replay_db)"
expect_failure replay_db "an earlier bitmart registration" \
  "bitmart capture registration already exists for: bitmart_futures"
assert_equal "refused earlier registration changes nothing" "$REPLAY_BEFORE" "$(registry_rows replay_db)"

refuse_drift() {
  local db="$1" label="$2" sql="$3"
  psql_db "$db" -q -c "$sql"
  local source_before
  source_before="$(psql_db "$db" -Atqc "SELECT md5(string_agg(s::text, '|' ORDER BY id)) FROM arena.sources AS s")"
  expect_failure "$db" "$label" "bitmart capture registration source drift: bitmart_futures"
  assert_equal "refused $label leaves no rows and the source as it was" \
    "$BEFORE:$source_before" \
    "$(registry_rows "$db"):$(psql_db "$db" -Atqc "SELECT md5(string_agg(s::text, '|' ORDER BY id)) FROM arena.sources AS s")"
}
refuse_drift adapter_drift "adapter drift" \
  "UPDATE arena.sources SET adapter_slug = 'bitmart_v1' WHERE slug = 'bitmart_futures'"
refuse_drift serving_drift "a shadow bitmart" \
  "UPDATE arena.sources SET serving_mode = 'shadow' WHERE slug = 'bitmart_futures'"
refuse_drift page_drift "another page size" \
  "UPDATE arena.sources SET page_size = 50 WHERE slug = 'bitmart_futures'"
refuse_drift count_drift "another expected_count" \
  "UPDATE arena.sources SET expected_count = 60 WHERE slug = 'bitmart_futures'"
refuse_drift window_drift "other windows" \
  "UPDATE arena.sources SET timeframes_native = '{7,30,90}', timeframes_derived = '{}' WHERE slug = 'bitmart_futures'"
refuse_drift absent "a missing bitmart" "DELETE FROM arena.sources WHERE slug = 'bitmart_futures'"

psql_db body_drift -q -c "
  CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
  RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT true \$function\$"
expect_failure body_drift "a validator other than the reviewed body" \
  "bitmart capture registration requires the 20261130132622 validator and proof"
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
  "bitmart capture registration requires the 20261130132622 validator and proof"
assert_equal "refused proof drift leaves no rows" "$BEFORE" "$(registry_rows proof_drift)"

echo "bitmart_futures attempt-bound capture contract PG17 proof passed"
