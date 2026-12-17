#!/usr/bin/env bash
# PostgreSQL 17 proof for 20261201102006_register_mexc_profile_capture_contract,
# its rollback, and the mexc_futures capture it registers (#809). Owns an
# isolated cluster on a private socket; never connects to application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object, migration and the rollback run as a NOSUPERUSER postgres role (the
# table owner), so a statement only a superuser may run fails here exactly as
# it does in production.
#
# This proof covers migration 20261201102006 in isolation: the @1 contract it
# registered (30D only, pnl and roi). The worker's code registry has moved on:
# @2 (30D and 90D, #924) was registered next to @1 by 20261204140109 and is
# proved in register-mexc-profile-capture-contract-v2.pg17.sh; @3 (four more
# metrics, #953) was registered by 20261204194819 and is proved in
# register-mexc-profile-capture-contract-v3.pg17.sh. So this script does not
# read the mexc_futures contract from the live code registry:
#   - the registered row is compared with the literal reviewed @1 values
#     (name, sha256 e4fe57da..., {30}, {pnl,roi});
#   - the capture replay uses a frozen @1 contract object defined in the
#     driver below (the code contract document with the @1 name, the 30D-only
#     window list and the roi / pnl metric declarations only), and the driver
#     asserts that its computed sha256
#     is exactly e4fe57da..., i.e. that it is the document this migration
#     registered.
# Every other source is still compared with the live code registry. No case
# was removed or moved to the @2 or @3 proof.
#
# The capture is REAL: the recorded public 30D responses of one trader
# (lib/ingest/adapters/mexc/__tests__/fixtures) replayed through the adapter's
# own getProfile, parsed by its parser, judged by buildProfileAcquisition with
# the frozen @1 contract and its hash, and written with the exact
# PROFILE_STATS_UPSERT_SQL. @1 covers 30D only (7D is the native board; 90D
# was registered later by @2).
#
# Registration state before this migration (the code registry is compared
# with the database row by row, so every earlier registration is applied):
#   20261117015119 register_profile_capture_contracts
#   20261120235710 register_blofin_spot_profile_capture_contract
#   20261121000026 register_bitget_cfd_profile_capture_contract
#   20261128180606 register_btcc_okx_profile_capture_contracts
#
# Proves:
#   order    - the registration refuses to run before the ledger (215328);
#   serving  - the expected set and the public serving read side are the real
#              readers (lib/serving-read-side.sh); with mexc_futures active,
#              serving, leaderboard-capture registered, 7D native and 30D/90D
#              derived, every season is sealed and serving. None of those
#              readers mentions arena.profile_capture_contracts, and applying
#              this migration leaves the expected set and every season's
#              public row count byte-identical; a new seal after it serves the
#              same (no #508-style emptying). Control: a LEADERBOARD capture
#              registration of another source on the same state does change
#              the expected set and empties every season, so the comparison
#              detects the #508 failure mode;
#   exact    - the mexc_futures row is the literal reviewed @1 row (name,
#              sha256, timeframes, sorted metric keys) and every other
#              registered row is the code registry field by field; start
#              accepts the @1 contract at 30D, refuses it at 7D and 90D (not
#              registered under @1) and refuses a drifted hash;
#   refusal  - a replay, an earlier registration with a drifted hash, an
#              adapter mismatch, a product-type mismatch and a missing source
#              each refuse the whole migration, and nothing lands;
#   positive - a complete 30D capture closes its attempt and the writer's
#              stamp survives the trigger for exactly {pnl,roi}; a later write
#              that changes the ROI keeps only pnl;
#   negative - a 7D or 90D profile write (no attempt can be started for it)
#              carries no attested metric;
#   rollback - refused while an attempt cites the contract; on a registry
#              without attempts it removes exactly the one row, leaves the
#              append-only trigger enabled, is a no-op on a second run, and
#              the migration applies again after it; a drifted row is refused.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROLLBACKS="$ROOT_DIR/scripts/maintenance/rollbacks"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
STEP2A=20261116205144_trader_stats_score_input_evidence_pointer.sql
LEDGER=20261116215328_profile_acquisition_evidence_ledger.sql
REGISTER_FIRST=20261117015119_register_profile_capture_contracts.sql
REGISTER_BLOFIN_SPOT=20261120235710_register_blofin_spot_profile_capture_contract.sql
REGISTER_BITGET_CFD=20261121000026_register_bitget_cfd_profile_capture_contract.sql
REGISTER_BTCC_OKX=20261128180606_register_btcc_okx_profile_capture_contracts.sql
REGISTER=20261201102006_register_mexc_profile_capture_contract.sql
ROLLBACK=20261201102006_register_mexc_profile_capture_contract.rollback.sql
WRITER_MODULE="$ROOT_DIR/lib/ingest/serving/profile-stats-sql.ts"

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

TMP_ROOT="$(mktemp -d /tmp/mexc-profile-capture-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((46000 + ($$ % 8000)))}"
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

psql_in() {
  local database="$1"
  shift
  PGOPTIONS='-c client_min_messages=warning' \
    "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres \
    -d "$database" "$@"
}
# lib/serving-read-side.sh calls psql_db DB ARGS...
psql_db() { psql_in "$@"; }
psql_admin() {
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U supabase_admin \
    -d postgres "$@"
}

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
}

registered_count() {
  psql_in "$1" -tA -c 'SELECT count(*) FROM arena.profile_capture_contracts'
}

mexc_count() {
  psql_in "$1" -tA -c "SELECT count(*) FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'mexc_futures'"
}

expect_count() {
  local label="$1" got="$2" want="$3"
  if [[ "$got" != "$want" ]]; then
    echo "$label: got $got, expected $want" >&2
    exit 1
  fi
}

# shellcheck source=lib/serving-read-side.sh
source "$ROOT_DIR/supabase/migrations/__tests__/lib/serving-read-side.sh"

# The whole expected set, one line.
expected_set() {
  psql_in "$1" -Atc "SELECT string_agg(registry_slug || '/' || filter_source || '/' || season_id,
      ',' ORDER BY registry_slug, season_id)
    FROM public.arena_freshness_expected_sources()"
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
-- Only so the proof can clone it as a template for the refusal cases.
ALTER DATABASE postgres OWNER TO postgres;
SQL
if [[ "$(psql_in postgres -Atc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Fixture: the relations the pointer and ledger migrations, the writer and the
# serving read side read. Every source the registrations name, plus
# mexc_futures in its production shape (active, serving, native {7}, derived
# {30,90}, public alias mexc, leaderboard capture registered).
# ---------------------------------------------------------------------------
psql_in postgres <<'SQL'
CREATE SCHEMA arena;
GRANT USAGE ON SCHEMA public, arena TO anon, authenticated, service_role;

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  serving_mode text NOT NULL DEFAULT 'serving',
  product_type text NOT NULL DEFAULT 'futures',
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  timeframes_native smallint[] NOT NULL DEFAULT '{7,30,90}',
  timeframes_derived smallint[] NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL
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
-- The columns arena.leaderboard_capture_contract_registered (20261118113759)
-- reads: a valid board capture registration puts a source in the expected set.
CREATE TABLE arena.leaderboard_capture_contracts (
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  adapter_slug text NOT NULL,
  capture_contract text NOT NULL,
  attempt_binding_contract text NOT NULL,
  requires_runner_git_sha boolean NOT NULL
);

INSERT INTO arena.sources (id, slug, adapter_slug, status, product_type,
                           timeframes_native, timeframes_derived, meta) VALUES
  (1, 'binance_futures', 'binance', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (2, 'binance_spot', 'binance', 'active', 'spot', '{7,30,90}', '{}', '{}'),
  (3, 'bybit_copytrade', 'bybit_copytrade', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (4, 'blofin_futures', 'blofin', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (5, 'toobit_futures', 'toobit', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (6, 'blofin_spot', 'blofin', 'active', 'spot', '{7,30,90}', '{}', '{}'),
  (8, 'bitget_cfd', 'bitget', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (19, 'mexc_futures', 'mexc', 'active', 'futures', '{7}', '{30,90}',
   '{"legacy_platform": "mexc"}'),
  (23, 'btcc_futures', 'btcc', 'active', 'futures', '{30}', '{7,90}', '{"legacy_platform": "btcc"}'),
  (34, 'okx_futures', 'okx', 'active', 'futures', '{90}', '{7,30}', '{}'),
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', '{}'),
  (40, 'bitget_bots_futures', 'bitget_bots', 'active', 'futures', '{30}', '{}', '{}'),
  (41, 'bitget_bots_spot', 'bitget_bots', 'active', 'spot', '{30}', '{}', '{}'),
  (42, 'gtrade', 'gtrade', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (43, 'bitget_futures', 'bitget', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (44, 'xt_futures', 'xt', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (45, 'phemex_futures', 'phemex', 'active', 'futures', '{30,90}', '{}', '{}');
INSERT INTO arena.leaderboard_capture_contracts
SELECT id, adapter_slug, 'arena.ingest.leaderboard-acquisition-manifest@3',
       'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
FROM arena.sources WHERE slug IN ('binance_futures', 'bybit_copytrade', 'btcc_futures', 'mexc_futures');
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES
  (1901, 19, '02298603');
CREATE SEQUENCE public.raw_ids START 9001;
SQL

psql_in postgres -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'mexc profile capture contract registration requires 20261116215328' \
  "\\i $MIGRATIONS/$REGISTER"
psql_in postgres -f "$MIGRATIONS/$LEDGER"
psql_in postgres -f "$MIGRATIONS/$REGISTER_FIRST"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BITGET_CFD"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BTCC_OKX"
expect_count 'registry before this migration' "$(registered_count postgres)" 10
expect_failure_in postgres 'mexc_futures has no contract before its registration' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1901, 30,
     'mexc_futures-profile-capture@1', repeat('a', 64), NULL)"

# ---------------------------------------------------------------------------
# serving: the real expected set and serving readers, every season sealed.
# ---------------------------------------------------------------------------
serving_read_side_install postgres
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
SERVING_BEFORE="$(serving_state postgres)"
EXPECTED_BEFORE="$(expected_set postgres)"
if [[ "$SERVING_BEFORE" == *none* ]]; then
  echo "a season does not serve before the registration: $SERVING_BEFORE" >&2
  exit 1
fi
# mexc is expected (and served) in all three seasons: 7D native, 30D/90D derived.
expect_count 'mexc_futures in the expected set before the registration' \
  "$(psql_in postgres -Atc "SELECT string_agg(season_id, ',' ORDER BY season_id)
     FROM public.arena_freshness_expected_sources() WHERE registry_slug = 'mexc_futures'")" \
  '30D,7D,90D'
# The behavioural check below (expected set and every season's public rows
# unchanged by the registration, with the leaderboard-contract control case)
# is the proof; the readers must be the real ones the serving read side
# installed.
expect_count 'serving readers installed' \
  "$(psql_in postgres -Atc "
    SELECT count(*) FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE (n.nspname, p.proname) IN (
       ('arena', 'leaderboard_capture_contract_registered'),
       ('arena', 'freshness_expected_sources_internal'),
       ('public', 'arena_freshness_expected_sources'),
       ('arena', 'public_ranked_leaderboard_serving_seasons'),
       ('arena', 'public_ranked_leaderboard_served_sources'))")" 5
echo "register-mexc-profile-capture-contract.pg17: every season serves before ($SERVING_BEFORE)"

# Snapshot the pre-registration state for the refusal cases.
psql_in template1 -c 'CREATE DATABASE pre_registration TEMPLATE postgres'

psql_in postgres -f "$MIGRATIONS/$REGISTER"
expect_count 'registry after this migration' "$(registered_count postgres)" 11
expect_count 'the expected set is unchanged by the registration' \
  "$(expected_set postgres)" "$EXPECTED_BEFORE"
expect_count 'every season serves the same public rows after the registration' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
expect_count 'the next publication serves the same public rows' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
echo 'register-mexc-profile-capture-contract.pg17: expected set and public serving unchanged'

# Control: the same comparison does see the #508 failure mode. A LEADERBOARD
# capture registration of another active serving source (binance_spot) on the
# pre-registration state changes the expected set and empties every season
# its native windows join until the next publication.
psql_in template1 -c 'CREATE DATABASE board_control TEMPLATE pre_registration'
psql_in board_control -c "INSERT INTO arena.leaderboard_capture_contracts
  SELECT id, adapter_slug, 'arena.ingest.leaderboard-acquisition-manifest@3',
         'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
    FROM arena.sources WHERE slug = 'binance_spot'"
if [[ "$(expected_set board_control)" == "$EXPECTED_BEFORE" ]]; then
  echo 'control: a leaderboard capture registration did not change the expected set' >&2
  exit 1
fi
expect_count 'control: a leaderboard capture registration empties the seasons' \
  "$(serving_state board_control)" '30D:none|7D:none|90D:none'
echo 'register-mexc-profile-capture-contract.pg17: control (leaderboard registration) empties serving as in #508'
# Snapshot: registered, no attempt yet (rollback case).
psql_in template1 -c 'CREATE DATABASE registered TEMPLATE postgres'

# ---------------------------------------------------------------------------
# exact: the mexc_futures row is the literal reviewed @1 row; every other
# registered row is the code registry, field by field. (The code registry's
# mexc_futures entry is @3 since #953; @2 and @3 are proved in their own scripts.)
# ---------------------------------------------------------------------------
# bitget_bots_futures / bitget_bots_spot @1 by 20261204201842 (proved in
# register-bitget-bots-profile-capture-contracts.pg17.sh): the code registry
# holds them, so the database holds the whole code registry only after it.
psql_in postgres -f "$MIGRATIONS/20261204201842_register_bitget_bots_profile_capture_contracts.sql"
# gtrade @1 by 20261204215228 (proved in
# register-gtrade-profile-capture-contract.pg17.sh): the code registry holds
# it, so the database holds the whole code registry only after it.
psql_in postgres -f "$MIGRATIONS/20261204215228_register_gtrade_profile_capture_contract.sql"
# bitget_futures @1 by 20261216123944 (proved in
# register-bitget-futures-profile-capture-contract.pg17.sh): the code
# registry holds it, so the database holds the whole code registry only
# after it.
psql_in postgres -f "$MIGRATIONS/20261216123944_register_bitget_futures_profile_capture_contract.sql"
# xt_futures @1 by 20261216131438 (proved in
# register-xt-futures-profile-capture-contract.pg17.sh): the code registry
# holds it, so the database holds the whole code registry only after it.
psql_in postgres -f "$MIGRATIONS/20261216131438_register_xt_futures_profile_capture_contract.sql"
# phemex_futures @1 by 20261216145654 (proved in
# register-phemex-futures-profile-capture-contract.pg17.sh): the code registry
# holds it, so the database holds the whole code registry only after it.
psql_in postgres -f "$MIGRATIONS/20261216145654_register_phemex_profile_capture_contract.sql"
REGISTRY_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
const {
  PROFILE_CAPTURE_CONTRACTS,
  profileCaptureContractSha256,
} = require("./lib/ingest/profile-capture/contract")
const rows = [...PROFILE_CAPTURE_CONTRACTS.values()].map((contract) => ({
  source_slug: contract.sourceSlug,
  capture_contract: contract.captureContract,
  contract_sha256: profileCaptureContractSha256(contract),
  timeframes: [...contract.timeframes],
  attestable_metrics: Object.keys(contract.metrics).sort(),
}))
process.stdout.write(JSON.stringify(rows))
')"

psql_in postgres -v registry="$REGISTRY_JSON" <<'SQL'
CREATE TEMPORARY TABLE code_registry AS
SELECT
  item->>'source_slug' AS source_slug,
  item->>'capture_contract' AS capture_contract,
  item->>'contract_sha256' AS contract_sha256,
  ARRAY(SELECT value::smallint FROM jsonb_array_elements_text(item->'timeframes') WITH ORDINALITY AS t(value, ord) ORDER BY ord) AS timeframes,
  ARRAY(SELECT value FROM jsonb_array_elements_text(item->'attestable_metrics') WITH ORDINALITY AS m(value, ord) ORDER BY ord) AS attestable_metrics
FROM jsonb_array_elements(:'registry'::jsonb) AS item;
-- gate_futures is registered later (20261204200352, proved in
-- register-gate-futures-profile-capture-contract.pg17.sh); this fixture has no
-- such source, so its code registry row is out of scope here.
DELETE FROM code_registry WHERE source_slug = 'gate_futures';
-- This migration's row: the reviewed @1 values, not the live code contract.
DELETE FROM code_registry WHERE source_slug = 'mexc_futures';
INSERT INTO code_registry VALUES (
  'mexc_futures', 'mexc_futures-profile-capture@1',
  'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7',
  '{30}', '{pnl,roi}');

CREATE TEMPORARY TABLE registered AS
SELECT source.slug AS source_slug, contract.capture_contract, contract.contract_sha256,
       contract.timeframes, contract.attestable_metrics
FROM arena.profile_capture_contracts AS contract
JOIN arena.sources AS source ON source.id = contract.source_id;

DO $exact$
DECLARE
  v_missing text;
  v_extra text;
BEGIN
  SELECT string_agg(format('%s', c), '; ') INTO v_missing
  FROM (SELECT * FROM code_registry EXCEPT SELECT * FROM registered) AS c;
  SELECT string_agg(format('%s', r), '; ') INTO v_extra
  FROM (SELECT * FROM registered EXCEPT SELECT * FROM code_registry) AS r;
  IF v_missing IS NOT NULL OR v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'registry drift: code-only [%], database-only [%]', v_missing, v_extra;
  END IF;
  IF (SELECT count(*) FROM registered) <> (SELECT count(*) FROM code_registry) THEN
    RAISE EXCEPTION 'registered row count differs from the code registry';
  END IF;
  IF (SELECT count(*) FROM registered
      WHERE source_slug = 'mexc_futures'
        AND capture_contract = 'mexc_futures-profile-capture@1'
        AND contract_sha256 =
            'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7'
        AND timeframes = '{30}' AND attestable_metrics = '{pnl,roi}') <> 1 THEN
    RAISE EXCEPTION 'the mexc_futures contract is not registered for pnl, roi at 30D';
  END IF;
END
$exact$;
SQL
expect_failure_in postgres 'a drifted contract hash cannot start an attempt' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1901, 30,
     'mexc_futures-profile-capture@1', repeat('0', 64), NULL)"
MEXC_SHA="$(psql_in postgres -Atc "SELECT contract_sha256 FROM arena.profile_capture_contracts WHERE source_id = 19")"
for tf in 7 90; do
  expect_failure_in postgres "the registered contract cannot start a ${tf}d attempt" \
    "is not registered for source 19 timeframe $tf" \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1901, $tf,
       'mexc_futures-profile-capture@1', '$MEXC_SHA', NULL)"
done
echo 'register-mexc-profile-capture-contract.pg17: order and exact registration ok'

# ---------------------------------------------------------------------------
# refusal: replay, drifted earlier registration, adapter / product mismatch,
# missing source. Each refuses the whole migration; nothing lands.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'a replay is refused' \
  'source mexc_futures already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused replay changed the registry' "$(registered_count postgres)" 17

clone() {
  psql_in template1 -c "CREATE DATABASE $1 TEMPLATE pre_registration"
}

clone drifted
psql_in drifted -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, 'mexc_futures-profile-capture@1', repeat('b', 64), '{30}', '{roi}')"
expect_failure_in drifted 'an earlier registration with a drifted hash is refused' \
  'source mexc_futures already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to a drifted one' \
  "$(mexc_count drifted)" 1

clone wrong_adapter
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'mexc_v2' WHERE slug = 'mexc_futures'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source mexc_futures uses adapter mexc_v2, reviewed mexc' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(mexc_count wrong_adapter)" 0

clone wrong_product
psql_in wrong_product -c "UPDATE arena.sources SET product_type = 'spot' WHERE slug = 'mexc_futures'"
expect_failure_in wrong_product 'a product-type mismatch is refused' \
  'profile capture contract source mexc_futures is product type spot, reviewed futures' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(mexc_count wrong_product)" 0

clone missing_source
psql_in missing_source -c "UPDATE arena.sources SET slug = 'mexc_futures_retired' WHERE slug = 'mexc_futures'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source mexc_futures does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(registered_count missing_source)" 10
echo 'register-mexc-profile-capture-contract.pg17: refusals ok'

# ---------------------------------------------------------------------------
# TypeScript side: the production capture path over the fixtures.
#   gen.ts <attempt_id> <exchange_trader_id> <timeframe>
# prints the contract hash, the outcome, the manifest and the exact
# publishProfile parameters ($2..$20) of the stored block.
# ---------------------------------------------------------------------------
GEN="$TMP_ROOT/gen.ts"
cat >"$GEN" <<TS
import { readFileSync } from 'fs'
import { join } from 'path'
import { mexcAdapter } from '$ROOT_DIR/lib/ingest/adapters/mexc/index'
import { parseMexcProfile } from '$ROOT_DIR/lib/ingest/adapters/mexc/parsers'
import { buildProfileAcquisition, lastStatsBlock } from '$ROOT_DIR/lib/ingest/profile-capture/capture'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
  type ProfileCaptureContract,
} from '$ROOT_DIR/lib/ingest/profile-capture/contract'
import { validateStats } from '$ROOT_DIR/lib/ingest/staging/validate'
import { PROFILE_PUBLICATION_EPOCH_KEY } from '$ROOT_DIR/lib/ingest/serving/profile-stats-sql'

const FIXTURES = '$ROOT_DIR/lib/ingest/adapters/mexc/__tests__/fixtures'
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
const [attemptId, trader, tfText] = process.argv.slice(2)
const timeframe = Number(tfText) as 7 | 30 | 90
const slug = 'mexc_futures'
const live = getProfileCaptureContract(slug)
if (!live) throw new Error(slug + ' has no profile capture contract in the code registry')
// The @1 contract 20261201102006 registered: the code contract document with
// the @1 name, the 30D-only window list and the roi / pnl metric declarations
// only (the code contract lists more since @3). Its hash must be the reviewed
// one.
const contract: ProfileCaptureContract = {
  ...live,
  captureContract: 'mexc_futures-profile-capture@1',
  timeframes: [30],
  metrics: { roi: live.metrics.roi, pnl: live.metrics.pnl },
}
if (
  profileCaptureContractSha256(contract) !==
  'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7'
) {
  throw new Error('the frozen @1 contract is not the document 20261201102006 registered')
}

async function pagesOf() {
  const answer = (url: string): unknown => {
    const parsed = new URL(url)
    const route = parsed.pathname.replace('/api/platform/futures/copyFutures/api/v1/', '')
    if (route === 'trader') return fixture('trader-30.json')
    if (route === 'trader/statAccumulate') {
      return parsed.searchParams.get('dataType') === 'DAY_PNL'
        ? fixture('day-pnl-30.json') : fixture('accumulate-30.json')
    }
    if (route === 'trader/abilityRating') return fixture('ability-30.json')
    if (route === 'trader/holdStats') return fixture('hold-30.json')
    if (route === 'trader/contract/stat') return fixture('contract-stat-30.json')
    throw new Error('unexpected request ' + url)
  }
  const session = {
    sourceSlug: slug,
    page: async () => ({ goto: async () => undefined, waitForLoadState: async () => undefined }),
    pageFetch: async (template: { url: string }) => ({ status: 200, json: answer(template.url) }),
    paced: (fn: () => unknown) => fn(),
  }
  const src = { slug, meta: {}, currency: 'USDT' }
  return (await mexcAdapter.getProfile!(session as never, src as never, trader, timeframe)).pages
}

async function main() {
  const pages = await pagesOf()
  const ctx = { sourceSlug: slug, currency: 'USDT', tfLabelMap: {},
    scrapedAt: new Date(Date.now() - 60_000).toISOString(), meta: {} }
  const profiles = pages.map((p) => parseMexcProfile(p.payload, ctx as never))
  const parsed = lastStatsBlock(profiles, timeframe)?.block ?? null
  const stored = parsed === null ? null : (validateStats([parsed], []).valid[0] ?? null)
  const sha = profileCaptureContractSha256(contract!)
  const result = buildProfileAcquisition({ contract: contract!, contractSha256: sha, attemptId,
    exchangeTraderId: trader, timeframe, pages, parsed, stored })
  const lit = (v: unknown): string =>
    v === null || v === undefined ? 'NULL'
      : typeof v === 'number' || typeof v === 'boolean' ? String(v)
      : "'" + String(v).split("'").join("''") + "'"
  const s = stored ?? parsed
  const params = s === null ? null : [
    s.timeframe, s.asOf, 'USDT', s.roi, s.pnl, s.sharpe, s.mdd, s.winRate, s.winPositions,
    s.totalPositions, s.copierPnl, s.copierCount, s.aum, s.volume, s.profitShareRate,
    s.holdingDurationAvgHours === null ? null : s.holdingDurationAvgHours * 3600,
    s.tradingPreferences ? JSON.stringify(s.tradingPreferences) : null,
    JSON.stringify({ ...s.extras, [PROFILE_PUBLICATION_EPOCH_KEY]: Date.parse(s.asOf) }),
    s.extras.fills_metrics_complete === false,
  ].map(lit).join(', ')
  process.stdout.write(JSON.stringify({
    sha, contract: contract!.captureContract, terminal: result.terminalState,
    reason: result.reasonCode ?? null, run: result.sourceRunId ?? null,
    manifest: result.manifest ?? null, roi: s?.roi ?? null,
    metrics: '{' + (result.attestedMetrics ?? []).join(',') + '}', params,
  }))
}
main().catch((error) => { console.error(error); process.exit(1) })
TS

gen() { (cd "$ROOT_DIR" && npx --no-install tsx "$GEN" "$@"); }
field() { node -e 'const v = JSON.parse(process.argv[1])[process.argv[2]]; process.stdout.write(v === null ? "" : typeof v === "string" ? v : JSON.stringify(v))' "$1" "$2"; }

UPSERT_SQL="$(node -e '
const s = require("fs").readFileSync(process.argv[1], "utf8")
const key = s.match(/PROFILE_PUBLICATION_EPOCH_KEY = \x27([^\x27]+)\x27/)
const m = s.match(/PROFILE_STATS_UPSERT_SQL = `([\s\S]*?)`/)
if (!key || !m) { console.error("profile stats SQL not found"); process.exit(1) }
process.stdout.write(m[1].split("${PROFILE_PUBLICATION_EPOCH_KEY}").join(key[1]))
' "$WRITER_MODULE")"
PREPARE="PREPARE profile_upsert(bigint, smallint, timestamptz, text, numeric, numeric, numeric,
  numeric, numeric, integer, integer, numeric, integer, numeric, numeric, numeric, numeric, jsonb,
  jsonb, boolean, bigint, text[]) AS $UPSERT_SQL;"

# capture_and_publish <trader_id> <exchange_trader_id> <timeframe>
# Runs one worker attempt through the RPCs and the writer; leaves the
# generator JSON in $LAST_JSON.
capture_and_publish() {
  local trader="$1" ext="$2" tf="$3"
  local attempt_id json seq raw_id contract
  attempt_id="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
  json="$(gen "$attempt_id" "$ext" "$tf")"
  contract="$(field "$json" contract)"
  if [[ "$(field "$json" terminal)" != complete ]]; then
    echo "mexc_futures ${tf}d: capture ended $(field "$json" terminal)/$(field "$json" reason)" >&2
    exit 1
  fi
  raw_id="$(psql_in postgres -At -c "SELECT nextval('public.raw_ids')")"
  seq="$(psql_in postgres -At -v sha="$(field "$json" sha)" -v id="$attempt_id" -v contract="$contract" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 19, $trader, $tf, :'contract', :'sha', NULL);
SQL
)"
  psql_in postgres -v id="$attempt_id" -v contract="$contract" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($raw_id, 19, 'tier_b', $trader, $tf, clock_timestamp(),
  'raw/$raw_id', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', :'contract')));
SQL
  psql_in postgres -v id="$attempt_id" -v run="$(field "$json" run)" -v manifest="$(field "$json" manifest)" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, $raw_id,
  :'run', :'manifest'::jsonb);
SQL
  psql_in postgres -c "$PREPARE" \
    -c "EXECUTE profile_upsert($trader, $(field "$json" params), $seq, '$(field "$json" metrics)')" \
    >/dev/null
  LAST_JSON="$json"
  LAST_SEQ="$seq"
}

evidence() {
  psql_in postgres -At -c "SELECT coalesce(profile_evidence_metrics::text, 'NULL')
    FROM arena.trader_stats WHERE trader_id = $1 AND timeframe = $2"
}

# ---------------------------------------------------------------------------
# positive: the native window and both derived windows attest {pnl,roi}.
# ---------------------------------------------------------------------------
capture_and_publish 1901 02298603 30
if [[ "$(field "$LAST_JSON" metrics)" != '{pnl,roi}' ]]; then
  echo "mexc_futures 30d: capture attested $(field "$LAST_JSON" metrics)" >&2
  exit 1
fi
expect_count 'mexc_futures 30d: the trigger kept' "$(evidence 1901 30)" '{pnl,roi}'
# The recorded 30D values landed (trader.data.roi x100, trader.data.pnl).
expect_count 'mexc 30D stored roi/pnl' \
  "$(psql_in postgres -At -c "SELECT roi || '/' || pnl FROM arena.trader_stats WHERE trader_id = 1901 AND timeframe = 30")" \
  '56.84/2431.95904'

# A later write that changes the ROI (no new attestation) keeps only pnl.
psql_in postgres >/dev/null <<'SQL'
UPDATE arena.trader_stats SET roi = roi + 1 WHERE trader_id = 1901 AND timeframe = 30;
SQL
expect_count 'mexc 30D after an unattested ROI change' "$(evidence 1901 30)" '{pnl}'
echo 'register-mexc-profile-capture-contract.pg17: a complete 30D capture attests pnl, roi'

# negative: 7D and 90D are not contracted under @1. Their profile writes carry no
# attempt (none can be started, see exact), so no metric is attested, and the
# 30D attestation cannot be stamped onto them.
psql_in postgres >/dev/null <<'SQL'
INSERT INTO arena.trader_stats (trader_id, timeframe, as_of, roi, pnl)
VALUES (1901, 7, now(), 151.86, 461.34712), (1901, 90, now(), 151.86, 461.34712);
SQL
for tf in 7 90; do
  expect_count "mexc_futures ${tf}d: an uncontracted write attests nothing" "$(evidence 1901 "$tf")" 'NULL'
  expect_failure_in postgres "the 30D attestation cannot be stamped on the ${tf}d row" \
    "is not a complete capture of trader 1901 timeframe $tf" \
    "UPDATE arena.trader_stats SET profile_evidence_attempt_seq = $LAST_SEQ,
       profile_evidence_metrics = '{pnl,roi}' WHERE trader_id = 1901 AND timeframe = $tf"
done
echo 'register-mexc-profile-capture-contract.pg17: 7D and 90D profile writes are never attested'

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while attempts cite the contract' \
  'profile attempts cite mexc_futures-profile-capture@1' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' "$(registered_count postgres)" 17

psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'rollback leaves the other contracts' "$(registered_count registered)" 10
expect_count 'rollback removes the contract' "$(mexc_count registered)" 0
expect_failure_in registered 'the registry is append-only again after the rollback' \
  'profile capture contracts are append-only' \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 1"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'a second rollback is a no-op' "$(registered_count registered)" 10
psql_in registered -f "$MIGRATIONS/$REGISTER"
expect_count 'the migration applies again after the rollback' "$(mexc_count registered)" 1

psql_in template1 -c 'CREATE DATABASE drifted_rollback TEMPLATE pre_registration'
psql_in drifted_rollback -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, 'mexc_futures-profile-capture@1', repeat('c', 64), '{30}', '{pnl,roi}')"
expect_failure_in drifted_rollback 'the rollback refuses a row it did not register' \
  'source mexc_futures does not hold exactly the 20261201102006 registration' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' "$(mexc_count drifted_rollback)" 1
echo 'register-mexc-profile-capture-contract.pg17: rollback ok'
echo 'register-mexc-profile-capture-contract.pg17: all checks passed'
