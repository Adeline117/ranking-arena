#!/usr/bin/env bash
# PostgreSQL 17 proof for
# 20261217222839_hide_declined_positions_on_prod_records_page and its rollback
# (#843). Owns an isolated cluster on a private socket; never connects to
# application data.
#
# Lineage before the migration (the records-page bodies production carries):
#   20260611000309 arena_records_rpcs                     (md5 c4fccbbb...)
#   20260630195608 records_page_surface_raw_record_fields (md5 3c0eb863...;
#                  the production ledger also holds it as 20260701025812)
#   20260729014000 bitget_bot_copier_aggregate_authority (copier preflight)
#   20261111134937 record_provenance_clocks_prod_reader   (md5 092394a5...,
#                  sha256 85ab861c...; same body as 20260803090000)
# A read-only production check on 2026-12-17 found md5(prosrc)
# 092394a5d821769b76699420be1419e2, which this lineage rebuilds. 20260804042000
# is NOT in production and is not applied here.
#
# Proves:
#   lineage  - the body before the migration is exactly the production md5;
#   hidden   - while arena.traders.meta carries positions_declined_at, the
#              positions page has no rows, no clocks, no cursor, and
#              availability {state: hidden, reason: not_public}; the stored
#              arena.positions_current rows are untouched (hidden, not deleted);
#   control  - a trader without the marker gets a byte-identical positions
#              page; orders, transfers and position_history (still the
#              production reader with rows) of a trader WITH the marker are
#              byte-identical; an unknown trader is still NULL; copiers still
#              raise; clearing the marker shows the rows again, byte-identical;
#   identity - same OID, signature, owner, SECURITY DEFINER, STABLE, search
#              path, exact EXECUTE ACL, and the pinned new md5;
#   replay   - a second run is a no-op;
#   exclusive- the superseded 20261217211808 and 20260804042000 both refuse
#              the new body (and 211808 refuses the production body), so
#              neither can be applied alongside this file;
#   refusal  - a drifted body refuses the whole migration;
#   rollback - restores the production body (same OID and ACL), the marker no
#              longer hides anything, a second rollback is a no-op, a drifted
#              body refuses it, and the migration applies again after it.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROLLBACKS="$ROOT_DIR/scripts/maintenance/rollbacks"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
BASE_RPC="$MIGRATIONS/20260611000309_arena_records_rpcs.sql"
RAW_FIELDS="$MIGRATIONS/20260630195608_records_page_surface_raw_record_fields.sql"
BITGET_COPIER="$MIGRATIONS/20260729014000_bitget_bot_copier_aggregate_authority.sql"
PROVENANCE="$MIGRATIONS/20261111134937_record_provenance_clocks_prod_reader.sql"
QUARANTINE="$MIGRATIONS/20260804042000_fail_closed_position_history_records_page.sql"
SUPERSEDED="$MIGRATIONS/20261217211808_hide_declined_positions_in_records_page.sql"
MIGRATION="$MIGRATIONS/20261217222839_hide_declined_positions_on_prod_records_page.sql"
ROLLBACK="$ROLLBACKS/20261217222839_hide_declined_positions_on_prod_records_page.rollback.sql"
BASE_MD5='c4fccbbb6912b2be63d68cc6c60e29a1'
RAW_FIELDS_MD5='3c0eb86398563198e1e77a560fdfc031'
BEFORE_MD5='092394a5d821769b76699420be1419e2'
AFTER_MD5='d9165007fe2197c8ea337304457ec059'
NAME=hide-declined-positions-on-prod-records-page.pg17
CHECKS=0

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
for file in "$BASE_RPC" "$RAW_FIELDS" "$BITGET_COPIER" "$PROVENANCE" "$QUARANTINE" "$SUPERSEDED"; do
  [[ -f "$file" ]] || { echo "Required migration not found: $file" >&2; exit 1; }
done
for file in "$MIGRATION" "$ROLLBACK"; do
  [[ -f "$file" ]] || { echo "Required file not found: $file" >&2; exit 1; }
done

TMP_ROOT="$(mktemp -d /tmp/hide-declined-positions-prod-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((45000 + ($$ % 7000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    echo "[$NAME] PostgreSQL log tail:" >&2
    tail -80 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -d postgres "$@"
}

ok() {
  CHECKS=$((CHECKS + 1))
  echo "  ok $CHECKS - $1"
}

assert_equal() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$expected" != "$actual" ]]; then
    echo "[$NAME] $label" >&2
    echo "  expected: $expected" >&2
    echo "  actual:   $actual" >&2
    exit 1
  fi
  ok "$label"
}

expect_failure_contains() {
  local label="$1" needle="$2" file="$3"
  local failure_log="$TMP_ROOT/failure.log"
  if psql_cmd -q -f "$file" >"$failure_log" 2>&1; then
    echo "[$NAME] expected failure: $label" >&2
    exit 1
  fi
  if ! grep -Fq "$needle" "$failure_log"; then
    echo "[$NAME] unexpected failure for $label" >&2
    sed -n '1,60p' "$failure_log" >&2
    exit 1
  fi
  ok "$label"
}

body_md5() {
  psql_cmd -Atq <<'SQL'
SELECT pg_catalog.md5(function_row.prosrc)
FROM pg_catalog.pg_proc AS function_row
WHERE function_row.oid = pg_catalog.to_regprocedure(
  'public.arena_records_page(text,text,text,integer,text,integer)');
SQL
}

# Everything about the callable except its body: OID, signature, owner,
# language, attributes, settings and the exact ACL.
callable_identity() {
  psql_cmd -Atq <<'SQL'
SELECT pg_catalog.jsonb_build_object(
  'oid', function_row.oid::text,
  'args', pg_catalog.pg_get_function_identity_arguments(function_row.oid),
  'result', pg_catalog.pg_get_function_result(function_row.oid),
  'argnames', function_row.proargnames,
  'defaults', function_row.pronargdefaults,
  'owner', function_row.proowner::pg_catalog.regrole::text,
  'language', function_row.prolang::text,
  'kind', function_row.prokind::text,
  'secdef', function_row.prosecdef,
  'volatile', function_row.provolatile::text,
  'parallel', function_row.proparallel::text,
  'strict', function_row.proisstrict,
  'config', function_row.proconfig,
  'acl', function_row.proacl::text
)::text
FROM pg_catalog.pg_proc AS function_row
WHERE function_row.oid = pg_catalog.to_regprocedure(
  'public.arena_records_page(text,text,text,integer,text,integer)');
SQL
}

call() {
  psql_cmd -Atq -c "SELECT COALESCE(public.arena_records_page('$1', '$2', '$3', NULL, NULL, 50)::text, 'NULL')"
}

# Every page this proof compares, as one JSON document.
all_pages() {
  psql_cmd -Atq <<'SQL'
SELECT pg_catalog.jsonb_build_object(
  'hiddenPositions', public.arena_records_page('toobit_futures', 'private-trader', 'positions', NULL, NULL, 50),
  'publicPositions', public.arena_records_page('toobit_futures', 'public-trader', 'positions', NULL, NULL, 50),
  'delayedPositions', public.arena_records_page('delayed_positions', 'delayed-trader', 'positions', NULL, NULL, 50),
  'emptyPositions', public.arena_records_page('toobit_futures', 'empty-trader', 'positions', NULL, NULL, 50),
  'markedOrders', public.arena_records_page('toobit_futures', 'private-trader', 'orders', NULL, NULL, 50),
  'markedTransfers', public.arena_records_page('toobit_futures', 'private-trader', 'transfers', NULL, NULL, 50),
  'markedOrdersPage2', public.arena_records_page('toobit_futures', 'private-trader', 'orders', NULL, NULL, 1),
  'markedHistory', public.arena_records_page('toobit_futures', 'private-trader', 'position_history', NULL, NULL, 50),
  'unknownTrader', public.arena_records_page('toobit_futures', 'nobody', 'positions', NULL, NULL, 50)
)::text;
SQL
}

pages_except_hidden() {
  psql_cmd -Atq -c "SELECT ('$1'::jsonb - 'hiddenPositions')::text"
}

stored_positions() {
  psql_cmd -Atq -c "SELECT pg_catalog.count(*) || ':' || COALESCE(pg_catalog.string_agg(symbol || '/' || side, ',' ORDER BY symbol, side), '') FROM arena.positions_current WHERE trader_id = 501"
}

echo "[$NAME] boot isolated PostgreSQL 17 cluster"
"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

echo "[$NAME] install the production-shaped substrate and fixtures"
psql_cmd -q <<'SQL'
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE ROLE anon NOLOGIN NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOBYPASSRLS;

CREATE SCHEMA arena AUTHORIZATION postgres;
GRANT USAGE ON SCHEMA public, arena TO anon, authenticated, service_role;

CREATE TABLE arena.exchanges (id smallint PRIMARY KEY, slug text UNIQUE NOT NULL);
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id smallint NOT NULL REFERENCES arena.exchanges(id),
  product_type text NOT NULL,
  trader_kind_scope text NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL,
  currency text NOT NULL,
  timeframes_native integer[] NOT NULL,
  timeframes_derived integer[] NOT NULL,
  page_size integer,
  pagination_kind text,
  copier_table_depth text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- meta jsonb NOT NULL DEFAULT '{}' as in 20260610223752_arena_identity_and_cache.
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  trader_kind text NOT NULL DEFAULT 'human',
  meta jsonb NOT NULL DEFAULT '{}',
  UNIQUE (source_id, exchange_trader_id)
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  timeframe smallint NOT NULL,
  as_of timestamptz NOT NULL,
  copier_pnl numeric,
  copier_count integer,
  extras jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (trader_id, timeframe)
);
CREATE TABLE arena.positions_current (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  snapshot_at timestamptz NOT NULL,
  as_of timestamptz NOT NULL,
  symbol text NOT NULL,
  side text,
  leverage numeric,
  size numeric,
  entry_price numeric,
  mark_price numeric,
  unrealized_pnl numeric,
  currency text NOT NULL,
  raw jsonb,
  PRIMARY KEY (trader_id, symbol, side)
);
CREATE TABLE arena.position_history (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  opened_at timestamptz,
  closed_at timestamptz,
  symbol text NOT NULL,
  side text,
  leverage numeric,
  size numeric,
  entry_price numeric,
  exit_price numeric,
  realized_pnl numeric,
  currency text NOT NULL,
  dedupe_hash text NOT NULL,
  raw jsonb
);
CREATE TABLE arena.order_records (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  ts timestamptz NOT NULL,
  kind text,
  symbol text,
  side text,
  price numeric,
  qty numeric,
  currency text NOT NULL,
  dedupe_hash text NOT NULL,
  raw jsonb
);
CREATE TABLE arena.transfer_history (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  ts timestamptz NOT NULL,
  direction text,
  asset text,
  amount numeric,
  currency text NOT NULL,
  dedupe_hash text NOT NULL,
  raw jsonb
);
CREATE TABLE arena.copier_records (
  trader_id bigint NOT NULL REFERENCES arena.traders(id),
  ts timestamptz NOT NULL,
  copier_label text,
  copier_pnl numeric,
  copier_invested numeric,
  copy_duration_days integer,
  currency text NOT NULL,
  dedupe_hash text NOT NULL,
  raw jsonb
);
DO $owners$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['exchanges','sources','traders','trader_stats',
    'positions_current','position_history','order_records','transfer_history',
    'copier_records'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE arena.%I OWNER TO postgres', v_table);
  END LOOP;
END
$owners$;
REVOKE ALL ON ALL TABLES IN SCHEMA arena FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA arena TO service_role;

INSERT INTO arena.exchanges (id, slug) VALUES (1, 'toobit'), (2, 'other'), (3, 'bitget');
INSERT INTO arena.sources (
  id, slug, exchange_id, product_type, trader_kind_scope, adapter_slug,
  status, serving_mode, currency, timeframes_native, timeframes_derived,
  page_size, pagination_kind, copier_table_depth, meta
) VALUES
  -- The two canonical Bitget bot sources 20260729014000 requires.
  (11, 'bitget_bots_futures', 3, 'futures', 'bot', 'bitget_bots', 'active',
   'serving', 'USDT', ARRAY[30], ARRAY[]::integer[], 20, 'numeric', 'full',
   '{"boards":["futures_grid","futures_martingale"]}'),
  (12, 'bitget_bots_spot', 3, 'spot', 'bot', 'bitget_bots', 'active',
   'serving', 'USDT', ARRAY[30], ARRAY[]::integer[], 20, 'numeric', 'full',
   '{"boards":["spot_grid","spot_martingale"]}'),
  (41, 'toobit_futures', 1, 'futures', 'human', 'toobit', 'active', 'serving',
   'USDT', ARRAY[7,30,90], ARRAY[]::integer[], 20, 'numeric', 'none', '{}'),
  (42, 'delayed_positions', 2, 'futures', 'human', 'other', 'active', 'serving',
   'USDT', ARRAY[90], ARRAY[]::integer[], 50, 'numeric', 'none',
   '{"positions_delay_hours":1}');

INSERT INTO arena.traders (id, source_id, exchange_trader_id, meta) VALUES
  (501, 41, 'private-trader',
   '{"positions_declined_at":"2026-12-17T20:00:00+00:00","tierb_failed_attempts":1}'),
  (502, 41, 'public-trader', '{"tierb_failed_attempts":2}'),
  (503, 41, 'empty-trader', '{}'),
  (504, 42, 'delayed-trader', '{}');

INSERT INTO arena.positions_current (
  trader_id, snapshot_at, as_of, symbol, side, leverage, size,
  entry_price, mark_price, unrealized_pnl, currency, raw
) VALUES
  (501, '2026-12-17 18:00:00+00', '2026-12-17 18:00:00+00',
   'BTCUSDT', 'long', 10, 0.5, 100000, 101000, 500, 'USDT', '{"margin":5000}'),
  (501, '2026-12-17 18:00:00+00', '2026-12-17 18:00:00+00',
   'ETHUSDT', 'short', 5, 2, 4000, 3900, 200, 'USDT', '{}'),
  (502, '2026-12-17 18:05:00+00', '2026-12-17 18:05:00+00',
   'SOLUSDT', 'long', 3, 10, 200, 210, 100, 'USDT', '{"isolatedWallet":700}'),
  (502, '2026-12-17 18:05:00+00', '2026-12-17 18:05:00+00',
   'XRPUSDT', 'short', 2, 100, 2, 1.9, 10, 'USDT', '{}'),
  (504, '2026-12-17 18:10:00+00', '2026-12-17 17:10:00+00',
   'ADAUSDT', 'long', 2, 50, 1, 1.1, 5, 'USDT', '{}');

INSERT INTO arena.order_records (
  trader_id, ts, kind, symbol, side, price, qty, currency, dedupe_hash, raw
) VALUES
  (501, '2026-12-10 11:00:00+00', 'close', 'BTCUSDT', 'sell', 101000, 0.1,
   'USDT', 'order-1', '{"totalPnl":100}'),
  (501, '2026-12-11 11:00:00+00', 'open', 'ETHUSDT', 'sell', 4000, 1,
   'USDT', 'order-2', '{}');
INSERT INTO arena.transfer_history (
  trader_id, ts, direction, asset, amount, currency, dedupe_hash, raw
) VALUES
  (501, '2026-12-09 12:00:00+00', 'in', 'USDT', 1000, 'USDT', 'transfer-1', '{}');
INSERT INTO arena.position_history (
  trader_id, opened_at, closed_at, symbol, side, leverage, size,
  entry_price, exit_price, realized_pnl, currency, dedupe_hash, raw
) VALUES
  (501, '2026-12-01 09:00:00+00', '2026-12-01 10:00:00+00', 'BTCUSDT', 'long',
   2, 1, 100, 110, 10, 'USDT', 'history-1', '{}');
SQL

echo "[$NAME] install the records-page lineage in launch order"
psql_cmd -q -f "$BASE_RPC" >/dev/null
assert_equal "lineage: 20260611000309 installs md5 c4fccbbb" "$BASE_MD5" "$(body_md5)"
psql_cmd -q -f "$RAW_FIELDS" >/dev/null
assert_equal "lineage: 20260630195608 (ledger 20260630195608 / 20260701025812) installs md5 3c0eb863" \
  "$RAW_FIELDS_MD5" "$(body_md5)"
psql_cmd -q <<'SQL'
ALTER FUNCTION public.arena_records_page(text, text, text, integer, text, integer)
  OWNER TO postgres;
ALTER FUNCTION public.arena_copier_aggregate(text, text) OWNER TO postgres;
ALTER FUNCTION arena.jnum(text) OWNER TO postgres;
ALTER FUNCTION arena.jmargin_mode(jsonb) OWNER TO postgres;
SQL
psql_cmd -q -f "$BITGET_COPIER" >/dev/null
psql_cmd -q -f "$PROVENANCE" >/dev/null

assert_equal "lineage: 20261111134937 installs the production md5 092394a5" \
  "$BEFORE_MD5" "$(body_md5)"
expect_failure_contains "lineage: the superseded 20261217211808 refuses the production body" \
  "is not the reviewed 20260804042000 body" "$SUPERSEDED"
assert_equal "lineage: the refused 20261217211808 left the production body in place" \
  "$BEFORE_MD5" "$(body_md5)"
IDENTITY_BEFORE="$(callable_identity)"
PAGES_BEFORE="$(all_pages)"
STORED_BEFORE="$(stored_positions)"
assert_equal "lineage: production position_history still reads arena.position_history (1 row)" \
  "1" "$(psql_cmd -Atq -c "SELECT pg_catalog.jsonb_array_length(public.arena_records_page('toobit_futures','private-trader','position_history',NULL,NULL,50)->'rows')")"
assert_equal "lineage: before the migration the marker hides nothing" \
  "2" "$(psql_cmd -Atq -c "SELECT pg_catalog.jsonb_array_length(public.arena_records_page('toobit_futures','private-trader','positions',NULL,NULL,50)->'rows')")"

echo "[$NAME] apply the migration"
psql_cmd -q -f "$MIGRATION" >/dev/null

assert_equal "identity: body hash is the pinned new body" "$AFTER_MD5" "$(body_md5)"
assert_equal "identity: OID, signature, owner, attributes, settings and ACL unchanged" \
  "$IDENTITY_BEFORE" "$(callable_identity)"

HIDDEN="$(call toobit_futures private-trader positions)"
assert_equal "hidden: marked trader gets no rows, no clocks and reason not_public" \
  '{"asOf": null, "rows": [], "currency": "USDT", "nextCursor": null, "observedAt": null, "sourceAsOf": null, "publishedAt": null, "availability": {"state": "hidden", "reason": "not_public"}}' \
  "$HIDDEN"
assert_equal "hidden: the stored positions are kept, not deleted" \
  "$STORED_BEFORE" "$(stored_positions)"
assert_equal "hidden: stored positions are the two fixture rows" \
  "2:BTCUSDT/long,ETHUSDT/short" "$(stored_positions)"
assert_equal "hidden: a limit of 1 is hidden the same way" \
  "$HIDDEN" "$(psql_cmd -Atq -c "SELECT public.arena_records_page('toobit_futures','private-trader','positions',NULL,NULL,1)::text")"

PAGES_AFTER="$(all_pages)"
assert_equal "control: every other page is byte-identical (unmarked positions, delayed and empty positions, the marked trader's orders/transfers/position_history, unknown trader)" \
  "$(pages_except_hidden "$PAGES_BEFORE")" "$(pages_except_hidden "$PAGES_AFTER")"
assert_equal "control: position_history of the marked trader still has its row" \
  "1" "$(psql_cmd -Atq -c "SELECT pg_catalog.jsonb_array_length(public.arena_records_page('toobit_futures','private-trader','position_history',NULL,NULL,50)->'rows')")"
assert_equal "control: unmarked positions carry no availability key" \
  "f" "$(psql_cmd -Atq -c "SELECT public.arena_records_page('toobit_futures','public-trader','positions',NULL,NULL,50) ? 'availability'")"
assert_equal "control: unknown trader is still NULL" \
  "NULL" "$(call toobit_futures nobody positions)"
if psql_cmd -q -c "SELECT public.arena_records_page('toobit_futures','private-trader','copiers',NULL,NULL,50)" >/dev/null 2>&1; then
  echo "[$NAME] copiers rows must still raise" >&2
  exit 1
fi
ok "control: copier rows still raise (aggregate-only)"

psql_cmd -q -c "UPDATE arena.traders SET meta = meta - 'positions_declined_at' WHERE id = 501"
assert_equal "control: clearing the marker shows the stored rows again, byte-identical" \
  "$PAGES_BEFORE" "$(all_pages)"
psql_cmd -q -c "UPDATE arena.traders SET meta = meta || jsonb_build_object('positions_declined_at', now()) WHERE id = 501"
assert_equal "hidden: the worker's own marker write hides the rows again" \
  "$HIDDEN" "$(call toobit_futures private-trader positions)"

echo "[$NAME] replay"
psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "replay: body unchanged" "$AFTER_MD5" "$(body_md5)"
assert_equal "replay: identity unchanged" "$IDENTITY_BEFORE" "$(callable_identity)"

echo "[$NAME] the superseded file and 20260804042000 refuse the new body"
expect_failure_contains "exclusive: 20261217211808 refuses the new body" \
  "is not the reviewed 20260804042000 body" "$SUPERSEDED"
expect_failure_contains "exclusive: 20260804042000 refuses the new body" \
  "arena_records_page callable contract drifted" "$QUARANTINE"
assert_equal "exclusive: the new body is untouched after both refusals" "$AFTER_MD5" "$(body_md5)"

echo "[$NAME] rollback"
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback: restores the production body" "$BEFORE_MD5" "$(body_md5)"
assert_equal "rollback: identity unchanged" "$IDENTITY_BEFORE" "$(callable_identity)"
assert_equal "rollback: every page equals the pre-migration pages (the marker hides nothing)" \
  "$PAGES_BEFORE" "$(all_pages)"
psql_cmd -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback: a second run is a no-op" "$BEFORE_MD5" "$(body_md5)"

echo "[$NAME] refusal on a drifted body"
psql_cmd -q <<'SQL'
CREATE TABLE public.proof_saved_body AS
SELECT prosrc FROM pg_catalog.pg_proc
WHERE oid = 'public.arena_records_page(text,text,text,integer,text,integer)'::regprocedure;
DO $drift$
BEGIN
  EXECUTE pg_catalog.format(
    'CREATE OR REPLACE FUNCTION public.arena_records_page(p_source text, p_trader text, p_kind text, p_tf int DEFAULT NULL, p_cursor text DEFAULT NULL, p_limit int DEFAULT 50) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS %L',
    (SELECT prosrc FROM public.proof_saved_body) || E'\n-- drift\n');
END
$drift$;
SQL
expect_failure_contains "refusal: the migration refuses a drifted body" \
  "is not the production body this migration pins" "$MIGRATION"
expect_failure_contains "refusal: the rollback refuses a drifted body" \
  "is neither" "$ROLLBACK"
psql_cmd -q <<'SQL'
DO $restore$
BEGIN
  EXECUTE pg_catalog.format(
    'CREATE OR REPLACE FUNCTION public.arena_records_page(p_source text, p_trader text, p_kind text, p_tf int DEFAULT NULL, p_cursor text DEFAULT NULL, p_limit int DEFAULT 50) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS %L',
    (SELECT prosrc FROM public.proof_saved_body));
END
$restore$;
DROP TABLE public.proof_saved_body;
SQL
assert_equal "refusal: the drifted body is restored to the production body" "$BEFORE_MD5" "$(body_md5)"

echo "[$NAME] re-apply after rollback"
psql_cmd -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply: pinned new body" "$AFTER_MD5" "$(body_md5)"
assert_equal "re-apply: identity unchanged" "$IDENTITY_BEFORE" "$(callable_identity)"
assert_equal "re-apply: the marked trader is hidden again" \
  "$HIDDEN" "$(call toobit_futures private-trader positions)"

echo "[$NAME] $CHECKS checks passed"
echo "hide declined positions on the production records page PostgreSQL 17 proof passed"
