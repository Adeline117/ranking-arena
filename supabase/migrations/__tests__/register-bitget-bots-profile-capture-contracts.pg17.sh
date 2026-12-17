#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204201842_register_bitget_bots_profile_capture_contracts.
# It owns an isolated cluster on a private socket and never connects to
# application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object and migration runs as a NOSUPERUSER postgres role.
#
# Chain applied on a minimal fixture of the relations it reads: the ledger
# (20261116205144, 20261116215328), every earlier registration, then
# 20261204201842.
#
# Proves:
#   order    - the registration refuses to run before the ledger, and does not
#              depend on any earlier registration (it registers its two rows
#              alone);
#   exact    - after every registration the registered rows equal the worker's
#              code registry (PROFILE_CAPTURE_CONTRACTS, read through tsx) field
#              by field, plus the superseded mexc_futures @1 row, and the two
#              bots rows are the code contracts: name,
#              profileCaptureContractSha256, timeframes {7,30}, metrics
#              {pnl,roi};
#   ledger   - start accepts each bots source at 7 and 30 with its code hash,
#              refuses 90 (the exchange's "90" figure is cumulative, #972), a
#              drifted hash, and one source's contract on the other source;
#   refusal  - a replay, an earlier registration on one of the two sources,
#              an adapter mismatch and a missing source each refuse the whole
#              migration, and neither row lands.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
STEP2A=20261116205144_trader_stats_score_input_evidence_pointer.sql
LEDGER=20261116215328_profile_acquisition_evidence_ledger.sql
REGISTER_FIRST=20261117015119_register_profile_capture_contracts.sql
REGISTER_BLOFIN_SPOT=20261120235710_register_blofin_spot_profile_capture_contract.sql
REGISTER_BTCC_OKX=20261128180606_register_btcc_okx_profile_capture_contracts.sql
REGISTER_MEXC=20261201102006_register_mexc_profile_capture_contract.sql
REGISTER_MEXC_V2=20261204140109_register_mexc_profile_capture_contract_v2.sql
REGISTER_MEXC_V3=20261204194819_register_mexc_profile_capture_contract_v3.sql
REGISTER_GATE=20261204200352_register_gate_futures_profile_capture_contract.sql
REGISTER_BITGET_CFD=20261121000026_register_bitget_cfd_profile_capture_contract.sql
REGISTER=20261204201842_register_bitget_bots_profile_capture_contracts.sql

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

TMP_ROOT="$(mktemp -d /tmp/register-bitget-cfd-profile-capture-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((55000 + ($$ % 3000)))}"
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

# Every fixture statement and migration runs as the NOSUPERUSER postgres role.
psql_in() {
  local database="$1"
  shift
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres \
    -d "$database" "$@"
}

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

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U supabase_admin --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_admin <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE CREATEDB NOBYPASSRLS;
CREATE ROLE anon NOLOGIN NOSUPERUSER;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
CREATE ROLE service_role NOLOGIN NOSUPERUSER;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER DATABASE postgres OWNER TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL
if [[ "$(psql_in postgres -tA -c "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Fixture: the relations the pointer and ledger migrations read. Every source
# either registration names, plus the two sources that deliberately have no
# contract.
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
  product_type text NOT NULL DEFAULT 'futures'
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
  roi numeric,
  pnl numeric,
  win_rate numeric,
  mdd numeric,
  sharpe numeric,
  copier_count integer,
  total_positions integer,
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

INSERT INTO arena.sources (id, slug, adapter_slug, status) VALUES
  (1, 'binance_futures', 'binance', 'active'),
  (2, 'binance_spot', 'binance', 'active'),
  (3, 'bybit_copytrade', 'bybit_copytrade', 'active'),
  (4, 'blofin_futures', 'blofin', 'active'),
  (5, 'toobit_futures', 'toobit', 'active'),
  (6, 'blofin_spot', 'blofin', 'active'),
  (7, 'bitget_spot', 'bitget', 'active'),
  (8, 'bitget_cfd', 'bitget', 'active'),
  (9, 'btcc_futures', 'btcc', 'active'),
  (10, 'okx_futures', 'okx', 'active'),
  (12, 'mexc_futures', 'mexc', 'active'),
  (13, 'gate_futures', 'gate', 'active'),
  (40, 'bitget_bots_futures', 'bitget_bots', 'active'),
  (41, 'bitget_bots_spot', 'bitget_bots', 'active'),
  (42, 'gtrade', 'gtrade', 'active'),
  (43, 'bitget_futures', 'bitget', 'active'),
  (44, 'xt_futures', 'xt', 'active'),
  (45, 'phemex_futures', 'phemex', 'active');
INSERT INTO arena.sources (id, slug, adapter_slug, status, product_type) VALUES
  (11, 'okx_spot', 'okx', 'active', 'spot');
INSERT INTO arena.traders (id, source_id, exchange_trader_id)
SELECT id * 100, id, 'trader-' || id FROM arena.sources;
SQL

psql_in postgres -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'bitget_bots profile capture contract registration requires 20261116215328' \
  "\\i $MIGRATIONS/$REGISTER"
psql_in postgres -f "$MIGRATIONS/$LEDGER"
if [[ "$(registered_count postgres)" != 0 ]]; then
  echo 'the ledger must start with an empty registry' >&2
  exit 1
fi

# Snapshot the pre-registration state for the order and refusal cases.
psql_in template1 -c 'CREATE DATABASE pre_registration TEMPLATE postgres'
clone() {
  psql_in template1 -c "CREATE DATABASE $1 TEMPLATE pre_registration"
}

# order: the bitget_bots registration stands alone.
clone alone
psql_in alone -f "$MIGRATIONS/$REGISTER"
if [[ "$(psql_in alone -tA -c "
  SELECT string_agg(source.slug, ',' ORDER BY source.slug)
  FROM arena.profile_capture_contracts AS contract
  JOIN arena.sources AS source ON source.id = contract.source_id")" != 'bitget_bots_futures,bitget_bots_spot' ]]; then
  echo 'the registration alone must register exactly the two bots sources' >&2
  exit 1
fi

psql_in postgres -f "$MIGRATIONS/$REGISTER_FIRST"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BITGET_CFD"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BTCC_OKX"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC_V2"
psql_in postgres -f "$MIGRATIONS/$REGISTER_MEXC_V3"
psql_in postgres -f "$MIGRATIONS/$REGISTER_GATE"
# gtrade @1 by 20261204215228 (proved in
# register-gtrade-profile-capture-contract.pg17.sh): the code registry holds
# it, so the exact comparison below needs its row.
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

# ---------------------------------------------------------------------------
# exact: the registered rows are the code registry, field by field.
# ---------------------------------------------------------------------------
psql_in postgres -f "$MIGRATIONS/$REGISTER"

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
CFD_JSON="$(node -e '
const rows = JSON.parse(process.argv[1]).filter((item) => item.source_slug.startsWith("bitget_bots_"))
if (rows.length !== 2) throw new Error("the code registry must hold the two bitget_bots contracts")
process.stdout.write(JSON.stringify(Object.fromEntries(rows.map((row) => [row.source_slug, row]))))
' "$REGISTRY_JSON")"

psql_in postgres -v registry="$REGISTRY_JSON" -v cfd="$CFD_JSON" <<'SQL'
CREATE TEMPORARY TABLE code_registry AS
SELECT
  item->>'source_slug' AS source_slug,
  item->>'capture_contract' AS capture_contract,
  item->>'contract_sha256' AS contract_sha256,
  ARRAY(SELECT value::smallint FROM jsonb_array_elements_text(item->'timeframes') WITH ORDINALITY AS t(value, ord) ORDER BY ord) AS timeframes,
  ARRAY(SELECT value FROM jsonb_array_elements_text(item->'attestable_metrics') WITH ORDINALITY AS m(value, ord) ORDER BY ord) AS attestable_metrics
FROM jsonb_array_elements(:'registry'::jsonb) AS item;

CREATE TEMPORARY TABLE registered AS
SELECT source.slug AS source_slug, contract.capture_contract, contract.contract_sha256,
       contract.timeframes, contract.attestable_metrics
FROM arena.profile_capture_contracts AS contract
JOIN arena.sources AS source ON source.id = contract.source_id;

SELECT set_config('proof.cfd', :'cfd', false) \gset
DO $exact$
DECLARE
  v_missing text;
  v_extra text;
  v_cfd jsonb := current_setting('proof.cfd')::jsonb;
  v_slug text;
BEGIN
  SELECT string_agg(format('%s', c), '; ') INTO v_missing
  FROM (SELECT * FROM code_registry EXCEPT SELECT * FROM registered) AS c;
  -- The registered rows the code registry no longer holds: the superseded
  -- mexc_futures @1 (20261201102006) and @2 (20261204140109), which stay
  -- registered next to @3 (20261204194819).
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
  -- The two reviewed bots rows, spelled out: 7D and 30D only, roi and pnl.
  FOREACH v_slug IN ARRAY ARRAY['bitget_bots_futures', 'bitget_bots_spot'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM registered
      WHERE source_slug = v_slug
        AND capture_contract = v_slug || '-profile-capture@1'
        AND contract_sha256 = v_cfd->v_slug->>'contract_sha256'
        AND timeframes = '{7,30}'::smallint[]
        AND attestable_metrics = '{pnl,roi}'::text[]
    ) THEN
      RAISE EXCEPTION 'the % row is not the reviewed contract', v_slug;
    END IF;
  END LOOP;
END
$exact$;
SQL

# ---------------------------------------------------------------------------
# ledger: start accepts each bots source at 7 and 30 with its code hash.
# ---------------------------------------------------------------------------
psql_in postgres -v cfd="$CFD_JSON" <<'SQL'
SELECT set_config('proof.cfd', :'cfd', false) \gset
DO $start$
DECLARE
  v_rows jsonb := current_setting('proof.cfd')::jsonb;
  v_source record;
  v_timeframe integer;
BEGIN
  FOR v_source IN SELECT * FROM (VALUES (40, 'bitget_bots_futures'), (41, 'bitget_bots_spot')) AS s(id, slug) LOOP
    FOREACH v_timeframe IN ARRAY ARRAY[7, 30] LOOP
      PERFORM arena.start_profile_acquisition_attempt(
        gen_random_uuid(), v_source.id::smallint, v_source.id * 100, v_timeframe,
        v_rows->v_source.slug->>'capture_contract', v_rows->v_source.slug->>'contract_sha256', NULL
      );
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM arena.profile_acquisition_attempts WHERE source_id IN (40, 41)) <> 4 THEN
    RAISE EXCEPTION 'expected four bitget_bots attempts';
  END IF;
END
$start$;
SQL

FUTURES_SHA="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).bitget_bots_futures.contract_sha256)' "$CFD_JSON")"
expect_failure_in postgres 'the cumulative "90" window cannot start an attempt' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 40::smallint, 4000, 90,
     'bitget_bots_futures-profile-capture@1', '$FUTURES_SHA', NULL)"
expect_failure_in postgres 'a drifted contract hash cannot start an attempt' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 40::smallint, 4000, 30,
     'bitget_bots_futures-profile-capture@1', repeat('0', 64), NULL)"
expect_failure_in postgres 'the futures contract cannot start an attempt on the spot source' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 41::smallint, 4100, 30,
     'bitget_bots_futures-profile-capture@1', '$FUTURES_SHA', NULL)"

# ---------------------------------------------------------------------------
# refusal: replay, an earlier registration on one source, adapter mismatch,
# missing source. Each refuses the whole migration; neither row lands.
# ---------------------------------------------------------------------------
before="$(registered_count postgres)"
expect_failure_in postgres 'a replay is refused' \
  'source bitget_bots_futures already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count postgres)" != "$before" ]]; then
  echo 'a refused replay changed the registry' >&2
  exit 1
fi

# The spot source is registered second: an earlier row on it must also take
# the futures row back out.
clone drifted
psql_in drifted -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (41, 'bitget_bots_spot-profile-capture@1', repeat('b', 64), '{7,30}', '{roi}')"
expect_failure_in drifted 'an earlier registration on one source is refused' \
  'source bitget_bots_spot already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count drifted)" != 1 ]]; then
  echo 'a refused registration landed rows next to an earlier one' >&2
  exit 1
fi

clone wrong_adapter
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'bitget' WHERE slug = 'bitget_bots_spot'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source bitget_bots_spot uses adapter bitget, reviewed bitget_bots' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count wrong_adapter)" != 0 ]]; then
  echo 'a refused registration landed rows' >&2
  exit 1
fi

clone missing_source
psql_in missing_source -c "UPDATE arena.sources SET slug = 'bitget_bots_spot_retired' WHERE slug = 'bitget_bots_spot'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source bitget_bots_spot does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count missing_source)" != 0 ]]; then
  echo 'a refused registration landed rows' >&2
  exit 1
fi

echo 'bitget_bots profile capture contract registration PG17 proof passed'
