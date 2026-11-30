#!/usr/bin/env bash
# PG17 proof for 20261130113633 (postdeploy: the signed_boundary exhaustion
# proof, #715). The real metric-trust / attempt-ledger chain, 20261114193017,
# 20261114211033/211034, 20261115141050, 20261118114230, 20261124114433 and
# 20261127101312 run on stub base tables first.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object and migration runs as a NOSUPERUSER postgres role with BYPASSRLS.
#
#   - before 20261127101312, over replaced function bodies, or replayed: refused
#   = no registration changes; every earlier declaration (bitget_spot,
#     bitget_cfd identity_merge, binance_futures drift, binance_web3 page_count
#     + re-read, an okx-shaped token fixture) is judged exactly as before over
#     a grid of completeness blocks recorded before the migration, and every
#     earlier declaration is valid or not exactly as before
#   + the signed_boundary declaration (bitget_futures shape) is valid; with a
#     duplicate allowance, another board version, segment_reread without it,
#     a fallback key elsewhere, extra keys or a malformed value column it is not
#   + the measured bitget_futures boards (7D 491+459, 30D 405+701, 90D
#     588+1,044 rows with ROI above / below zero) hold
#   - a segment without its boundary (either direction), ROI = 0 inside the
#     in-scope run, an order break, a short page before the boundary, a re-read
#     that differs / failed / is missing, a duplicate, accepted / deduplicated /
#     rejected rows that do not match, a reported total, excluded rows that do
#     not make up the observed rows, any termination but
#     cursor_exhausted, malformed segments: refused

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
DRIFT_PROOF="$MIGRATIONS/20261118114230_leaderboard_exhaustion_reported_total_drift.sql"
SPOT_REGISTRATION="$MIGRATIONS/20261124114433_register_bitget_spot_live_board_exhaustion_contract.sql"
CFD="$MIGRATIONS/20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql"
TARGET="$MIGRATIONS/20261130113633_leaderboard_exhaustion_signed_boundary_proof.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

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

TMP_ROOT="$(mktemp -d /tmp/signed-boundary-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((51000 + ($$ % 5000)))}"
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

# Every fixture object and migration runs as the non-superuser postgres role.
psql_db() {
  local db="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d "$db" "$@"
}

psql_admin() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin -d postgres "$@"
}

clone_db() {
  psql_admin -qc "CREATE DATABASE $2 TEMPLATE $1 OWNER postgres;"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1" >&2
    echo "  expected: $2" >&2
    echo "  actual:   $3" >&2
    exit 1
  fi
  echo "ok: $1"
}

contract_rows() {
  psql_db "$1" -Atqc "
    SELECT COALESCE(pg_catalog.string_agg(source_row.slug, ',' ORDER BY source_row.slug), '')
      FROM arena.leaderboard_exhaustion_contracts AS contract
      JOIN arena.sources AS source_row ON source_row.id = contract.source_id"
}

expect_failure() {
  local db="$1" label="$2" expected="$3"
  local before
  before="$(contract_rows "$db")"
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
  assert_equal "$label writes nothing" "$before" "$(contract_rows "$db")"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

psql_admin -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL
if [[ "$(psql_db postgres -Atqc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# Base tables as the 20260610/20260721 foundations shape them; the bitget rows
# are the 20260610223356 seed rows (adapter, windows, currency, page_size).
psql_db postgres -q <<'SQL'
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
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USDT', 'onchain', 'local', '{7,30,90}', 24),
  (3, 'bitget_futures', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30),
  (4, 'bitget_spot', 'bitget', 'active', 'serving', 'USDT', 'spot', 'local', '{7,30,90}', 30),
  (5, 'bitget_cfd', 'bitget', 'active', 'serving', 'USDT', 'cfd', 'local', '{7,30,90}', 30),
  (6, 'signed_board', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30);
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

psql_db postgres -q -f "$DRIFT_PROOF" >/dev/null
psql_db postgres -q -f "$SPOT_REGISTRATION" >/dev/null

# Further registered declarations without identity_merge, as their reviewed
# migrations register them (binance_futures 20261118134500, binance_web3_bsc
# 20261115160917), plus an okx-shaped token contract on bitget_futures (a
# fixture only: bitget_futures is not registered in reality).
psql_db postgres -q <<'SQL'
INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
VALUES
  (1, 'arena.ingest.leaderboard-exhaustion-completeness@1',
   '{"completeness_mode": "exhausted", "list_path": ["data", "list"], "row_key_path": ["leadPortfolioId"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "total"], "max_drift_bps": 100}, "max_duplicate_rows": 200}'),
  (2, 'arena.ingest.leaderboard-exhaustion-completeness@1',
   '{"completeness_mode": "exhausted", "list_path": ["data", "data"], "row_key_path": ["address"], "end_signal": {"kind": "page_count", "path": ["data", "pages"]}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}'),
  (3, 'arena.ingest.leaderboard-exhaustion-completeness@1',
   '{"completeness_mode": "exhausted", "list_path": ["data", "0", "ranks"], "row_key_path": ["uniqueCode"], "end_signal": {"kind": "page_count", "path": ["data", "0", "totalPage"]}, "board_version": {"kind": "token", "path": ["data", "0", "dataVer"]}, "max_duplicate_rows": 0}');
SQL


# ── Before 20261127101312 the migration is refused ──

clone_db postgres before_cfd
psql_db postgres -q -f "$CFD" >/dev/null

# board_holds(source, termination, full pages, last page rows, distinct,
#             total min, max, last, accepted, deduplicated, merge, reread ok,
#             tokens equal)
# builds the completeness block the worker records for a board read in pages
# of 30 (merge NULL: no identity_merge key) and asks
# arena.leaderboard_exhaustion_completeness_holds.
psql_db postgres -q <<'SQL'
CREATE FUNCTION public.board_holds(
  p_source text, p_termination text, p_full_pages integer, p_last_rows integer,
  p_distinct integer, p_total_min integer, p_total_max integer, p_total_last integer,
  p_accepted integer, p_deduplicated integer, p_merge jsonb,
  p_reread_ok boolean DEFAULT true, p_tokens_equal boolean DEFAULT true
) RETURNS boolean
LANGUAGE sql
AS $function$
  WITH declared AS (
    SELECT contract.declaration, source_row.id AS source_id
      FROM arena.leaderboard_exhaustion_contracts AS contract
      JOIN arena.sources AS source_row ON source_row.id = contract.source_id
     WHERE source_row.slug = p_source
  ), page AS (
    SELECT n AS ordinal,
           CASE WHEN n <= p_full_pages THEN 30 ELSE p_last_rows END AS row_count
      FROM pg_catalog.generate_series(1, p_full_pages + 1) AS n
  ), block AS (
    SELECT pg_catalog.jsonb_build_object(
      'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
      'declaration', declared.declaration,
      'pages', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'ordinal', page.ordinal,
                 'request_sha256', pg_catalog.md5('request' || page.ordinal) || pg_catalog.md5('a'),
                 'response_sha256', pg_catalog.md5('response' || page.ordinal) || pg_catalog.md5('b'),
                 'row_count', page.row_count,
                 'row_keys_sha256', pg_catalog.md5('keys' || page.ordinal) || pg_catalog.md5('c'),
                 'end_signal_value',
                   CASE declared.declaration->'end_signal'->>'kind'
                     WHEN 'page_count' THEN pg_catalog.to_jsonb(p_full_pages + 1)
                     ELSE 'null'::jsonb
                   END,
                 'version_token_sha256',
                   CASE WHEN declared.declaration->'board_version'->>'kind' = 'token' THEN
                     pg_catalog.to_jsonb(pg_catalog.md5(
                       CASE WHEN p_tokens_equal OR page.ordinal = 1 THEN 'token' ELSE 'other' END
                     ) || pg_catalog.md5('d'))
                   ELSE 'null'::jsonb END
               ) ORDER BY page.ordinal)
          FROM page
      ),
      'row_keys', pg_catalog.jsonb_build_object(
        'observed', (SELECT pg_catalog.sum(page.row_count)::integer FROM page),
        'distinct', p_distinct,
        'duplicate', (SELECT pg_catalog.sum(page.row_count)::integer FROM page) - p_distinct
      ),
      'board_version',
        CASE declared.declaration->'board_version'->>'kind'
          WHEN 'token' THEN '{"kind": "token"}'::jsonb
          WHEN 'first_page_reread' THEN pg_catalog.jsonb_build_object(
            'kind', 'first_page_reread',
            'reread', pg_catalog.jsonb_build_object(
              'request_sha256', pg_catalog.md5('reread') || pg_catalog.md5('e'),
              'response_sha256', pg_catalog.md5('reread-response') || pg_catalog.md5('f'),
              'http_status', 200,
              'row_keys_sha256',
                CASE WHEN p_reread_ok THEN pg_catalog.md5('keys1') || pg_catalog.md5('c')
                     ELSE pg_catalog.md5('moved') || pg_catalog.md5('c') END
            )
          )
          ELSE pg_catalog.jsonb_build_object(
            'kind', 'reported_total_drift',
            'reported_totals', pg_catalog.jsonb_build_object(
              'min', p_total_min, 'max', p_total_max, 'last', p_total_last
            )
          )
        END
    ) || CASE WHEN p_merge IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('identity_merge', p_merge) END
      AS completeness,
      declared.source_id
      FROM declared
  )
  SELECT COALESCE((
    SELECT arena.leaderboard_exhaustion_completeness_holds(
      block.source_id,
      block.completeness,
      p_termination,
      p_full_pages + 1,
      'unknown',
      (block.completeness->'row_keys'->>'observed')::integer,
      p_accepted,
      0,
      p_deduplicated
    )
    FROM block
  ), false)
$function$;

-- The grid every declaration without identity_merge is judged on, before and
-- after the migration.
CREATE TABLE public.legacy_grid AS
SELECT source_slug, termination, full_pages, last_rows, distinct_rows,
       total_min, total_max, total_last, accepted, deduplicated,
       stable AS reread_ok, stable AS tokens_equal
  FROM pg_catalog.unnest(ARRAY['bitget_spot', 'binance_futures', 'binance_web3_bsc', 'bitget_futures', 'bitget_cfd'])
         AS source_slug,
       pg_catalog.unnest(ARRAY['short_page', 'empty_page', 'reported_page_count_reached',
                               'reported_population_reached']) AS termination,
       (VALUES (180, 14), (180, 0), (6, 11), (89, 0)) AS shape(full_pages, last_rows),
       pg_catalog.unnest(ARRAY[0, 1, 4, 18, 19, 21]) AS duplicate,
       pg_catalog.unnest(ARRAY[0, -1, 2, -20, 20]) AS shift,
       pg_catalog.unnest(ARRAY[0, 1]) AS fact_shift,
       pg_catalog.unnest(ARRAY[true, false]) AS stable,
       LATERAL (
         SELECT full_pages * 30 + last_rows AS observed
       ) AS observed_rows,
       LATERAL (
         SELECT observed - duplicate AS distinct_rows,
                observed + LEAST(shift, 0) AS total_min,
                observed + GREATEST(shift, 0) AS total_max,
                observed + CASE WHEN shift = -20 THEN -20 ELSE 0 END AS total_last,
                observed - duplicate - fact_shift AS accepted,
                duplicate + fact_shift AS deduplicated
       ) AS derived
 WHERE duplicate < full_pages * 30 + last_rows
   AND observed + LEAST(shift, 0) >= 0;
ALTER TABLE public.legacy_grid ADD COLUMN merge jsonb;
UPDATE public.legacy_grid
   SET merge = pg_catalog.jsonb_build_object('identities', accepted, 'merged_rows', deduplicated)
 WHERE source_slug = 'bitget_cfd';
ALTER TABLE public.legacy_grid ADD COLUMN before boolean;
UPDATE public.legacy_grid SET before = public.board_holds(
  source_slug, termination, full_pages, last_rows, distinct_rows, total_min, total_max,
  total_last, accepted, deduplicated, merge, reread_ok, tokens_equal);

-- Declarations valid before the migration, and some that were not.
CREATE TABLE public.legacy_declarations AS
SELECT declaration, arena.leaderboard_exhaustion_declaration_valid(declaration) AS before
  FROM (
    SELECT contract.declaration FROM arena.leaderboard_exhaustion_contracts AS contract
    UNION ALL SELECT '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "flag", "path": ["data", "nextFlag"], "end_values": [false]}, "board_version": {"kind": "token", "path": ["data", "v"]}, "max_duplicate_rows": 0}'::jsonb
    UNION ALL SELECT '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "t"], "max_drift_bps": 101}, "max_duplicate_rows": 0}'::jsonb
    UNION ALL SELECT '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0, "extra": 1}'::jsonb
    UNION ALL SELECT '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0}'::jsonb
  ) AS candidate(declaration);
SQL
assert_equal "the legacy grid exercises holding and refused blocks" "t" "$(psql_db postgres -Atqc "
  SELECT bool_or(before) AND bool_or(NOT before) AND bool_or(before) FILTER (WHERE merge IS NOT NULL)
         AND count(*) > 5000 FROM public.legacy_grid")"
psql_db postgres -Atqc "SELECT count(*) FILTER (WHERE before), count(*) FROM public.legacy_grid" |
  sed 's/^/  legacy grid holding|total: /'
CONTRACTS_BEFORE="$(contract_rows postgres)"
# The bitget_futures shape (#715): a type 2 row keys by portfolioId, a type 1
# row by traderUid; one ranked row per traderUid.
SB_DECL='{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["portfolioId"], "row_key_fallback_path": ["traderUid"], "end_signal": {"kind": "signed_boundary", "value_column": {"list_path": ["itemVoList"], "match_path": ["showColumnCode"], "match_value": "profit_rate", "value_path": ["comparedValue"]}}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0, "identity_merge": {"kind": "best_rank", "identity_path": ["traderUid"]}}'

for db in main drifted_body; do
  clone_db postgres "$db"
done

# ── Migration ──

psql_db main -q -f "$TARGET"
echo "ok: migration applies as a non-superuser"
assert_equal "no registration changes" "$CONTRACTS_BEFORE" "$(contract_rows main)"
assert_equal "the replaced and new functions are owned by postgres" \
  "postgres|postgres|postgres|postgres" "$(psql_db main -Atqc "
  SELECT pg_catalog.string_agg(pg_catalog.pg_get_userbyid(proowner)::text, '|' ORDER BY proname)
    FROM pg_catalog.pg_proc
   WHERE proname IN ('leaderboard_exhaustion_completeness_holds',
                     'leaderboard_exhaustion_declaration_valid',
                     'leaderboard_exhaustion_signed_boundary_holds',
                     'leaderboard_exhaustion_signed_boundary_declaration_valid')")"
assert_equal "no API role may execute them" "false|false|false|false" "$(psql_db main -Atqc "
  SELECT pg_catalog.has_function_privilege('service_role',
           'arena.leaderboard_exhaustion_completeness_holds(smallint,jsonb,text,integer,text,integer,integer,integer,integer)',
           'EXECUTE')
         || '|' ||
         pg_catalog.has_function_privilege('anon',
           'arena.leaderboard_exhaustion_declaration_valid(jsonb)', 'EXECUTE')
         || '|' ||
         pg_catalog.has_function_privilege('service_role',
           'arena.leaderboard_exhaustion_signed_boundary_holds(jsonb,integer,jsonb,text,integer,text,integer,integer,integer,integer)',
           'EXECUTE')
         || '|' ||
         pg_catalog.has_function_privilege('authenticated',
           'arena.leaderboard_exhaustion_signed_boundary_declaration_valid(jsonb)', 'EXECUTE')")"

# ── Every earlier declaration: unchanged ──

assert_equal "every legacy grid block is judged as before" "0" "$(psql_db main -Atqc "
  SELECT pg_catalog.count(*) FROM public.legacy_grid
   WHERE before IS DISTINCT FROM public.board_holds(
     source_slug, termination, full_pages, last_rows, distinct_rows, total_min, total_max,
     total_last, accepted, deduplicated, merge, reread_ok, tokens_equal)")"
assert_equal "every legacy declaration is valid or not as before" "0" "$(psql_db main -Atqc "
  SELECT pg_catalog.count(*) FROM public.legacy_declarations
   WHERE before IS DISTINCT FROM arena.leaderboard_exhaustion_declaration_valid(declaration)")"

# ── signed_boundary declaration validity ──

valid() {
  psql_db main -Atqc "SELECT arena.leaderboard_exhaustion_declaration_valid('$1'::jsonb)"
}
assert_equal "the adapter-shaped signed_boundary declaration is valid" "t" "$(valid "$SB_DECL")"
assert_equal "it is valid without identity_merge and without the fallback key" "t" "$(valid '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "signed_boundary", "value_column": {"list_path": ["itemVoList"], "match_path": ["showColumnCode"], "match_value": "profit_rate", "value_path": ["comparedValue"]}}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0}')"
assert_equal "a duplicate allowance is not valid" "f" \
  "$(valid "${SB_DECL/\"max_duplicate_rows\": 0/\"max_duplicate_rows\": 1}")"
assert_equal "signed_boundary with first_page_reread is not valid" "f" \
  "$(valid "${SB_DECL/\"kind\": \"segment_reread\"/\"kind\": \"first_page_reread\"}")"
assert_equal "segment_reread with short_page is not valid" "f" "$(valid '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "segment_reread"}, "max_duplicate_rows": 0}')"
assert_equal "a fallback row key outside signed_boundary is not valid" "f" "$(valid '{"completeness_mode": "exhausted", "list_path": ["data", "rows"], "row_key_path": ["traderUid"], "row_key_fallback_path": ["portfolioId"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}')"
assert_equal "an extra key is not valid" "f" \
  "$(valid "${SB_DECL/\"max_duplicate_rows\": 0/\"max_duplicate_rows\": 0, \"extra\": 1}")"
assert_equal "an empty match value is not valid" "f" \
  "$(valid "${SB_DECL/\"match_value\": \"profit_rate\"/\"match_value\": \"\"}")"
assert_equal "a value column without its value path is not valid" "f" \
  "$(valid "${SB_DECL/, \"value_path\": \[\"comparedValue\"\]/}")"
assert_equal "an invalid fallback path is not valid" "f" \
  "$(valid "${SB_DECL/\"row_key_fallback_path\": \[\"traderUid\"\]/\"row_key_fallback_path\": []}")"
assert_equal "identity_merge of another kind is not valid" "f" \
  "$(valid "${SB_DECL/best_rank/first_row}")"

# ── signed_boundary completeness (fixture source signed_board) ──

psql_db main -q -v decl="$SB_DECL" <<'SQL'
INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
VALUES (6, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'decl'::jsonb);

-- sb_block(desc in-scope, asc in-scope, edits) builds the block the worker
-- records for a board read in pages of 30: segment 1 then 2, each full
-- in-scope pages then a boundary page; the merge is identities =
-- in-scope - p_merged. Edits (jsonb) tweak one fact:
--   page_edit {ordinal, key, value}   override a page fact
--   reread_edit {position, key, value} override a re-read fact
--   drop_reread true                  drop the last re-read
--   scope_excluded n                  override the excluded rows
--   duplicate n                       n rows of the in-scope rows read twice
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
    'declaration', (SELECT declaration FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 6),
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
    6::smallint,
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
SQL

sb() {
  psql_db main -Atqc "SELECT $1"
}

# Measured 2026-11-30 (rows with ROI above zero / below zero, traders with two portfolios).
assert_equal "7D: 491 + 459 in scope hold" "t" "$(sb "public.sb_holds(public.sb_block(491, 459, 5))")"
assert_equal "30D: 405 + 701 in scope hold" "t" "$(sb "public.sb_holds(public.sb_block(405, 701, 7))")"
assert_equal "90D: 588 + 1,044 in scope hold" "t" "$(sb "public.sb_holds(public.sb_block(588, 1044, 6))")"
assert_equal "a boundary on a segment's first page (one re-read) holds" "t" \
  "$(sb "public.sb_holds(public.sb_block(12, 701, 0))")"
assert_equal "a boundary as the first row of a page holds" "t" \
  "$(sb "public.sb_holds(public.sb_block(60, 30, 0))")"

# Boundary missing.
assert_equal "descending without its boundary (last page wholly in scope) does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 14, \"key\": \"in_scope_rows\", \"value\": 30}, \"page_edit_2\": {\"ordinal\": 14, \"key\": \"leading_in_scope_rows\", \"value\": 30}}'))")"
assert_equal "ascending without its boundary (short last page wholly in scope) does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 38, \"key\": \"row_count\", \"value\": 11}}'))")"
assert_equal "a block with only the descending segment does not hold" "f" "$(sb "
  public.sb_holds(public.sb_block(405, 701, 7)
    || pg_catalog.jsonb_build_object('pages',
         (SELECT pg_catalog.jsonb_agg(page.value ORDER BY page.ordinal)
            FROM pg_catalog.jsonb_array_elements(public.sb_block(405, 701, 7)->'pages')
                 WITH ORDINALITY AS page(value, ordinal)
           WHERE page.value->>'segment' = '1')))")"

# ROI = 0 inside the in-scope run.
assert_equal "an in-scope row after the boundary does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 14, \"key\": \"leading_in_scope_rows\", \"value\": 14}}'))")"
assert_equal "an out-of-scope row before the boundary page does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 4, \"key\": \"leading_in_scope_rows\", \"value\": 10}}'))")"
assert_equal "a page before the boundary with fewer in-scope rows does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 20, \"key\": \"in_scope_rows\", \"value\": 29}}'))")"
assert_equal "an order break does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 20, \"key\": \"order_breaks\", \"value\": 1}}'))")"
assert_equal "a short page before the boundary does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 3, \"key\": \"row_count\", \"value\": 29}}'))")"

# Re-reads.
assert_equal "a re-read listing other in-scope rows does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"reread_edit\": {\"position\": 2, \"key\": \"in_scope_keys_sha256\", \"value\": \"$(printf 'e%.0s' {1..64})\"}}'))")"
assert_equal "a re-read with the boundary elsewhere does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"reread_edit\": {\"position\": 4, \"key\": \"leading_in_scope_rows\", \"value\": 10}}'))")"
assert_equal "a failed re-read does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"reread_edit\": {\"position\": 1, \"key\": \"http_status\", \"value\": 503}}'))")"
assert_equal "a missing re-read does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"drop_reread\": true}'))")"

# Rows and outcome facts.
assert_equal "a row read twice does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"duplicate\": 1}'))")"
assert_equal "accepted rows other than the identities do not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7), p_accepted_shift => -1)")"
assert_equal "deduplicated rows other than the merged rows do not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7), p_deduplicated_shift => 1)")"
assert_equal "deduplicated rows that leave out the excluded rows do not hold" "f" "$(sb "
  public.sb_holds(public.sb_block(405, 701, 7),
    p_deduplicated_shift => -(public.sb_block(405, 701, 7)->'scope'->>'excluded_rows')::integer)")"
assert_equal "a rejected row does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7), p_rejected => 1)")"
assert_equal "a reported total does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7), p_population_state => 'consistent')")"
assert_equal "excluded rows that do not make up the observed rows do not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"scope_excluded\": 0}'))")"
for termination in short_page empty_page reported_page_count_reached caller_limit scope_boundary_reached; do
  assert_equal "termination $termination does not hold" "f" \
    "$(sb "public.sb_holds(public.sb_block(405, 701, 7), p_termination => '$termination')")"
done
assert_equal "a page with an end-signal value does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 2, \"key\": \"end_signal_value\", \"value\": true}}'))")"
assert_equal "a segment page index out of sequence does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 16, \"key\": \"segment_page_index\", \"value\": 3}}'))")"
assert_equal "a descending page after an ascending one does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 16, \"key\": \"segment\", \"value\": 1}}'))")"
assert_equal "a segment other than 1 or 2 does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7, '{\"page_edit\": {\"ordinal\": 16, \"key\": \"segment\", \"value\": 3}}'))")"
assert_equal "a block without scope does not hold" "f" \
  "$(sb "public.sb_holds(public.sb_block(405, 701, 7) - 'scope')")"
assert_equal "a block whose declaration is not the registered one does not hold" "f" "$(sb "
  public.sb_holds(public.sb_block(405, 701, 7)
    || pg_catalog.jsonb_build_object('declaration',
         (public.sb_block(405, 701, 7)->'declaration') - 'row_key_fallback_path'::text))")"
assert_equal "a segmented block for a short_page source does not hold" "f" "$(sb "
  arena.leaderboard_exhaustion_completeness_holds(
    4::smallint, public.sb_block(405, 701, 7), 'cursor_exhausted', 38, 'unknown',
    1140, 1099, 0, 7)")"

# ── Refusals ──

expect_failure main "migration replay" \
  "requires the identity_merge proof bodies (20261127101312)"
expect_failure before_cfd "migration before 20261127101312" \
  "requires the identity_merge proof bodies (20261127101312)"
psql_db drifted_body -q <<'SQL'
CREATE OR REPLACE FUNCTION arena.leaderboard_exhaustion_declaration_valid(p_declaration jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $function$ SELECT true $function$;
SQL
expect_failure drifted_body "migration over a replaced function body" \
  "requires the identity_merge proof bodies (20261127101312)"

echo "signed_boundary exhaustion PG17 proof passed"
