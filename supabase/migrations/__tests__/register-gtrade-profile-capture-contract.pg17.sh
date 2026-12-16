#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204215228_register_gtrade_profile_capture_contract.
# It owns an isolated cluster on a private socket and never connects to
# application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object and migration runs as a NOSUPERUSER postgres role.
#
# Chain applied on a minimal fixture of the relations it reads: the ledger
# (20261116205144, 20261116215328), every earlier registration, then
# 20261204215228.
#
# Proves:
#   order    - the registration refuses to run before the ledger, and does not
#              depend on any earlier registration (it registers its row alone);
#   exact    - after every registration the registered rows equal the worker's
#              code registry (PROFILE_CAPTURE_CONTRACTS, read through tsx) field
#              by field, plus the superseded mexc_futures @1 and @2 rows, and the
#              gtrade row is the code contract: name,
#              profileCaptureContractSha256, timeframes {7,30,90}, metrics
#              {roi};
#   ledger   - start accepts gtrade at 7, 30 and 90 with the code hash and
#              refuses a drifted hash and the contract on another source;
#   derived  - a complete capture built by the worker's own code from the
#              recorded gTrade bundle carries roi as a DERIVATION attestation
#              ({endpoint, derivation, value}, no field path); the ledger
#              accepts that manifest, the trader_stats trigger keeps {roi} for
#              a stored value equal to the recomputed one, refuses to attest a
#              different stored value, and strips the attestation when a later
#              write changes the ROI;
#   refusal  - a replay, an earlier registration on the source, an adapter
#              mismatch and a missing source each refuse the whole migration.

set -Eeuo pipefail

NAME=register-gtrade-profile-capture-contract.pg17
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
REGISTER_BITGET_CFD=20261121000026_register_bitget_cfd_profile_capture_contract.sql
REGISTER_MEXC_V3=20261204194819_register_mexc_profile_capture_contract_v3.sql
REGISTER_GATE=20261204200352_register_gate_futures_profile_capture_contract.sql
REGISTER_BOTS=20261204201842_register_bitget_bots_profile_capture_contracts.sql
REGISTER=20261204215228_register_gtrade_profile_capture_contract.sql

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

TMP_ROOT="$(mktemp -d /tmp/register-gtrade-profile-capture-pg17.XXXXXX)"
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
# a registration names, plus sources that deliberately have no contract.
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
  (34, 'gtrade', 'gtrade', 'active');
INSERT INTO arena.sources (id, slug, adapter_slug, status, product_type) VALUES
  (11, 'okx_spot', 'okx', 'active', 'spot');
INSERT INTO arena.traders (id, source_id, exchange_trader_id)
SELECT id * 100, id, 'trader-' || id FROM arena.sources;
SQL

psql_in postgres -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'gtrade profile capture contract registration requires 20261116215328' \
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

# order: the gtrade registration stands alone.
clone alone
psql_in alone -f "$MIGRATIONS/$REGISTER"
if [[ "$(psql_in alone -tA -c "
  SELECT string_agg(source.slug, ',' ORDER BY source.slug)
  FROM arena.profile_capture_contracts AS contract
  JOIN arena.sources AS source ON source.id = contract.source_id")" != 'gtrade' ]]; then
  echo 'the registration alone must register exactly gtrade' >&2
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
psql_in postgres -f "$MIGRATIONS/$REGISTER_BOTS"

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
GTRADE_SHA="$(node -e '
const rows = JSON.parse(process.argv[1]).filter((item) => item.source_slug === "gtrade")
if (rows.length !== 1) throw new Error("the code registry must hold the gtrade contract")
process.stdout.write(rows[0].contract_sha256)
' "$REGISTRY_JSON")"

psql_in postgres -v registry="$REGISTRY_JSON" -v sha="$GTRADE_SHA" <<'SQL'
CREATE TEMPORARY TABLE code_registry AS
SELECT
  item->>'source_slug' AS source_slug,
  item->>'capture_contract' AS capture_contract,
  item->>'contract_sha256' AS contract_sha256,
  ARRAY(SELECT value::smallint FROM jsonb_array_elements_text(item->'timeframes') WITH ORDINALITY AS t(value, ord) ORDER BY ord) AS timeframes,
  ARRAY(SELECT value FROM jsonb_array_elements_text(item->'attestable_metrics') WITH ORDINALITY AS m(value, ord) ORDER BY ord) AS attestable_metrics
FROM jsonb_array_elements(:'registry'::jsonb) AS item;
-- bitget_futures is registered later (20261216123944, proved in
-- register-bitget-futures-profile-capture-contract.pg17.sh).
DELETE FROM code_registry WHERE source_slug = 'bitget_futures';
-- xt_futures is registered later (20261216131438, proved in
-- register-xt-futures-profile-capture-contract.pg17.sh).
DELETE FROM code_registry WHERE source_slug = 'xt_futures';
-- phemex_futures is registered later (20261216145654, proved in
-- register-phemex-futures-profile-capture-contract.pg17.sh).
DELETE FROM code_registry WHERE source_slug = 'phemex_futures';

CREATE TEMPORARY TABLE registered AS
SELECT source.slug AS source_slug, contract.capture_contract, contract.contract_sha256,
       contract.timeframes, contract.attestable_metrics
FROM arena.profile_capture_contracts AS contract
JOIN arena.sources AS source ON source.id = contract.source_id;

SELECT set_config('proof.sha', :'sha', false) \gset
DO $exact$
DECLARE
  v_missing text;
  v_extra text;
BEGIN
  SELECT string_agg(format('%s', c), '; ') INTO v_missing
  FROM (SELECT * FROM code_registry EXCEPT SELECT * FROM registered) AS c;
  -- The registered rows the code registry no longer holds: the superseded
  -- mexc_futures @1 (20261201102006) and @2 (20261204140109), which stay
  -- registered next to @3.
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
  -- The reviewed gtrade row, spelled out: all three windows, roi only.
  IF NOT EXISTS (
    SELECT 1 FROM registered
    WHERE source_slug = 'gtrade'
      AND capture_contract = 'gtrade-profile-capture@1'
      AND contract_sha256 = current_setting('proof.sha')
      AND contract_sha256 = '4e3f0c3c5c5fc142ee923fc7ecbf3dcf04c204f5d9ba164fe9c477de3adfbe83'
      AND timeframes = '{7,30,90}'::smallint[]
      AND attestable_metrics = '{roi}'::text[]
  ) THEN
    RAISE EXCEPTION 'the gtrade row is not the reviewed contract';
  END IF;
END
$exact$;
SQL
echo "$NAME: order and exact registration ok"

# ---------------------------------------------------------------------------
# ledger: start accepts gtrade at 7, 30 and 90 with its code hash.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'a drifted contract hash cannot start an attempt' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 34::smallint, 3400, 30,
     'gtrade-profile-capture@1', repeat('0', 64), NULL)"
expect_failure_in postgres 'the gtrade contract cannot start an attempt on another source' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 9::smallint, 900, 30,
     'gtrade-profile-capture@1', '$GTRADE_SHA', NULL)"

# ---------------------------------------------------------------------------
# derived: the worker's own capture of the recorded bundle, through the
# ledger RPCs and the trader_stats trigger.
# ---------------------------------------------------------------------------
TRADER_EXT=0x3da3b64e63b57ed4926d4d9836cd08e0ffc830a0
psql_in postgres -c "UPDATE arena.traders SET exchange_trader_id = '$TRADER_EXT' WHERE id = 3400"

GEN="$TMP_ROOT/gen.ts"
cat >"$GEN" <<TS
import { readFileSync } from 'fs'
import { parseGtradeProfile } from '$ROOT_DIR/lib/ingest/adapters/gtrade/parsers'
import { buildProfileAcquisition, lastStatsBlock } from '$ROOT_DIR/lib/ingest/profile-capture/capture'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
} from '$ROOT_DIR/lib/ingest/profile-capture/contract'
import { validateStats } from '$ROOT_DIR/lib/ingest/staging/validate'
import { GTRADE_TRADES_HORIZON_DAYS } from '$ROOT_DIR/lib/ingest/adapters/gtrade/trades-fetch'

const [attemptId, trader, tfText] = process.argv.slice(2)
const timeframe = Number(tfText) as 7 | 30 | 90
const bundle = JSON.parse(readFileSync(
  '$ROOT_DIR/lib/ingest/adapters/gtrade/__tests__/fixtures/profile-bundle.json', 'utf8'))
const asOf = Date.parse('2026-06-12T00:00:00.000Z')
const start = asOf - GTRADE_TRADES_HORIZON_DAYS * 86_400_000
// One bundle page, shaped like gtradeAdapter.getProfile builds it.
const pages = [{
  pageIndex: 1,
  url: 'https://backend-global.gains.trade/api/personal-trading-history/' + trader + '/stats?chainId=42161',
  fetchedAt: '2026-06-12T00:00:00.000Z',
  payload: {
    stats: bundle.stats,
    timeframe,
    tradesFetchState: 'fetched',
    tradesFetchReason: 'exhausted',
    tradesSnapshot: {
      schemaVersion: 3,
      rawPages: [{
        pageIndex: 1, requestCursor: null, requestStartTimeMs: start, requestEndTimeMs: asOf,
        url: 'https://backend-global.gains.trade/api/personal-trading-history/' + trader,
        response: { data: bundle.trades.data,
          pagination: { hasMore: false, nextCursor: null, limit: 1000 } },
      }],
      meta: { asOfTimeMs: asOf, horizonStartTimeMs: start },
      trades: [],
    },
  },
}]
const contract = getProfileCaptureContract('gtrade')!
const ctx = { sourceSlug: 'gtrade', currency: 'USDC', tfLabelMap: {},
  scrapedAt: '2026-06-12T00:00:00.000Z', meta: {} }
const profiles = pages.map((page) => parseGtradeProfile(page.payload, ctx as never))
const parsed = lastStatsBlock(profiles, timeframe)?.block ?? null
const stored = parsed === null ? null : (validateStats([parsed], []).valid[0] ?? null)
const sha = profileCaptureContractSha256(contract)
const result = buildProfileAcquisition({ contract, contractSha256: sha, attemptId,
  exchangeTraderId: trader, timeframe, pages, parsed, stored })
process.stdout.write(JSON.stringify({
  sha, terminal: result.terminalState, reason: result.reasonCode ?? null,
  run: result.sourceRunId ?? null, manifest: result.manifest ?? null,
  roi: stored?.roi ?? null, asOf: stored?.asOf ?? null,
  metrics: '{' + (result.attestedMetrics ?? []).join(',') + '}',
}))
TS
gen() { (cd "$ROOT_DIR" && npx --no-install tsx "$GEN" "$@"); }
field() { node -e 'const v = JSON.parse(process.argv[1])[process.argv[2]]; process.stdout.write(v === null ? "" : typeof v === "string" ? v : JSON.stringify(v))' "$1" "$2"; }
expect_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$3', got '$2'" >&2
    exit 1
  fi
}
evidence() {
  psql_in postgres -At -c "SELECT coalesce(profile_evidence_attempt_seq::text, 'NULL') || ' ' ||
      coalesce(profile_evidence_metrics::text, 'NULL')
    FROM arena.trader_stats WHERE trader_id = 3400 AND timeframe = $1"
}

RAW_ID=9000
for tf in 7 30 90; do
  RAW_ID=$((RAW_ID + 1))
  attempt_id="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
  json="$(gen "$attempt_id" "$TRADER_EXT" "$tf")"
  expect_equal "gtrade ${tf}d capture terminal state" "$(field "$json" terminal)" complete
  expect_equal "gtrade ${tf}d attested metrics" "$(field "$json" metrics)" '{roi}'
  expect_equal "gtrade ${tf}d contract hash" "$(field "$json" sha)" "$GTRADE_SHA"
  # The attestation is a derivation: it names the function and has no path.
  shape="$(node -e '
const roi = JSON.parse(process.argv[1]).manifest.metrics.roi
process.stdout.write(Object.keys(roi).sort().join(",") + " " + roi.derivation)
' "$json")"
  expect_equal "gtrade ${tf}d roi attestation shape" "$shape" \
    'derivation,endpoint,value gtrade-peak-open-collateral-roi@1'

  seq="$(psql_in postgres -At -v sha="$GTRADE_SHA" -v id="$attempt_id" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 34::smallint, 3400, $tf, 'gtrade-profile-capture@1', :'sha', NULL);
SQL
)"
  psql_in postgres -v id="$attempt_id" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($RAW_ID, 34, 'tier_b', 3400, $tf, clock_timestamp(),
  'raw/$RAW_ID', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', 'gtrade-profile-capture@1')));
SQL
  psql_in postgres -v id="$attempt_id" -v run="$(field "$json" run)" \
    -v manifest="$(field "$json" manifest)" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, $RAW_ID,
  :'run', :'manifest'::jsonb);
SQL
  # The stored value is the recomputed one: the trigger keeps the attestation.
  psql_in postgres -v roi="$(field "$json" roi)" -v as_of="$(field "$json" asOf)" >/dev/null <<SQL
INSERT INTO arena.trader_stats
  (trader_id, timeframe, as_of, roi, profile_evidence_attempt_seq, profile_evidence_metrics)
VALUES (3400, $tf, :'as_of', :'roi'::numeric, $seq, '{roi}');
SQL
  expect_equal "gtrade ${tf}d: the trigger kept the derived ROI attestation" \
    "$(evidence "$tf")" "$seq {roi}"
  LAST_SEQ="$seq"
  LAST_ROI="$(field "$json" roi)"
done
expect_equal 'gtrade 7D stored ROI is the recorded bundle value' \
  "$(psql_in postgres -At -c "SELECT round(roi, 6) FROM arena.trader_stats WHERE trader_id = 3400 AND timeframe = 7")" \
  '14.619711'

# negative: a later write that changes the ROI loses the attestation.
psql_in postgres -c "UPDATE arena.trader_stats SET roi = roi + 1 WHERE trader_id = 3400 AND timeframe = 90" >/dev/null
expect_equal 'gtrade 90D after an unattested ROI change' "$(evidence 90)" 'NULL NULL'

# negative: a stored value that is not the recomputed one is never attested,
# even citing the complete capture.
psql_in postgres -c "DELETE FROM arena.trader_stats WHERE trader_id = 3400 AND timeframe = 90" >/dev/null
psql_in postgres -v roi="$LAST_ROI" >/dev/null <<SQL
INSERT INTO arena.trader_stats
  (trader_id, timeframe, as_of, roi, profile_evidence_attempt_seq, profile_evidence_metrics)
VALUES (3400, 90, now(), :'roi'::numeric * 2, $LAST_SEQ, '{roi}');
SQL
expect_equal 'gtrade 90D with a value the capture did not compute' "$(evidence 90)" 'NULL NULL'

# negative: the ledger refuses a manifest attesting a metric outside the
# contract (pnl is not registered for gtrade).
attempt_id="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
json="$(gen "$attempt_id" "$TRADER_EXT" 30)"
seq="$(psql_in postgres -At -v sha="$GTRADE_SHA" -v id="$attempt_id" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 34::smallint, 3400, 30, 'gtrade-profile-capture@1', :'sha', NULL);
SQL
)"
psql_in postgres -v id="$attempt_id" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES (9100, 34, 'tier_b', 3400, 30, clock_timestamp(),
  'raw/9100', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', 'gtrade-profile-capture@1')));
SQL
BAD_MANIFEST="$(node -e '
const manifest = JSON.parse(process.argv[1]).manifest
manifest.metrics.pnl = { endpoint: "profile_bundle", derivation: "x@1", value: 1 }
process.stdout.write(JSON.stringify(manifest))
' "$json")"
if output="$(psql_in postgres -v id="$attempt_id" -v manifest="$BAD_MANIFEST" 2>&1 <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, 9100,
  repeat('a', 64), :'manifest'::jsonb);
SQL
)"; then
  echo 'a manifest attesting an unregistered metric was accepted' >&2
  exit 1
fi
if ! grep -q 'attests metrics outside contract' <<<"$output"; then
  echo "unexpected refusal for an unregistered metric: $output" >&2
  exit 1
fi
echo "$NAME: derived ROI attestation through the ledger and the stats trigger ok"

# ---------------------------------------------------------------------------
# refusal: replay, an earlier registration, adapter mismatch, missing source.
# ---------------------------------------------------------------------------
before="$(registered_count postgres)"
expect_failure_in postgres 'a replay is refused' \
  'source gtrade already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count postgres)" != "$before" ]]; then
  echo 'a refused replay changed the registry' >&2
  exit 1
fi

clone drifted
psql_in drifted -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (34, 'gtrade-profile-capture@1', repeat('b', 64), '{7,30,90}', '{roi}')"
expect_failure_in drifted 'an earlier registration on the source is refused' \
  'source gtrade already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count drifted)" != 1 ]]; then
  echo 'a refused registration landed a row next to an earlier one' >&2
  exit 1
fi

clone wrong_adapter
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'gains' WHERE slug = 'gtrade'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source gtrade uses adapter gains, reviewed gtrade' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count wrong_adapter)" != 0 ]]; then
  echo 'a refused registration landed rows' >&2
  exit 1
fi

clone missing_source
psql_in missing_source -c "UPDATE arena.sources SET slug = 'gtrade_retired' WHERE slug = 'gtrade'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source gtrade does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
if [[ "$(registered_count missing_source)" != 0 ]]; then
  echo 'a refused registration landed rows' >&2
  exit 1
fi

echo "$NAME: gtrade profile capture contract registration PG17 proof passed"
