#!/usr/bin/env bash
# PostgreSQL 17 proof for
# 20261217162346_register_bitget_futures_uta_profile_capture_contract, its
# rollback, and the bitget_futures type 2 (UTA portfolio) profile capture it
# registers next to the type 1 contract of 20261216123944 (#1584, #953).
# Owns an isolated cluster on a private socket; never connects to application
# data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object, migration and the rollback run as a NOSUPERUSER postgres role (the
# table owner), so a statement only a superuser may run fails here exactly as
# it does in production.
#
# The captures are REAL: the recorded in-page uta/details + uta/performance
# responses of one type 2 portfolio
# (lib/ingest/adapters/bitget/__tests__/fixtures/uta-profile-capture-{7,30,90}.json,
# 2026-12-17) and the recorded traderDetailPageV2 + cycleData responses of one
# type 1 trader (profile-detail-v2.json, profile-cycle-30.json), replayed
# through the adapter's own getProfile, routed by its own
# profileCaptureContractFor, parsed by its parser, judged by
# buildProfileAcquisition with the live code contract and its hash, and
# written with the exact PROFILE_STATS_UPSERT_SQL. No request is made.
#
# Registration state before this migration (the code registry is compared
# with the database row by row, so every earlier registration is applied):
#   20261117015119 register_profile_capture_contracts
#   20261120235710 register_blofin_spot_profile_capture_contract
#   20261121000026 register_bitget_cfd_profile_capture_contract
#   20261128180606 register_btcc_okx_profile_capture_contracts
#   20261201102006 register_mexc_profile_capture_contract (@1)
#   20261204140109 register_mexc_profile_capture_contract_v2 (@2)
#   20261204194819 register_mexc_profile_capture_contract_v3 (@3)
#   20261204200352 register_gate_futures_profile_capture_contract
#   20261216123944 register_bitget_futures_profile_capture_contract (type 1)
# (20261204201842 bitget_bots, 20261204215228 gtrade, 20261216131438 xt and
# 20261216145654 phemex need sources this fixture does not hold; they have
# their own proofs and are left out of the code-registry comparison here.)
#
# Proves:
#   order    - the registration refuses to run before the ledger (215328) and
#              before the type 1 registration (123944) it sits next to;
#   serving  - the expected set and the public serving read side are the real
#              readers (lib/serving-read-side.sh); with bitget_futures active,
#              serving, leaderboard-capture registered and 7D/30D/90D native,
#              every season is sealed and serving. None of those readers
#              mentions arena.profile_capture_contracts, nor does any
#              migration that defines the publication score-row readers, and
#              applying this migration (a second contract row for a source
#              that already has one) leaves the expected set, every season's
#              public row count and bitget_futures' public row count in every
#              season byte-identical; a new seal after it serves the same (no
#              #508-style emptying). Control: a LEADERBOARD capture
#              registration of another source on the same state does change
#              the expected set and empties every season;
#   exact    - both bitget_futures rows are the literal reviewed rows and the
#              code registry's contracts (name, sha256, timeframes, sorted
#              metric keys); every registered row is the code registry (primary
#              and additional contracts) field by field, plus the superseded
#              mexc_futures @1 and @2 rows; start accepts each contract at 7D,
#              30D and 90D and refuses a drifted hash;
#   refusal  - a replay, a missing type 1 row, a drifted type 1 row, an
#              adapter mismatch, a product-type mismatch and a missing source
#              each refuse the whole migration, and nothing lands;
#   positive - a complete type 2 capture of each window closes its attempt
#              under the UTA contract and the writer's stamp survives the
#              trigger for exactly {total_positions}, with the window's own
#              count stored (9 / 56 / 67); a stamp that asks for more metrics
#              is narrowed to {total_positions}; with both rows registered a
#              type 1 capture still completes under its own contract (447);
#   negative - a type 2 manifest cannot finish an attempt started under the
#              type 1 contract; the attempt of one window cannot be stamped on
#              another window's row, nor on another trader's;
#   rollback - refused while an attempt cites the contract; on a registry
#              without attempts it removes exactly the UTA row and leaves the
#              type 1 row, leaves the append-only trigger enabled, is a no-op
#              on a second run, and the migration applies again after it; the
#              type 1 rollback refuses while the UTA row is registered and
#              runs after this one; a drifted row is refused.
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
REGISTER_MEXC=20261201102006_register_mexc_profile_capture_contract.sql
REGISTER_MEXC_V2=20261204140109_register_mexc_profile_capture_contract_v2.sql
REGISTER_MEXC_V3=20261204194819_register_mexc_profile_capture_contract_v3.sql
REGISTER_GATE=20261204200352_register_gate_futures_profile_capture_contract.sql
REGISTER_V1=20261216123944_register_bitget_futures_profile_capture_contract.sql
ROLLBACK_V1=20261216123944_register_bitget_futures_profile_capture_contract.rollback.sql
REGISTER=20261217162346_register_bitget_futures_uta_profile_capture_contract.sql
ROLLBACK=20261217162346_register_bitget_futures_uta_profile_capture_contract.rollback.sql
NAME=register-bitget-futures-uta-profile-capture-contract.pg17
CONTRACT='bitget_futures_uta-profile-capture@1'
CONTRACT_SHA='01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b'
V1_CONTRACT='bitget_futures-profile-capture@1'
V1_CONTRACT_SHA='2f3be0a49c345bd56f6848745cad60fec17eb25f5594876ded9671b65fd41d76'
UTA_TRADER='b0f00000000000000201'
UTA_PORTFOLIO='1500000000000000201'
V1_TRADER='bab34a7e8ab13d51a695'
CHECKS=0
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

TMP_ROOT="$(mktemp -d /tmp/bitget-futures-uta-profile-capture-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((38000 + ($$ % 7000)))}"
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
  CHECKS=$((CHECKS + 1))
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

bitget_count() {
  psql_in "$1" -tA -c "SELECT count(*) FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'bitget_futures'"
}

expect_count() {
  local label="$1" got="$2" want="$3"
  CHECKS=$((CHECKS + 1))
  if [[ "$got" != "$want" ]]; then
    echo "$label: got $got, expected $want" >&2
    exit 1
  fi
}

# shellcheck source=lib/serving-read-side.sh
source "$ROOT_DIR/supabase/migrations/__tests__/lib/serving-read-side.sh"

# bitget_futures' public rows in every serving season, one line.
bitget_rows() {
  psql_in "$1" -Atc "SELECT coalesce(string_agg(season_id || ':' || n, '|' ORDER BY season_id), 'none')
    FROM (
      SELECT view_row.season_id, count(*) AS n
        FROM public.public_ranked_leaderboard AS view_row
       WHERE view_row.source = 'bitget_futures'
         AND view_row.season_id IN (
           SELECT serving.season_id
             FROM arena.public_ranked_leaderboard_serving_seasons(statement_timestamp()) AS serving)
       GROUP BY view_row.season_id) AS per_season"
}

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
# bitget_futures in its production shape (active, serving, native {7,30,90},
# no derived window, leaderboard capture registered), and the trader of the
# recorded responses (one type 2 portfolio owner, one type 1 trader).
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
  (7, 'bitget_futures', 'bitget', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (8, 'bitget_cfd', 'bitget', 'active', 'futures', '{7,30,90}', '{}', '{}'),
  (16, 'gate_futures', 'gate', 'active', 'futures', '{7,30,90}', '{}',
   '{"legacy_platform": "gateio"}'),
  (19, 'mexc_futures', 'mexc', 'active', 'futures', '{7}', '{30,90}',
   '{"legacy_platform": "mexc"}'),
  (23, 'btcc_futures', 'btcc', 'active', 'futures', '{30}', '{7,90}', '{"legacy_platform": "btcc"}'),
  (34, 'okx_futures', 'okx', 'active', 'futures', '{90}', '{7,30}', '{}'),
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', '{}');
INSERT INTO arena.leaderboard_capture_contracts
SELECT id, adapter_slug, 'arena.ingest.leaderboard-acquisition-manifest@3',
       'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
FROM arena.sources WHERE slug IN ('binance_futures', 'bybit_copytrade', 'btcc_futures', 'mexc_futures',
                                 'gate_futures', 'bitget_futures');
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES
  (701, 7, 'bab34a7e8ab13d51a695'),
  (703, 7, 'b0f00000000000000201');
CREATE SEQUENCE public.raw_ids START 9001;
SQL

psql_in postgres -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'bitget_futures UTA profile capture contract registration requires 20261116215328' \
  "\\i $MIGRATIONS/$REGISTER"
psql_in postgres -f "$MIGRATIONS/$LEDGER"
psql_in postgres -f "$MIGRATIONS/$REGISTER_FIRST"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BITGET_CFD"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BTCC_OKX"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC_V2"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC_V3"
psql_in postgres -f "$MIGRATIONS/$REGISTER_GATE"
expect_failure_in postgres 'the registration refuses to run before the type 1 registration' \
  'source bitget_futures does not hold exactly the reviewed bitget_futures-profile-capture@1 registration of 20261216123944' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused early registration landed rows' "$(bitget_count postgres)" 0
psql_in postgres -f "$MIGRATIONS/$REGISTER_V1"
expect_count 'registry before this migration' "$(registered_count postgres)" 15
expect_count 'bitget_futures holds the type 1 contract only before this migration' \
  "$(bitget_count postgres)" 1
for tf in 7 30 90; do
  expect_failure_in postgres "a type 2 attempt cannot start at ${tf}d before the registration" \
    'is not registered for source' \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 7, 703, $tf,
       '$CONTRACT', '$CONTRACT_SHA', NULL)"
done

# ---------------------------------------------------------------------------
# serving: the real expected set and serving readers, every season sealed.
# ---------------------------------------------------------------------------
serving_read_side_install postgres
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
SERVING_BEFORE="$(serving_state postgres)"
EXPECTED_BEFORE="$(expected_set postgres)"
BITGET_BEFORE="$(bitget_rows postgres)"
if [[ "$SERVING_BEFORE" == *none* ]]; then
  echo "a season does not serve before the registration: $SERVING_BEFORE" >&2
  exit 1
fi
# bitget_futures is expected (and served) in all three seasons, all native.
expect_count 'bitget_futures in the expected set before the registration' \
  "$(psql_in postgres -Atc "SELECT string_agg(season_id, ',' ORDER BY season_id)
     FROM public.arena_freshness_expected_sources() WHERE registry_slug = 'bitget_futures'")" \
  '30D,7D,90D'
expect_count 'bitget_futures public rows before the registration' "$BITGET_BEFORE" \
  '30D:3|7D:3|90D:3'
# The behavioural check below (expected set and every season's public rows
# unchanged by the registration, with the leaderboard-contract control case)
# is the proof; the readers must be the real ones the serving read side
# installed, and none of them may mention the profile registry.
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
expect_count 'serving readers that mention arena.profile_capture_contracts' \
  "$(psql_in postgres -Atc "
    SELECT count(*) FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE (n.nspname, p.proname) IN (
       ('arena', 'leaderboard_capture_contract_registered'),
       ('arena', 'freshness_expected_sources_internal'),
       ('public', 'arena_freshness_expected_sources'),
       ('arena', 'public_ranked_leaderboard_serving_seasons'),
       ('arena', 'public_ranked_leaderboard_served_sources'))
       AND p.prosrc LIKE '%profile_capture_contracts%'")" 0
# The publication score-row readers do not read the registry either: no body
# of an arena.publication_score_rows* function, in any migration, mentions
# arena.profile_capture_contracts (they read the attempts and the stats
# pointers, which this migration does not touch).
CHECKS=$((CHECKS + 1))
(cd "$ROOT_DIR" && node -e '
const fs = require("fs")
const dir = "supabase/migrations"
let bodies = 0
for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
  const sql = fs.readFileSync(dir + "/" + file, "utf8")
  const head = /CREATE (?:OR REPLACE )?FUNCTION arena\.publication_score_rows\w*\(/g
  let match
  while ((match = head.exec(sql)) !== null) {
    const open = /AS (\$[A-Za-z_]*\$)/.exec(sql.slice(match.index))
    if (!open) throw new Error(file + ": no dollar-quoted body")
    const start = match.index + open.index + open[0].length
    const end = sql.indexOf(open[1], start)
    if (end < 0) throw new Error(file + ": unterminated body")
    bodies += 1
    if (sql.slice(start, end).includes("profile_capture_contracts")) {
      throw new Error(file + ": a publication score-row reader reads arena.profile_capture_contracts")
    }
  }
}
if (bodies === 0) throw new Error("no arena.publication_score_rows* body found")
process.stdout.write(bodies + " publication score-row reader bodies checked\n")
')
echo "$NAME: every season serves before ($SERVING_BEFORE; bitget_futures $BITGET_BEFORE)"

# Snapshot the pre-registration state for the refusal cases.
psql_in template1 -c 'CREATE DATABASE pre_registration TEMPLATE postgres'

psql_in postgres -f "$MIGRATIONS/$REGISTER"
expect_count 'registry after this migration' "$(registered_count postgres)" 16
expect_count 'bitget_futures holds both contracts after this migration' "$(bitget_count postgres)" 2
expect_count 'the expected set is unchanged by the registration' \
  "$(expected_set postgres)" "$EXPECTED_BEFORE"
expect_count 'every season serves the same public rows after the registration' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
expect_count 'bitget_futures serves the same public rows after the registration' \
  "$(bitget_rows postgres)" "$BITGET_BEFORE"
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
expect_count 'the next publication serves the same public rows' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
expect_count 'the next publication serves the same bitget_futures rows' \
  "$(bitget_rows postgres)" "$BITGET_BEFORE"
echo "$NAME: expected set and public serving unchanged"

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
CHECKS=$((CHECKS + 1))
expect_count 'control: a leaderboard capture registration empties the seasons' \
  "$(serving_state board_control)" '30D:none|7D:none|90D:none'
echo "$NAME: control (leaderboard registration) empties serving as in #508"
# Snapshot: registered, no attempt yet (rollback case).
psql_in template1 -c 'CREATE DATABASE registered TEMPLATE postgres'

# ---------------------------------------------------------------------------
# exact: the registered rows are the code registry (primary and additional
# contracts), field by field, plus the superseded mexc_futures @1 and @2
# rows; both bitget_futures rows are the literal reviewed rows.
# ---------------------------------------------------------------------------
REGISTRY_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
const {
  PROFILE_CAPTURE_CONTRACTS_BY_NAME,
  profileCaptureContractSha256,
} = require("./lib/ingest/profile-capture/contract")
const rows = [...PROFILE_CAPTURE_CONTRACTS_BY_NAME.values()].map((contract) => ({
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
-- bitget_bots_futures / bitget_bots_spot are registered later (20261204201842,
-- proved in register-bitget-bots-profile-capture-contracts.pg17.sh); this
-- fixture holds neither source.
DELETE FROM code_registry WHERE source_slug IN ('bitget_bots_futures', 'bitget_bots_spot');
-- gtrade is registered later too (20261204215228, proved in
-- register-gtrade-profile-capture-contract.pg17.sh).
DELETE FROM code_registry WHERE source_slug = 'gtrade';
-- xt_futures is registered by its own migration (20261216131438, proved in
-- register-xt-futures-profile-capture-contract.pg17.sh); this fixture does not apply it.
DELETE FROM code_registry WHERE source_slug = 'xt_futures';
-- phemex_futures is registered by its own migration (20261216145654, proved in
-- register-phemex-futures-profile-capture-contract.pg17.sh); this fixture does not apply it.
DELETE FROM code_registry WHERE source_slug = 'phemex_futures';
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
  -- The registered rows the code registry no longer holds: the superseded
  -- mexc_futures @1 (20261201102006) and @2 (20261204140109).
  SELECT string_agg(format('%s', r), '; ') INTO v_extra
  FROM (
    SELECT * FROM registered
    EXCEPT SELECT * FROM code_registry
    EXCEPT SELECT 'mexc_futures', 'mexc_futures-profile-capture@1',
                  'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7',
                  '{30}'::smallint[], '{pnl,roi}'::text[]
    EXCEPT SELECT 'mexc_futures', 'mexc_futures-profile-capture@2',
                  '527b93274cc62f5e3cb547c81456bbdd9111ddd86cfe534d0b5d272584825c64',
                  '{30,90}'::smallint[], '{pnl,roi}'::text[]
  ) AS r;
  IF v_missing IS NOT NULL OR v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'registry drift: code-only [%], database-only [%]', v_missing, v_extra;
  END IF;
  IF (SELECT count(*) FROM registered) <> (SELECT count(*) FROM code_registry) + 2 THEN
    RAISE EXCEPTION 'registered row count is not the code registry plus the superseded mexc_futures @1 and @2 rows';
  END IF;
  IF (SELECT count(*) FROM registered WHERE source_slug = 'bitget_futures') <> 2
     OR (SELECT count(*) FROM registered
      WHERE source_slug = 'bitget_futures'
        AND capture_contract = 'bitget_futures_uta-profile-capture@1'
        AND contract_sha256 = '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b'
        AND timeframes = '{7,30,90}' AND attestable_metrics = '{total_positions}') <> 1
     OR (SELECT count(*) FROM registered
      WHERE source_slug = 'bitget_futures'
        AND capture_contract = 'bitget_futures-profile-capture@1'
        AND contract_sha256 = '2f3be0a49c345bd56f6848745cad60fec17eb25f5594876ded9671b65fd41d76'
        AND timeframes = '{7,30,90}' AND attestable_metrics = '{total_positions}') <> 1 THEN
    RAISE EXCEPTION 'bitget_futures does not hold exactly the type 1 and type 2 contracts for total_positions at 7D, 30D, 90D';
  END IF;
  IF (SELECT count(*) FROM code_registry
      WHERE source_slug = 'bitget_futures'
        AND capture_contract = 'bitget_futures_uta-profile-capture@1'
        AND contract_sha256 = '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b') <> 1 THEN
    RAISE EXCEPTION 'the code registry does not hold the reviewed bitget_futures UTA contract';
  END IF;
END
$exact$;
SQL
# start_probe <trader> <contract> <timeframe> <sha>: start inside a
# transaction that is rolled back, so an accepted probe leaves no attempt.
start_probe() {
  psql_in postgres -At <<SQL
BEGIN;
SELECT 'accepted' FROM arena.start_profile_acquisition_attempt(
  gen_random_uuid(), 7, $1, $3, '$2', '$4', NULL);
ROLLBACK;
SQL
}
for tf in 7 30 90; do
  expect_count "start accepts the UTA contract at ${tf}d" \
    "$(start_probe 703 "$CONTRACT" "$tf" "$CONTRACT_SHA")" 'accepted'
  expect_count "start still accepts the type 1 contract at ${tf}d" \
    "$(start_probe 701 "$V1_CONTRACT" "$tf" "$V1_CONTRACT_SHA")" 'accepted'
  expect_failure_in postgres "a drifted UTA contract hash cannot start a ${tf}d attempt" \
    "is not registered for source 7 timeframe $tf" \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 7, 703, $tf,
       '$CONTRACT', repeat('0', 64), NULL)"
  expect_failure_in postgres "the UTA name with the type 1 hash cannot start a ${tf}d attempt" \
    "is not registered for source 7 timeframe $tf" \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 7, 703, $tf,
       '$CONTRACT', '$V1_CONTRACT_SHA', NULL)"
done
expect_count 'the probes left no attempt behind' \
  "$(psql_in postgres -Atc 'SELECT count(*) FROM arena.profile_acquisition_attempts')" 0
echo "$NAME: order and exact registration ok"

# ---------------------------------------------------------------------------
# refusal: replay, missing or drifted type 1 row, adapter / product mismatch,
# missing source. Each refuses the whole migration; nothing lands.
# ---------------------------------------------------------------------------
PRESTATE='source bitget_futures does not hold exactly the reviewed bitget_futures-profile-capture@1 registration of 20261216123944'
expect_failure_in postgres 'a replay is refused' "$PRESTATE" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused replay changed the registry' "$(registered_count postgres)" 16

clone() {
  psql_in template1 -c "CREATE DATABASE $1 TEMPLATE pre_registration"
}

clone drifted_v1
psql_in drifted_v1 -c "ALTER TABLE arena.profile_capture_contracts
    DISABLE TRIGGER profile_capture_contracts_reject_row_mutation;
  UPDATE arena.profile_capture_contracts SET contract_sha256 = repeat('b', 64)
   WHERE source_id = 7;
  ALTER TABLE arena.profile_capture_contracts
    ENABLE TRIGGER profile_capture_contracts_reject_row_mutation"
expect_failure_in drifted_v1 'a drifted type 1 registration is refused' "$PRESTATE" \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to a drifted one' \
  "$(bitget_count drifted_v1)" 1

clone extra_row
psql_in extra_row -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (7, '$CONTRACT', repeat('c', 64), '{7,30,90}', '{total_positions}')"
expect_failure_in extra_row 'an earlier UTA registration with a drifted hash is refused' \
  "$PRESTATE" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a third row' "$(bitget_count extra_row)" 2

clone wrong_adapter
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'bitget_v2' WHERE slug = 'bitget_futures'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source bitget_futures uses adapter bitget_v2, reviewed bitget' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (adapter) landed rows' "$(bitget_count wrong_adapter)" 1

clone wrong_product
psql_in wrong_product -c "UPDATE arena.sources SET product_type = 'spot' WHERE slug = 'bitget_futures'"
expect_failure_in wrong_product 'a product-type mismatch is refused' \
  'profile capture contract source bitget_futures is product type spot, reviewed futures' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (product) landed rows' "$(bitget_count wrong_product)" 1

clone missing_source
psql_in missing_source -c "UPDATE arena.sources SET slug = 'bitget_futures_retired' WHERE slug = 'bitget_futures'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source bitget_futures does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (missing source) landed rows' \
  "$(registered_count missing_source)" 15
echo "$NAME: refusals ok"

# ---------------------------------------------------------------------------
# TypeScript side: the production capture path over the fixtures.
#   gen.ts <attempt_id> <kind 1|2> <exchange_trader_id> <timeframe>
# prints the contract the adapter routes the trader to, its hash, the outcome,
# the manifest and the exact publishProfile parameters ($2..$20) of the
# stored block.
# ---------------------------------------------------------------------------
GEN="$TMP_ROOT/gen.ts"
cat >"$GEN" <<TS
import { readFileSync } from 'fs'
import { join } from 'path'
import { bitgetAdapter } from '$ROOT_DIR/lib/ingest/adapters/bitget/index'
import { parseBitgetProfile } from '$ROOT_DIR/lib/ingest/adapters/bitget/parsers'
import { BITGET_FUTURES_CYCLE_DATA_URL } from '$ROOT_DIR/lib/ingest/adapters/bitget/futures-profile-capture-contract'
import { BITGET_FUTURES_UTA_PERFORMANCE_URL } from '$ROOT_DIR/lib/ingest/adapters/bitget/futures-uta-profile-capture-contract'
import { buildProfileAcquisition, lastStatsBlock } from '$ROOT_DIR/lib/ingest/profile-capture/capture'
import {
  getProfileCaptureContract,
  getProfileCaptureContractByName,
  profileCaptureContractSha256,
} from '$ROOT_DIR/lib/ingest/profile-capture/contract'
import { validateStats } from '$ROOT_DIR/lib/ingest/staging/validate'
import { PROFILE_PUBLICATION_EPOCH_KEY } from '$ROOT_DIR/lib/ingest/serving/profile-stats-sql'

const FIXTURES = '$ROOT_DIR/lib/ingest/adapters/bitget/__tests__/fixtures'
const fixture = (name: string): any =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
const [attemptId, kind, trader, tfText] = process.argv.slice(2)
const timeframe = Number(tfText) as 7 | 30 | 90
const slug = 'bitget_futures'
const src = { slug, meta: {}, currency: 'USDT', leaderboard_url: null }
// The window's board row decides the account kind, as in Tier-B.
const boardRow = kind === '2'
  ? { type: 2, portfolioId: '$UTA_PORTFOLIO', traderUid: trader }
  : { type: 1, traderUid: trader }
// The contract the worker resolves for this trader (tier-b-profiles.ts).
const name = bitgetAdapter.profileCaptureContractFor!(src as never, null, boardRow)
if (name === null) throw new Error('the adapter routes the trader to no contract')
const primary = getProfileCaptureContract(slug)!
const contract = name === primary.captureContract ? primary : getProfileCaptureContractByName(slug, name)
const want = kind === '2' ? ['$CONTRACT', '$CONTRACT_SHA'] : ['$V1_CONTRACT', '$V1_CONTRACT_SHA']
if (contract.captureContract !== want[0] || profileCaptureContractSha256(contract) !== want[1]) {
  throw new Error('the code contract is not the document the migrations register')
}

async function pagesOf() {
  const answer = (url: string): unknown => {
    if (kind === '2') {
      const recorded = fixture('uta-profile-capture-' + timeframe + '.json')
      if (url.endsWith('/uta/details')) return recorded.details
      if (url === BITGET_FUTURES_UTA_PERFORMANCE_URL) return recorded.performance
      if (url.endsWith('/uta/cycleChartData')) return { code: '200', data: {}, params: [] }
    } else {
      if (url.endsWith('/traderDetailPageV2')) return fixture('profile-detail-v2.json')
      if (url === BITGET_FUTURES_CYCLE_DATA_URL) return fixture('profile-cycle-' + timeframe + '.json')
    }
    throw new Error('unexpected request ' + url)
  }
  const session = {
    sourceSlug: slug,
    page: async () => ({ goto: async () => undefined, waitForLoadState: async () => undefined }),
    pageFetch: async (template: { url: string }) => ({ status: 200, json: answer(template.url) }),
    paced: (fn: () => unknown) => fn(),
  }
  return (await bitgetAdapter.getProfile!(session as never, src as never, trader, timeframe,
    null, { intent: 'scheduled_full', boardRow })).pages
}

async function main() {
  const pages = await pagesOf()
  const ctx = { sourceSlug: slug, currency: 'USDT', tfLabelMap: {},
    scrapedAt: new Date(Date.now() - 60_000).toISOString(), meta: {} }
  const profiles = pages.map((p) => parseBitgetProfile(p.payload, ctx as never))
  const parsed = lastStatsBlock(profiles, timeframe)?.block ?? null
  const stored = parsed === null ? null : (validateStats([parsed], []).valid[0] ?? null)
  const sha = profileCaptureContractSha256(contract)
  const result = buildProfileAcquisition({ contract, contractSha256: sha, attemptId,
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
    sha, contract: contract.captureContract, terminal: result.terminalState,
    reason: result.reasonCode ?? null, run: result.sourceRunId ?? null,
    manifest: result.manifest ?? null, url: pages[0]?.url ?? null,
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

# capture_and_publish <kind> <trader_id> <exchange_trader_id> <timeframe> [stamp]
# Runs one worker attempt through the RPCs and the writer; leaves the
# generator JSON in $LAST_JSON and the attempt in $LAST_SEQ. The writer stamps
# the metrics the capture attested, or [stamp] when given.
capture_and_publish() {
  local kind="$1" trader_id="$2" trader="$3" tf="$4"
  local attempt_id json seq raw_id contract stamp
  attempt_id="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
  json="$(gen "$attempt_id" "$kind" "$trader" "$tf")"
  contract="$(field "$json" contract)"
  expect_count "bitget_futures type $kind ${tf}d: capture outcome" \
    "$(field "$json" terminal)/$(field "$json" reason)" 'complete/'
  expect_count "bitget_futures type $kind ${tf}d: capture attested" \
    "$(field "$json" metrics)" '{total_positions}'
  stamp="${5:-$(field "$json" metrics)}"
  raw_id="$(psql_in postgres -At -c "SELECT nextval('public.raw_ids')")"
  seq="$(psql_in postgres -At -v sha="$(field "$json" sha)" -v id="$attempt_id" -v contract="$contract" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 7, $trader_id, $tf, :'contract', :'sha', NULL);
SQL
)"
  psql_in postgres -v id="$attempt_id" -v contract="$contract" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($raw_id, 7, 'tier_b', $trader_id, $tf, clock_timestamp(),
  'raw/$raw_id', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', :'contract')));
SQL
  psql_in postgres -v id="$attempt_id" -v run="$(field "$json" run)" -v manifest="$(field "$json" manifest)" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, $raw_id,
  :'run', :'manifest'::jsonb);
SQL
  psql_in postgres -c "$PREPARE" \
    -c "EXECUTE profile_upsert($trader_id, $(field "$json" params), $seq, '$stamp')" \
    >/dev/null
  LAST_JSON="$json"
  LAST_SEQ="$seq"
}

evidence() {
  psql_in postgres -At -c "SELECT coalesce(profile_evidence_attempt_seq::text, 'NULL') || ' ' ||
      coalesce(profile_evidence_metrics::text, 'NULL')
    FROM arena.trader_stats WHERE trader_id = $1 AND timeframe = $2"
}
trades() {
  psql_in postgres -At -c "SELECT total_positions FROM arena.trader_stats
    WHERE trader_id = $1 AND timeframe = $2"
}
attempt_contract() {
  psql_in postgres -At -c "SELECT capture_contract FROM arena.profile_acquisition_attempts
    WHERE attempt_seq = $1"
}

# ---------------------------------------------------------------------------
# positive: every window of the type 2 portfolio attests its own trade count
#   (utaPerformance.data.totalTrades 9 / 56 / 67), under the UTA contract.
# ---------------------------------------------------------------------------
PERF=https://www.bitget.com/v1/trigger/public/uta/performance
capture_and_publish 2 703 "$UTA_TRADER" 7
SEQ_7="$LAST_SEQ"
expect_count 'type 2 7D page url binds portfolio and window' "$(field "$LAST_JSON" url)" \
  "$PERF?portfolioId=$UTA_PORTFOLIO&cycleTime=7"
expect_count 'type 2 7D attempt cites the UTA contract' "$(attempt_contract "$SEQ_7")" "$CONTRACT"
expect_count 'type 2 7D: the trigger kept' "$(evidence 703 7)" "$SEQ_7 {total_positions}"
expect_count 'type 2 7D stored trade count' "$(trades 703 7)" 9

# A stamp that asks for more than the capture attested is narrowed to it.
capture_and_publish 2 703 "$UTA_TRADER" 30 '{mdd,pnl,roi,total_positions,win_rate}'
SEQ_30="$LAST_SEQ"
expect_count 'type 2 30D page url binds portfolio and window' "$(field "$LAST_JSON" url)" \
  "$PERF?portfolioId=$UTA_PORTFOLIO&cycleTime=30"
expect_count 'type 2 30D: the trigger kept only what the contract attests' \
  "$(evidence 703 30)" "$SEQ_30 {total_positions}"
expect_count 'type 2 30D stored trade count' "$(trades 703 30)" 56

capture_and_publish 2 703 "$UTA_TRADER" 90
SEQ_90="$LAST_SEQ"
expect_count 'type 2 90D page url binds portfolio and window' "$(field "$LAST_JSON" url)" \
  "$PERF?portfolioId=$UTA_PORTFOLIO&cycleTime=90"
expect_count 'type 2 90D: the trigger kept' "$(evidence 703 90)" "$SEQ_90 {total_positions}"
expect_count 'type 2 90D stored trade count' "$(trades 703 90)" 67
expect_count 'type 2 7D after the other captures' "$(evidence 703 7)" "$SEQ_7 {total_positions}"

# With both rows registered, a type 1 trader still completes under its own
# contract (cycleData totalTrades 447).
capture_and_publish 1 701 "$V1_TRADER" 30
SEQ_V1="$LAST_SEQ"
expect_count 'type 1 30D attempt cites the type 1 contract' \
  "$(attempt_contract "$SEQ_V1")" "$V1_CONTRACT"
expect_count 'type 1 30D: the trigger kept' "$(evidence 701 30)" "$SEQ_V1 {total_positions}"
expect_count 'type 1 30D stored trade count' "$(trades 701 30)" 447
echo "$NAME: type 2 captures attest 9 / 56 / 67, type 1 still attests 447"

# ---------------------------------------------------------------------------
# negative: a type 2 manifest cannot finish an attempt started under the
# type 1 contract; an attestation cannot move to another window or trader.
# ---------------------------------------------------------------------------
CROSS_ID="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
CROSS_JSON="$(gen "$CROSS_ID" 2 "$UTA_TRADER" 30)"
CROSS_RAW="$(psql_in postgres -At -c "SELECT nextval('public.raw_ids')")"
CROSS_SEQ="$(psql_in postgres -At -v id="$CROSS_ID" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 7, 703, 30, '$V1_CONTRACT', '$V1_CONTRACT_SHA', NULL);
SQL
)"
psql_in postgres -v id="$CROSS_ID" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($CROSS_RAW, 7, 'tier_b', 703, 30, clock_timestamp(),
  'raw/$CROSS_RAW', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', '$V1_CONTRACT')));
SQL
CHECKS=$((CHECKS + 1))
if CROSS_OUT="$(psql_in postgres -v id="$CROSS_ID" -v run="$(field "$CROSS_JSON" run)" \
  -v manifest="$(field "$CROSS_JSON" manifest)" 2>&1 <<SQL
SELECT arena.finish_profile_acquisition_attempt($CROSS_SEQ, :'id', 'complete', NULL, $CROSS_RAW,
  :'run', :'manifest'::jsonb);
SQL
)"; then
  echo 'a type 2 manifest finished an attempt started under the type 1 contract' >&2
  exit 1
fi
if ! grep -q "profile attempt $CROSS_SEQ complete outcome is not bound to its attempt" <<<"$CROSS_OUT"; then
  echo "cross-contract finish refused for another reason: $CROSS_OUT" >&2
  exit 1
fi
expect_count 'the cross-contract attempt has no complete outcome' \
  "$(psql_in postgres -Atc "SELECT count(*) FROM arena.profile_acquisition_outcomes
     WHERE attempt_seq = $CROSS_SEQ AND terminal_state = 'complete'")" 0

expect_failure_in postgres 'the type 2 7D attempt cannot be stamped on the 30d row' \
  'is not a complete capture of trader 703 timeframe 30' \
  "UPDATE arena.trader_stats SET profile_evidence_attempt_seq = $SEQ_7,
     profile_evidence_metrics = '{total_positions}' WHERE trader_id = 703 AND timeframe = 30"
expect_failure_in postgres "the type 2 attempt cannot be stamped on the type 1 trader's row" \
  'is not a complete capture of trader 701 timeframe 30' \
  "UPDATE arena.trader_stats SET profile_evidence_attempt_seq = $SEQ_30,
     profile_evidence_metrics = '{total_positions}' WHERE trader_id = 701 AND timeframe = 30"
echo "$NAME: an attestation cannot cross contracts, windows or traders"

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while attempts cite the contract' \
  "profile attempts cite $CONTRACT" \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' "$(registered_count postgres)" 16

expect_failure_in registered 'the type 1 rollback refuses while the UTA row is registered' \
  'source bitget_futures does not hold exactly the 20261216123944 registration' \
  "\\i $ROLLBACKS/$ROLLBACK_V1"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'rollback leaves the other contracts' "$(registered_count registered)" 15
expect_count 'rollback leaves the type 1 contract only' \
  "$(psql_in registered -Atc "SELECT string_agg(capture_contract, ',')
     FROM arena.profile_capture_contracts WHERE source_id = 7")" "$V1_CONTRACT"
expect_failure_in registered 'the registry is append-only again after the rollback' \
  'profile capture contracts are append-only' \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 1"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'a second rollback is a no-op' "$(registered_count registered)" 15
psql_in registered -f "$MIGRATIONS/$REGISTER"
expect_count 'the migration applies again after the rollback' "$(bitget_count registered)" 2
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
psql_in registered -f "$ROLLBACKS/$ROLLBACK_V1"
expect_count 'the type 1 rollback runs after this one' "$(bitget_count registered)" 0

psql_in template1 -c 'CREATE DATABASE drifted_rollback TEMPLATE pre_registration'
psql_in drifted_rollback -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (7, '$CONTRACT', repeat('c', 64), '{7,30,90}', '{total_positions}')"
expect_failure_in drifted_rollback 'the rollback refuses a row it did not register' \
  'source bitget_futures does not hold exactly the 20261217162346 registration' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the drifted registry' "$(bitget_count drifted_rollback)" 2
echo "$NAME: rollback ok"
echo "$NAME: all checks passed ($CHECKS assertions)"
