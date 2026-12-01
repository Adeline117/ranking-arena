#!/usr/bin/env bash
# PG17 proof for 20261201005542 (postdeploy: bitget_futures registers its
# attempt-bound V4 capture with the signed_boundary exhaustion contract, #805).
# The real chain runs on stub base tables: the attempt ledger and metric-trust
# authority (20260721120000..20260722050000), the V4 admission
# (20260729012000), the publication predicate and exhaustion registry
# (20261114193017..20261115160917), the exhaustion chain through
# 20261130120413, the signed_boundary proof 20261130132622, the bitmart
# registration 20261130133327 (the validator it leaves) and the V4 outcome
# check 20261130140429, with the serving read side installed.
#
#   + the registered declaration is exactly BITGET_FUTURES_LEADERBOARD_EXHAUSTION
#     (lib/ingest/adapters/bitget, read with tsx) and valid; the only capture
#     row is manifest@4 with the attempt binding the worker selects; the
#     source enters the expected set
#   + the measured boards (7D 491+459, 30D 405+701, 90D 588+1,044 with 5/7/6
#     merged traders) hold under the registered contract, a moved re-read does
#     not; before the migration none holds (no contract)
#   + count_shift_ack 7/30/90 = 945/1,099/1,626, every other meta key kept
#   + every other source, capture row, exhaustion row and metric row unchanged
#   + the worker start gate's own registry query (attempt-bound-capture-
#     readiness.ts) returns the bot pair plus an exact bitget_futures row, and
#     the gate accepts it
#   + serving continuity: sealed serving heads serve the same seasons and rows
#     before and after (without the isolation step every season goes dark);
#     bitget_futures is isolated awaiting its first capture under the head's
#     cohort; later publications keep or lift that as usual
#   - a replay, an earlier capture or exhaustion registration, an existing
#     count acknowledgement, a missing or re-configured bitget_futures, another
#     V4 registration, and a database without the V4 outcome check refuse with
#     no write

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261201005542_register_bitget_futures_signed_boundary_v4_capture_contract.sql"
READINESS_TS="$ROOT_DIR/worker/src/ingest/attempt-bound-capture-readiness.ts"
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

TMP_ROOT="$(mktemp -d /tmp/bitget-futures-v4-registration-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((54000 + ($$ % 5000)))}"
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

clone_db() {
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T "$1" "$2"
}

# Every row a refused run could have written, and the source rows themselves.
catalog_state() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.concat_ws('|',
      (SELECT pg_catalog.string_agg(c::text, ',' ORDER BY c.source_id, c.capture_contract)
         FROM arena.leaderboard_capture_contracts AS c),
      (SELECT pg_catalog.string_agg(c.source_id || '=' || c.declaration::text, ',' ORDER BY c.source_id)
         FROM arena.leaderboard_exhaustion_contracts AS c),
      (SELECT pg_catalog.string_agg(c.id::text, ',' ORDER BY c.id)
         FROM arena.metric_source_contracts AS c),
      (SELECT pg_catalog.string_agg(s::text, ',' ORDER BY s.id) FROM arena.sources AS s),
      (SELECT pg_catalog.count(*)::text FROM arena.leaderboard_publication_source_isolations),
      (SELECT pg_catalog.count(*)::text FROM arena.leaderboard_publication_source_isolation_events)))"
}

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

# Base tables as the 20260610/20260721 foundations shape them; the sources are
# the 20260610223356 seed rows (adapter, windows, currency, page_size, product
# type, trader kind, pagination, exchange, cadence).
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;

CREATE TABLE arena.exchanges (
  id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL
);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture'), (2, 'bitget', 'Bitget');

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
  page_size int,
  exchange_id int NOT NULL DEFAULT 1 REFERENCES arena.exchanges(id),
  trader_kind_scope text NOT NULL DEFAULT 'human',
  pagination_kind text DEFAULT 'numeric',
  cadence_tier_a interval NOT NULL DEFAULT '5 hours',
  expected_count int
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
  fetch_region, timeframes_native, page_size, exchange_id
) VALUES
  (1, 'binance_futures', 'binance', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30,90}', 20, 1),
  (2, 'binance_web3_bsc', 'binance_web3', 'active', 'serving', 'USDT', 'onchain', 'local', '{7,30,90}', 24, 1),
  (3, 'bitget_futures', 'bitget', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 30, 2),
  (4, 'bitget_spot', 'bitget', 'active', 'serving', 'USDT', 'spot', 'local', '{7,30,90}', 30, 2),
  (5, 'bitget_cfd', 'bitget', 'active', 'serving', 'USDT', 'cfd', 'local', '{7,30,90}', 30, 2),
  (6, 'kucoin_futures', 'kucoin', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30,90}', 12, 1),
  (7, 'okx_futures', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL, 1),
  (8, 'okx_spot', 'okx', 'blocked_pending_vps', 'legacy', 'USDT', 'spot', 'vps_sg', '{7,30,90}', NULL, 1),
  (9, 'toobit_futures', 'toobit', 'blocked_pending_vps', 'legacy', 'USDT', 'futures', 'vps_sg', '{7,30,90}', NULL, 1),
  (10, 'xt_futures', 'xt', 'inactive', 'legacy', 'USDT', 'futures', 'local', '{7,30,90}', 10, 1),
  (11, 'xt_spot', 'xt', 'inactive', 'legacy', 'USDT', 'spot', 'local', '{7,30,90}', 10, 1),
  (12, 'lbank_futures', 'lbank', 'active', 'serving', 'USDT', 'futures', 'local', '{7,30}', 20, 1),
  (13, 'gmx', 'gmx', 'active', 'serving', 'USDC', 'onchain', 'local', '{7,30,90}', 20, 1),
  (32, 'gtrade', 'gtrade', 'active', 'shadow', 'USDC', 'onchain', 'local', '{7,30,90}', 25, 1),
  (33, 'bitfinex', 'bitfinex', 'active', 'shadow', 'USD', 'futures', 'local', '{7,30}', 250, 1),
  (36, 'bitmart_futures', 'bitmart', 'active', 'serving', 'USDT', 'futures', 'vps_sg', '{7,30}', 20, 1);
-- bitget_futures as the 20260610223356 seed made it (expected_count 1860,
-- boardKey futures); the count acknowledgement merges into this meta.
UPDATE arena.sources
   SET expected_count = 1860,
       meta = '{"boardKey": "futures", "positions_delay_hours": 1, "copier_as_of_from_page": true}'
 WHERE slug = 'bitget_futures';
UPDATE arena.sources
   SET expected_count = 60,
       meta = '{"pnl_basis_board": "gmx_period_realized_net", "roi_basis_board": "max_capital_usd", "pnl_contract_version": 2}'
 WHERE slug = 'gmx';
UPDATE arena.sources SET expected_count = 25, meta = '{"chain_id": "42161"}'
 WHERE slug = 'gtrade';
UPDATE arena.sources SET expected_count = 211,
       meta = '{"symbol": "tGLOBAL", "board_key": "plu_diff"}'
 WHERE slug = 'bitfinex';
-- bitmart_futures as 20261130133327 expects it.
UPDATE arena.sources SET expected_count = 85, timeframes_derived = '{90}',
       meta = '{"list_order": 5}'
 WHERE slug = 'bitmart_futures';
-- The two canonical Bitget bot sources the V4 admission (20260729012000)
-- and the worker start gate require.
INSERT INTO arena.sources (
  id, slug, adapter_slug, status, serving_mode, currency, product_type, fetch_region,
  timeframes_native, page_size, trader_kind_scope, pagination_kind, meta, exchange_id
) VALUES
  (40, 'bitget_bots_futures', 'bitget_bots', 'active', 'serving', 'USDT', 'futures', 'local',
   '{30}', 20, 'bot', 'numeric', '{"boards":["futures_grid","futures_martingale"]}', 2),
  (41, 'bitget_bots_spot', 'bitget_bots', 'active', 'serving', 'USDT', 'spot', 'local',
   '{30}', 20, 'bot', 'numeric', '{"boards":["spot_grid","spot_martingale"]}', 2);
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
  20260722050000_metric_trust_attempt_outcome_authority.sql \
  20260729012000_partitioned_bot_acquisition_manifest_v4.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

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
  20261130113155_gtrade_attempt_bound_capture_contract.sql \
  20261130120413_bitfinex_ranked_snapshot_capture_contract.sql \
  20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done
serving_read_side_install postgres
psql_db postgres -q -f "$MIGRATIONS/20261130133327_bitmart_attempt_bound_capture_contract.sql" >/dev/null

# A database without the V4 outcome check (20261130140429).
clone_db postgres before_v4_outcome
psql_db postgres -q -f "$MIGRATIONS/20261130140429_leaderboard_outcome_exhaustion_holds_accepts_v4.sql" >/dev/null

prosrc_sha() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc, 'UTF8')), 'hex')
      FROM pg_catalog.pg_proc WHERE oid = '$2'::pg_catalog.regprocedure"
}
assert_equal "the V4 outcome check is the 20261130140429 body the migration pins" \
  "$(grep -o "IS DISTINCT FROM '[0-9a-f]\{64\}'" "$TARGET" | head -1 | grep -o '[0-9a-f]\{64\}')" \
  "$(prosrc_sha postgres 'arena.leaderboard_outcome_exhaustion_holds(bigint)')"

# signed_boundary blocks for bitget_futures (source 3), built as the worker
# builds them (two segments, first and boundary pages re-read); the
# declaration is passed in so the same block is judged before and after.
psql_db postgres -q <<'SQL'
CREATE FUNCTION public.sb_block(
  p_declaration jsonb, p_desc integer, p_asc integer, p_merged integer,
  p_reread_moved boolean DEFAULT false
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
             'leading_in_scope_rows',
               CASE WHEN p_reread_moved AND page.position = 2
                    THEN pg_catalog.to_jsonb((page.value->>'leading_in_scope_rows')::integer - 1)
                    ELSE page.value->'leading_in_scope_rows' END,
             'in_scope_keys_sha256', page.value->'in_scope_keys_sha256'
           )
           ORDER BY page.position)
    INTO v_rereads
    FROM pg_catalog.jsonb_array_elements(v_rereads) WITH ORDINALITY AS page(value, position);
  RETURN pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', p_declaration,
    'pages', v_pages,
    'scope', pg_catalog.jsonb_build_object(
      'in_scope_rows', p_desc + p_asc,
      'excluded_rows', v_observed - (p_desc + p_asc)
    ),
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', p_desc + p_asc, 'distinct', p_desc + p_asc, 'duplicate', 0
    ),
    'identity_merge', pg_catalog.jsonb_build_object(
      'identities', p_desc + p_asc - p_merged, 'merged_rows', p_merged
    ),
    'board_version', pg_catalog.jsonb_build_object('kind', 'segment_reread', 'rereads', v_rereads)
  );
END
$function$;

CREATE FUNCTION public.sb_holds(p_block jsonb) RETURNS boolean
LANGUAGE sql
AS $function$
  SELECT arena.leaderboard_exhaustion_completeness_holds(
    3::smallint,
    p_block,
    'cursor_exhausted',
    pg_catalog.jsonb_array_length(p_block->'pages'),
    'unknown',
    (SELECT pg_catalog.sum((page.value->>'row_count')::integer)::integer
       FROM pg_catalog.jsonb_array_elements(p_block->'pages') AS page(value)),
    (p_block->'identity_merge'->>'identities')::integer,
    0,
    (p_block->'identity_merge'->>'merged_rows')::integer
      + (p_block->'scope'->>'excluded_rows')::integer
  )
$function$;
SQL

for db in main replay_db capture_exists exhaustion_exists ack_exists absent adapter_drift \
  shadow_drift page_drift window_drift boards_drift other_v4 serving serving_unfixed no_heads; do
  clone_db postgres "$db"
done

EXPECTED_DECL="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { BITGET_FUTURES_LEADERBOARD_EXHAUSTION } from "./lib/ingest/adapters/bitget"
console.log(JSON.stringify(BITGET_FUTURES_LEADERBOARD_EXHAUSTION))
')"
echo "code registry declaration: $EXPECTED_DECL"

board_cases() {
  psql_db "$1" -Atq -v decl="$EXPECTED_DECL" <<'SQL'
SELECT pg_catalog.concat_ws('|',
  '7d=' || public.sb_holds(public.sb_block(:'decl'::jsonb, 491, 459, 5)),
  '30d=' || public.sb_holds(public.sb_block(:'decl'::jsonb, 405, 701, 7)),
  '90d=' || public.sb_holds(public.sb_block(:'decl'::jsonb, 588, 1044, 6)),
  'reread_moved=' || public.sb_holds(public.sb_block(:'decl'::jsonb, 405, 701, 7, true)))
SQL
}

other_state() {
  psql_db "$1" -Atqc "
    SELECT pg_catalog.md5(pg_catalog.concat_ws('|',
      (SELECT pg_catalog.string_agg(s::text, ',' ORDER BY s.id)
         FROM arena.sources AS s WHERE s.slug <> 'bitget_futures'),
      (SELECT pg_catalog.string_agg(c::text, ',' ORDER BY c.source_id, c.capture_contract)
         FROM arena.leaderboard_capture_contracts AS c WHERE c.source_id <> 3),
      (SELECT pg_catalog.string_agg(c::text, ',' ORDER BY c.source_id)
         FROM arena.leaderboard_exhaustion_contracts AS c WHERE c.source_id <> 3),
      (SELECT pg_catalog.string_agg(c::text, ',' ORDER BY c.id)
         FROM arena.metric_source_contracts AS c)))"
}

# ── Before ──

assert_equal "before: bitget_futures is not in the expected set (unsupported)" "0" \
  "$(psql_db main -Atqc "SELECT count(*) FROM arena.freshness_expected_sources_internal(false) WHERE registry_slug = 'bitget_futures'")"
assert_equal "before: no measured board holds (no registered contract)" \
  "7d=false|30d=false|90d=false|reread_moved=false" "$(board_cases main)"
OTHER_BEFORE="$(other_state main)"

# ── The migration ──

psql_db main -q -f "$TARGET"
echo "ok: migration applies"

assert_equal "the registered declaration is exactly BITGET_FUTURES_LEADERBOARD_EXHAUSTION and valid" \
  "t:t:arena.ingest.leaderboard-exhaustion-completeness@1" \
  "$(psql_db main -Atq -v decl="$EXPECTED_DECL" <<'SQL'
SELECT (contract.declaration = :'decl'::jsonb)::text::char || ':' ||
       arena.leaderboard_exhaustion_declaration_valid(contract.declaration)::text::char || ':' ||
       contract.completeness_contract
  FROM arena.leaderboard_exhaustion_contracts AS contract
 WHERE contract.source_id = 3
SQL
)"
assert_equal "the only capture row is the V4 one the worker selects" \
  "arena.ingest.leaderboard-acquisition-manifest@4:bitget:arena.ingest.leaderboard-acquisition-attempt-binding@1:true:true" \
  "$(psql_db main -Atqc "
    SELECT string_agg(capture_contract || ':' || adapter_slug || ':' || attempt_binding_contract || ':' ||
                      requires_runner_git_sha::text || ':' ||
                      arena.leaderboard_capture_contract_registered(3, 'bitget')::text, ',')
      FROM arena.leaderboard_capture_contracts WHERE source_id = 3")"
assert_equal "bitget_futures is now expected in every season" \
  "30D:bitget_futures|7D:bitget_futures|90D:bitget_futures" "$(psql_db main -Atqc "
    SELECT string_agg(season_id || ':' || filter_source, '|' ORDER BY season_id COLLATE \"C\")
      FROM arena.freshness_expected_sources_internal(false) WHERE registry_slug = 'bitget_futures'")"
assert_equal "the measured boards hold under the registered contract; a moved re-read does not" \
  "7d=true|30d=true|90d=true|reread_moved=false" "$(board_cases main)"
assert_equal "count_shift_ack is the probe level per window; the other meta keys are kept" \
  '{"7": 945, "30": 1099, "90": 1626}:futures:1:true' "$(psql_db main -Atqc "
    SELECT (meta->'count_shift_ack')::text || ':' || (meta->>'boardKey') || ':' ||
           (meta->>'positions_delay_hours') || ':' || (meta->>'copier_as_of_from_page')
      FROM arena.sources WHERE slug = 'bitget_futures'")"
assert_equal "bitget_futures keeps every other column" \
  "bitget:active:serving:USDT:futures:human:30:numeric:{7,30,90}:{}:1860" "$(psql_db main -Atqc "
    SELECT concat_ws(':', adapter_slug, status, serving_mode, currency, product_type,
                     trader_kind_scope, page_size, pagination_kind, timeframes_native,
                     timeframes_derived, expected_count)
      FROM arena.sources WHERE slug = 'bitget_futures'")"
assert_equal "every other source, capture, exhaustion and metric row is unchanged" \
  "$OTHER_BEFORE" "$(other_state main)"
assert_equal "every registered declaration stays valid" "0" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_exhaustion_contracts
   WHERE NOT arena.leaderboard_exhaustion_declaration_valid(declaration)")"

# ── The worker start gate reads the result ──

REGISTRY_SQL="$(awk '/^const REGISTRY_SQL = `/{flag=1; sub(/^const REGISTRY_SQL = `/, ""); } flag { if (index($0, "`") > 0) { sub(/`.*$/, ""); print; exit } print }' "$READINESS_TS")"
if [[ "$REGISTRY_SQL" != *"candidate_sources"* ]]; then
  echo "FAIL: could not read REGISTRY_SQL from $READINESS_TS" >&2
  exit 1
fi
registry_json() {
  psql_db "$1" -Atq <<SQL
SELECT COALESCE(pg_catalog.json_agg(registry_row), '[]'::json) FROM (
$REGISTRY_SQL
) AS registry_row
SQL
}
gate_verdict() {
  REGISTRY_ROWS="$1" npx --no-install tsx -e '
import {
  PARTITIONED_V4_WORKER_READINESS_CONTRACT,
  PARTITIONED_V4_START_RPC_SHA256,
  PARTITIONED_V4_FINISH_RPC_SHA256,
  PARTITIONED_V4_CLAIMED_START_RPC_SHA256,
  PARTITIONED_V4_CLAIMED_FINISH_RPC_SHA256,
  TIER_A_EXECUTION_CLAIM_RPC_SHA256,
  TIER_A_EXECUTION_HEARTBEAT_RPC_SHA256,
  TIER_A_EXECUTION_ASSERT_RPC_SHA256,
  TIER_A_EXECUTION_CLOSE_RPC_SHA256,
  TIER_A_EXECUTION_RECORD_RECEIPT_RPC_SHA256,
  TIER_A_EXECUTION_GET_RECEIPT_RPC_SHA256,
  validatePartitionedV4WorkerReadiness,
} from "./worker/src/ingest/attempt-bound-capture-readiness"
const registry = JSON.parse(process.env.REGISTRY_ROWS ?? "[]")
try {
  validatePartitionedV4WorkerReadiness({
    contract: PARTITIONED_V4_WORKER_READINESS_CONTRACT,
    registry,
    rpc: {
      legacy_start_rpc_sha256: PARTITIONED_V4_START_RPC_SHA256,
      legacy_finish_rpc_sha256: PARTITIONED_V4_FINISH_RPC_SHA256,
      claimed_start_rpc_sha256: PARTITIONED_V4_CLAIMED_START_RPC_SHA256,
      claimed_finish_rpc_sha256: PARTITIONED_V4_CLAIMED_FINISH_RPC_SHA256,
      execution_claim_rpc_sha256: TIER_A_EXECUTION_CLAIM_RPC_SHA256,
      execution_heartbeat_rpc_sha256: TIER_A_EXECUTION_HEARTBEAT_RPC_SHA256,
      execution_assert_rpc_sha256: TIER_A_EXECUTION_ASSERT_RPC_SHA256,
      execution_close_rpc_sha256: TIER_A_EXECUTION_CLOSE_RPC_SHA256,
      execution_record_receipt_rpc_sha256: TIER_A_EXECUTION_RECORD_RECEIPT_RPC_SHA256,
      execution_get_receipt_rpc_sha256: TIER_A_EXECUTION_GET_RECEIPT_RPC_SHA256,
      legacy_contract_exact: true,
      claimed_runtime_contract_exact: true,
      claimed_runtime_acl_exact: true,
      legacy_expand_acl_exact: true,
      legacy_enforced_acl_exact: false,
    },
    enforcement: {
      marker_present: false,
      marker_rpc_sha256: null,
      marker_contract_exact: false,
      marker_acl_exact: false,
      one_phase_commit_exact: true,
      substrate_contract_exact: false,
      marker_payload: null,
      state: "expand",
    },
  })
  console.log(`accepted:${registry.map((row: { source_slug: string }) => row.source_slug).join(",")}`)
} catch (error) {
  console.log(`refused:${(error as Error).message}`)
}
'
}
cd "$ROOT_DIR"
assert_equal "the start gate accepts the catalog before the migration" \
  "accepted:bitget_bots_futures,bitget_bots_spot" "$(gate_verdict "$(registry_json postgres)")"
assert_equal "the start gate accepts the catalog after the migration (bitget_futures exact)" \
  "accepted:bitget_bots_futures,bitget_bots_spot,bitget_futures" "$(gate_verdict "$(registry_json main)")"

# ── Serving continuity (2026-11-29 P0) ──

for season in 7D 30D 90D; do
  serving_seal serving "$season" 3
  serving_seal serving_unfixed "$season" 3
done
SERVING_BEFORE="$(serving_state serving)"
echo "serving before: $SERVING_BEFORE"
if [[ "$SERVING_BEFORE" == *none* ]]; then
  echo "FAIL: the fixture must serve every season before the migration" >&2
  exit 1
fi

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
assert_equal "bitget_futures is isolated awaiting its first capture in every season, under the head's cohort" \
  "30D:bitget_futures:{awaiting_first_capture}:true|7D:bitget_futures:{awaiting_first_capture}:true|90D:bitget_futures:{awaiting_first_capture}:true" \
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
      FROM arena.leaderboard_publication_source_isolation_events WHERE filter_source = 'bitget_futures'")"
assert_equal "the expected set equals every serving head again" "0" \
  "$(psql_db serving -Atqc "
    SELECT count(*)
      FROM arena.public_ranked_leaderboard_serving_heads AS head
      JOIN public.arena_freshness_expected_sources() AS expected USING (season_id)
     WHERE NOT (expected.filter_source = ANY (head.expected_sources))")"
assert_equal "bitget_futures serves no row while it is isolated" \
  "0" "$(psql_db serving -Atqc "
    SELECT count(*) FROM public.public_ranked_leaderboard WHERE source = 'bitget_futures'")"

# Next publication without fresh bitget_futures evidence keeps it isolated; one
# with fresh evidence lifts the isolation and serves it.
serving_seal serving 7D 4 '{bitget_futures}'
assert_equal "a publication that keeps bitget_futures isolated still serves the season" \
  "yes" "$(serving_state serving | tr '|' '\n' | grep -q '^7D:[0-9]' && echo yes)"
serving_seal serving 30D 4
assert_equal "a publication with fresh bitget_futures evidence lifts the isolation and serves it" \
  "4:0" "$(psql_db serving -Atqc "
    SELECT (SELECT count(*) FROM public.public_ranked_leaderboard
             WHERE season_id = '30D' AND source = 'bitget_futures') ||
           ':' || (SELECT count(*) FROM arena.leaderboard_publication_source_isolations
                    WHERE season_id = '30D')")"

psql_db no_heads -q -f "$TARGET"
assert_equal "no serving head, no isolation" "0:0" \
  "$(psql_db no_heads -Atqc "
    SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
           (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

# ── Refusals (each leaves every row as it was) ──

refuse() {
  local db="$1" label="$2" expected="$3"
  local before
  before="$(catalog_state "$db")"
  expect_failure "$db" "$label" "$expected"
  assert_equal "refused $label writes nothing" "$before" "$(catalog_state "$db")"
}

refuse main "replay" "bitget_futures registration already exists for: bitget_futures"
refuse before_v4_outcome "a database without the V4 outcome check" \
  "bitget_futures registration requires the V4 exhausted-outcome check (20261130140429)"

psql_db capture_exists -q -c "
  INSERT INTO arena.leaderboard_capture_contracts (source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha)
  VALUES (3, 'arena.ingest.leaderboard-acquisition-manifest@3', 'bitget',
          'arena.ingest.leaderboard-acquisition-attempt-binding@1', true)"
refuse capture_exists "an earlier V3 capture registration" \
  "bitget_futures registration already exists for: bitget_futures"

psql_db exhaustion_exists -q -v decl="$EXPECTED_DECL" <<'SQL'
INSERT INTO arena.leaderboard_exhaustion_contracts (source_id, completeness_contract, declaration)
VALUES (3, 'arena.ingest.leaderboard-exhaustion-completeness@1', :'decl'::jsonb);
SQL
refuse exhaustion_exists "an earlier exhaustion registration" \
  "bitget_futures registration already exists for: bitget_futures"

psql_db ack_exists -q -c "
  UPDATE arena.sources SET meta = meta || '{\"count_shift_ack\": {\"30\": 1200}}'::jsonb
   WHERE slug = 'bitget_futures'"
refuse ack_exists "an existing count acknowledgement" \
  "bitget_futures registration found an existing count acknowledgement: bitget_futures"

# Its metric contracts are append-only, so the row is renamed away instead.
psql_db absent -q -c "UPDATE arena.sources SET slug = 'bitget_futures_retired' WHERE slug = 'bitget_futures'"
refuse absent "a missing bitget_futures" "bitget_futures registration source drift: bitget_futures"

drift() {
  local db="$1" label="$2" sql="$3"
  psql_db "$db" -q -c "$sql"
  refuse "$db" "$label" "bitget_futures registration source drift: bitget_futures"
}
drift adapter_drift "a re-adaptered bitget_futures" \
  "UPDATE arena.sources SET adapter_slug = 'bitget_v2' WHERE slug = 'bitget_futures'"
drift shadow_drift "a shadow bitget_futures" \
  "UPDATE arena.sources SET serving_mode = 'shadow' WHERE slug = 'bitget_futures'"
drift page_drift "another page size" \
  "UPDATE arena.sources SET page_size = 20 WHERE slug = 'bitget_futures'"
drift window_drift "other windows" \
  "UPDATE arena.sources SET timeframes_native = '{30}', timeframes_derived = '{7,90}' WHERE slug = 'bitget_futures'"
drift boards_drift "bot boards in meta" \
  "UPDATE arena.sources SET meta = meta || '{\"boards\": [\"futures_grid\"]}'::jsonb WHERE slug = 'bitget_futures'"

psql_db other_v4 -q -c "
  INSERT INTO arena.leaderboard_capture_contracts (source_id, capture_contract, adapter_slug, attempt_binding_contract, requires_runner_git_sha)
  VALUES (4, 'arena.ingest.leaderboard-acquisition-manifest@4', 'bitget',
          'arena.ingest.leaderboard-acquisition-attempt-binding@1', true)"
refuse other_v4 "another V4 registration (the start gate would refuse it)" \
  "bitget_futures registration postflight found another V4 registration"

echo "bitget_futures V4 capture registration PG17 proof passed"
