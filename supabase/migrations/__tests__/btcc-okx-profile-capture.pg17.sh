#!/usr/bin/env bash
# PostgreSQL 17 proof for 20261128180606_register_btcc_okx_profile_capture_contracts,
# its rollback, and the btcc_futures / okx_futures / okx_spot captures it
# registers. Owns an isolated cluster on a private socket; never connects to
# application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object, migration and the rollback run as a NOSUPERUSER postgres role (the
# table owner), so a statement only a superuser may run fails here exactly as
# it does in production.
#
# The capture is REAL: recorded public responses (btcc traderHomePage 7D,
# okx public-stats / public-pnl 30D) replayed through each adapter's own
# getProfile, parsed by its parser, judged by buildProfileAcquisition with the
# code contract hash, and written with the exact PROFILE_STATS_UPSERT_SQL.
# Windows without a recorded capture (btcc 30/90, okx 7/90) are served the
# same recorded envelopes: they prove request binding and the trigger, not the
# exchange's per-window values.
#
# Proves:
#   order    - the registration refuses to run before the ledger (215328);
#   exact    - after 015119, 235710, 000026, this migration, 20261201102006
#              (mexc_futures @1), 20261204140109 (mexc_futures @2),
#              20261204194819 (mexc_futures @3) and 20261204200352
#              (gate_futures) the registered rows are the
#              code registry field by field (name, sha256, timeframes, sorted
#              metric keys) plus the superseded mexc_futures @1 and @2 rows
#              (literal reviewed values; the code registry holds @3 since
#              #953); start accepts the three new contracts at
#              7/30/90 and refuses a drifted hash;
#   refusal  - a replay, an earlier registration with a drifted hash, an
#              adapter mismatch, a product-type mismatch and a missing source
#              each refuse the whole migration, and nothing lands;
#   positive - a complete capture of a derived window (btcc 7D/90D, okx 7D/30D)
#              and of the native window (btcc 30D, okx 90D) closes its attempt
#              and the writer's stamp survives the trigger for exactly
#              {pnl,roi}; a later write that changes the ROI keeps only pnl;
#   rollback - refused while an attempt cites a contract; on a registry
#              without attempts it removes exactly the three rows, leaves the
#              append-only trigger enabled (a DELETE is refused again), is a
#              no-op on a second run, and the migration applies again after it.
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
REGISTER=20261128180606_register_btcc_okx_profile_capture_contracts.sql
REGISTER_MEXC=20261201102006_register_mexc_profile_capture_contract.sql
REGISTER_MEXC_V2=20261204140109_register_mexc_profile_capture_contract_v2.sql
REGISTER_MEXC_V3=20261204194819_register_mexc_profile_capture_contract_v3.sql
REGISTER_GATE=20261204200352_register_gate_futures_profile_capture_contract.sql
ROLLBACK=20261128180606_register_btcc_okx_profile_capture_contracts.rollback.sql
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

TMP_ROOT="$(mktemp -d /tmp/btcc-okx-profile-capture-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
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
  "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres \
    -d "$database" "$@"
}
psql_db() { psql_in postgres "$@"; }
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

btcc_okx_count() {
  psql_in "$1" -tA -c "SELECT count(*) FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug IN ('btcc_futures', 'okx_futures', 'okx_spot')"
}

expect_count() {
  local label="$1" got="$2" want="$3"
  if [[ "$got" != "$want" ]]; then
    echo "$label: got $got, expected $want" >&2
    exit 1
  fi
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
if [[ "$(psql_db -Atc "SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user")" != "f" ]]; then
  echo "migrations must run as a non-superuser postgres role" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Fixture: the relations the pointer and ledger migrations and the writer
# read. Every source the three registrations name.
# ---------------------------------------------------------------------------
psql_db <<'SQL'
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

INSERT INTO arena.sources (id, slug, adapter_slug, status, product_type) VALUES
  (1, 'binance_futures', 'binance', 'active', 'futures'),
  (2, 'binance_spot', 'binance', 'active', 'spot'),
  (3, 'bybit_copytrade', 'bybit_copytrade', 'active', 'futures'),
  (4, 'blofin_futures', 'blofin', 'active', 'futures'),
  (5, 'toobit_futures', 'toobit', 'active', 'futures'),
  (6, 'blofin_spot', 'blofin', 'active', 'spot'),
  (8, 'bitget_cfd', 'bitget', 'active', 'futures'),
  (16, 'gate_futures', 'gate', 'active', 'futures'),
  (19, 'mexc_futures', 'mexc', 'active', 'futures'),
  (23, 'btcc_futures', 'btcc', 'active', 'futures'),
  (34, 'okx_futures', 'okx', 'active', 'futures'),
  (35, 'okx_spot', 'okx', 'active', 'spot'),
  (40, 'bitget_bots_futures', 'bitget_bots', 'active', 'futures'),
  (41, 'bitget_bots_spot', 'bitget_bots', 'active', 'spot'),
  (42, 'gtrade', 'gtrade', 'active', 'futures'),
  (43, 'bitget_futures', 'bitget', 'active', 'futures'),
  (44, 'xt_futures', 'xt', 'active', 'futures'),
  (45, 'phemex_futures', 'phemex', 'active', 'futures');
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES
  (2301, 23, '1941565'),
  (3401, 34, 'F503A5D5F1F6989F'),
  (3501, 35, 'F503A5D5F1F6989F');
CREATE SEQUENCE public.raw_ids START 9001;
SQL

psql_db -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'btcc/okx profile capture contract registration requires 20261116215328' \
  "\\i $MIGRATIONS/$REGISTER"
psql_db -f "$MIGRATIONS/$LEDGER"
psql_db -f "$MIGRATIONS/$REGISTER_FIRST"
psql_db -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT"
psql_db -f "$MIGRATIONS/$REGISTER_BITGET_CFD"
expect_count 'registry before this migration' "$(registered_count postgres)" 7
expect_failure_in postgres 'btcc_futures has no contract before its registration' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 23, 2301, 7,
     'btcc_futures-profile-capture@1', repeat('a', 64), NULL)"

# Snapshot the pre-registration state for the refusal cases.
psql_in template1 -c 'CREATE DATABASE pre_registration TEMPLATE postgres'

psql_db -f "$MIGRATIONS/$REGISTER"
expect_count 'registry after this migration' "$(registered_count postgres)" 10
# Snapshot: registered, no attempt yet (rollback case).
psql_in template1 -c 'CREATE DATABASE registered TEMPLATE postgres'
# The later registrations (20261201102006, mexc_futures @1, 20261204140109,
# mexc_futures @2, and 20261204194819, mexc_futures @3; their own proofs are
# register-mexc-profile-capture-contract.pg17.sh,
# register-mexc-profile-capture-contract-v2.pg17.sh and
# register-mexc-profile-capture-contract-v3.pg17.sh) and 20261204200352
# (gate_futures, proved in register-gate-futures-profile-capture-contract.pg17.sh),
# so the database holds the whole code registry for the exact check.
psql_db -f "$MIGRATIONS/$REGISTER_MEXC"
psql_db -f "$MIGRATIONS/$REGISTER_MEXC_V2"
psql_db -f "$MIGRATIONS/$REGISTER_MEXC_V3"
psql_db -f "$MIGRATIONS/$REGISTER_GATE"
expect_count 'registry with the later mexc_futures and gate_futures registrations' "$(registered_count postgres)" 14

# ---------------------------------------------------------------------------
# exact: the registered rows are the code registry, field by field.
# ---------------------------------------------------------------------------
# bitget_bots_futures / bitget_bots_spot @1 by 20261204201842 (proved in
# register-bitget-bots-profile-capture-contracts.pg17.sh): the code registry
# holds them, so the database holds the whole code registry only after it.
psql_db -f "$MIGRATIONS/20261204201842_register_bitget_bots_profile_capture_contracts.sql"
# gtrade @1 by 20261204215228 (proved in
# register-gtrade-profile-capture-contract.pg17.sh): the code registry holds
# it, so the database holds the whole code registry only after it.
psql_db -f "$MIGRATIONS/20261204215228_register_gtrade_profile_capture_contract.sql"
# bitget_futures @1 by 20261216123944 (proved in
# register-bitget-futures-profile-capture-contract.pg17.sh): the code
# registry holds it, so the database holds the whole code registry only
# after it.
psql_db -f "$MIGRATIONS/20261216123944_register_bitget_futures_profile_capture_contract.sql"
# xt_futures @1 by 20261216131438 (proved in
# register-xt-futures-profile-capture-contract.pg17.sh): the code registry
# holds it, so the database holds the whole code registry only after it.
psql_db -f "$MIGRATIONS/20261216131438_register_xt_futures_profile_capture_contract.sql"
# phemex_futures @1 by 20261216145654 (proved in
# register-phemex-futures-profile-capture-contract.pg17.sh): the code registry
# holds it, so the database holds the whole code registry only after it.
psql_db -f "$MIGRATIONS/20261216145654_register_phemex_profile_capture_contract.sql"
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

psql_db -v registry="$REGISTRY_JSON" <<'SQL'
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
  IF (SELECT count(*) FROM registered
      WHERE source_slug IN ('btcc_futures', 'okx_futures', 'okx_spot')
        AND timeframes = '{7,30,90}' AND attestable_metrics = '{pnl,roi}') <> 3 THEN
    RAISE EXCEPTION 'the three btcc/okx contracts are not registered for pnl, roi at 7/30/90';
  END IF;
END
$exact$;
SQL
expect_failure_in postgres 'a drifted contract hash cannot start an attempt' \
  'is not registered for source' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 34, 3401, 7,
     'okx_futures-profile-capture@1', repeat('0', 64), NULL)"
echo 'btcc-okx-profile-capture.pg17: order and exact registration ok'

# ---------------------------------------------------------------------------
# refusal: replay, drifted earlier registration, adapter / product mismatch,
# missing source. Each refuses the whole migration; nothing lands.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'a replay is refused' \
  'source btcc_futures already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused replay changed the registry' "$(registered_count postgres)" 20

clone() {
  psql_in template1 -c "CREATE DATABASE $1 TEMPLATE pre_registration"
}

clone drifted
psql_in drifted -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (35, 'okx_spot-profile-capture@1', repeat('b', 64), '{7,30,90}', '{roi}')"
expect_failure_in drifted 'an earlier registration with a drifted hash is refused' \
  'source okx_spot already has a registered profile capture contract' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows next to a drifted one' \
  "$(btcc_okx_count drifted)" 1

clone wrong_adapter
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'okx_web3' WHERE slug = 'okx_futures'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source okx_futures uses adapter okx_web3, reviewed okx' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(btcc_okx_count wrong_adapter)" 0

clone wrong_product
psql_in wrong_product -c "UPDATE arena.sources SET product_type = 'futures' WHERE slug = 'okx_spot'"
expect_failure_in wrong_product 'a product-type mismatch is refused' \
  'profile capture contract source okx_spot is product type futures, reviewed spot' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(btcc_okx_count wrong_product)" 0

clone missing_source
psql_in missing_source -c "UPDATE arena.sources SET slug = 'btcc_futures_retired' WHERE slug = 'btcc_futures'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source btcc_futures does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed rows' "$(btcc_okx_count missing_source)" 0
echo 'btcc-okx-profile-capture.pg17: refusals ok'

# ---------------------------------------------------------------------------
# TypeScript side: the production capture path over recorded responses.
#   gen.ts <source_slug> <attempt_id> <exchange_trader_id> <timeframe>
# prints the contract hash, the outcome, the manifest and the exact
# publishProfile parameters ($2..$20) of the stored block.
# ---------------------------------------------------------------------------
GEN="$TMP_ROOT/gen.ts"
cat >"$GEN" <<TS
import { readFileSync } from 'fs'
import { join } from 'path'
import { btccAdapter } from '$ROOT_DIR/lib/ingest/adapters/btcc/index'
import { parseBtccProfile } from '$ROOT_DIR/lib/ingest/adapters/btcc/parsers'
import { okxAdapter } from '$ROOT_DIR/lib/ingest/adapters/okx/index'
import { parseOkxProfile } from '$ROOT_DIR/lib/ingest/adapters/okx/parsers'
import { buildProfileAcquisition, lastStatsBlock } from '$ROOT_DIR/lib/ingest/profile-capture/capture'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
} from '$ROOT_DIR/lib/ingest/profile-capture/contract'
import { validateStats } from '$ROOT_DIR/lib/ingest/staging/validate'
import { PROFILE_PUBLICATION_EPOCH_KEY } from '$ROOT_DIR/lib/ingest/serving/profile-stats-sql'

const ADAPTERS = '$ROOT_DIR/lib/ingest/adapters'
const fixture = (adapter: string, name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(ADAPTERS, adapter, '__tests__', 'fixtures', name), 'utf8'))
const [slug, attemptId, trader, tfText] = process.argv.slice(2)
const timeframe = Number(tfText) as 7 | 30 | 90
const contract = getProfileCaptureContract(slug)
if (!contract) throw new Error(slug + ' has no registered profile capture contract')

async function pagesOf() {
  if (slug === 'btcc_futures') {
    const served: Record<string, unknown> = {
      info: fixture('btcc', 'info.json'),
      profitInfo: fixture('btcc', 'profit-info.json'),
      gain: fixture('btcc', 'gain-7.json'),
      profit: fixture('btcc', 'profit-7.json'),
      tradeAmount: fixture('btcc', 'trade-amount-7.json'),
      symbolRate: fixture('btcc', 'symbol-rate-7.json'),
    }
    const answer = (url: string) => ({
      status: () => 200,
      json: async () => served[new URL(url).pathname.split('/').pop() as string],
    })
    const api = { get: async (url: string) => answer(url), post: async (url: string) => answer(url) }
    const session = { api: async () => api, paced: (fn: () => unknown) => fn() }
    const src = { slug, meta: {}, currency: 'USDT' }
    return (await btccAdapter.getProfile!(session as never, src as never, trader, timeframe)).pages
  }
  const bundle = fixture('okx', 'profile-bundle.json') as Record<string, unknown>
  global.fetch = (async (input: string) => {
    const path = new URL(String(input)).pathname
    const body = path.endsWith('/public-stats') ? bundle.stats
      : path.endsWith('/public-pnl') ? bundle.pnl : bundle.preference
    return { ok: true, status: 200, json: async () => body }
  }) as never
  const spot = slug === 'okx_spot'
  const src = { slug, meta: { inst_type: spot ? 'SPOT' : 'SWAP' },
    product_type: spot ? 'spot' : 'futures', currency: 'USDT' }
  const session = { paced: (fn: () => unknown) => fn() }
  return (await okxAdapter.getProfile(session as never, src as never, trader, timeframe, null,
    { intent: 'scheduled_full' })).pages
}

async function main() {
  const pages = await pagesOf()
  const parse = slug === 'btcc_futures' ? parseBtccProfile : parseOkxProfile
  const ctx = { sourceSlug: slug, currency: 'USDT', tfLabelMap: {},
    scrapedAt: new Date(Date.now() - 60_000).toISOString(), meta: {} }
  const profiles = pages.map((p) => parse(p.payload, ctx as never))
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

# capture <source_id> <slug> <trader_id> <exchange_trader_id> <timeframe>
# Runs one worker attempt through the RPCs and the writer; prints the
# generator JSON and leaves the attempt seq in $LAST_SEQ.
capture_and_publish() {
  local source_id="$1" slug="$2" trader="$3" ext="$4" tf="$5"
  local attempt_id json seq raw_id contract
  attempt_id="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
  json="$(gen "$slug" "$attempt_id" "$ext" "$tf")"
  contract="$(field "$json" contract)"
  if [[ "$(field "$json" terminal)" != complete ]]; then
    echo "$slug ${tf}d: capture ended $(field "$json" terminal)/$(field "$json" reason)" >&2
    exit 1
  fi
  raw_id="$(psql_db -At -c "SELECT nextval('public.raw_ids')")"
  seq="$(psql_db -At -v sha="$(field "$json" sha)" -v id="$attempt_id" -v contract="$contract" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', $source_id, $trader, $tf, :'contract', :'sha', NULL);
SQL
)"
  psql_db -v id="$attempt_id" -v contract="$contract" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($raw_id, $source_id, 'tier_b', $trader, $tf, clock_timestamp(),
  'raw/$raw_id', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', :'contract')));
SQL
  psql_db -v id="$attempt_id" -v run="$(field "$json" run)" -v manifest="$(field "$json" manifest)" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, $raw_id,
  :'run', :'manifest'::jsonb);
SQL
  psql_db -c "$PREPARE" \
    -c "EXECUTE profile_upsert($trader, $(field "$json" params), $seq, '$(field "$json" metrics)')" \
    >/dev/null
  LAST_JSON="$json"
}

evidence() {
  psql_db -At -c "SELECT coalesce(profile_evidence_metrics::text, 'NULL')
    FROM arena.trader_stats WHERE trader_id = $1 AND timeframe = $2"
}

# ---------------------------------------------------------------------------
# positive: derived and native windows of every source attest {pnl,roi}.
# ---------------------------------------------------------------------------
for case in '23:btcc_futures:2301:1941565:7' '23:btcc_futures:2301:1941565:90' \
  '23:btcc_futures:2301:1941565:30' \
  '34:okx_futures:3401:F503A5D5F1F6989F:7' '34:okx_futures:3401:F503A5D5F1F6989F:30' \
  '34:okx_futures:3401:F503A5D5F1F6989F:90' \
  '35:okx_spot:3501:F503A5D5F1F6989F:7' '35:okx_spot:3501:F503A5D5F1F6989F:30'; do
  IFS=: read -r source_id slug trader ext tf <<<"$case"
  capture_and_publish "$source_id" "$slug" "$trader" "$ext" "$tf"
  if [[ "$(field "$LAST_JSON" metrics)" != '{pnl,roi}' ]]; then
    echo "$slug ${tf}d: capture attested $(field "$LAST_JSON" metrics)" >&2
    exit 1
  fi
  expect_count "$slug ${tf}d: the trigger kept" "$(evidence "$trader" "$tf")" '{pnl,roi}'
done
# The recorded values landed (btcc 7D last daily point; okx newest pnl point).
expect_count 'btcc 7D stored roi/pnl' \
  "$(psql_db -At -c "SELECT roi || '/' || pnl FROM arena.trader_stats WHERE trader_id = 2301 AND timeframe = 7")" \
  '235.01/27321.05'
expect_count 'okx 30D stored pnl' \
  "$(psql_db -At -c "SELECT pnl FROM arena.trader_stats WHERE trader_id = 3401 AND timeframe = 30")" \
  '94276.30376251125'

# A later write that changes the ROI (no new attestation) keeps only pnl.
psql_db >/dev/null <<'SQL'
UPDATE arena.trader_stats SET roi = roi + 1 WHERE trader_id = 2301 AND timeframe = 7;
SQL
expect_count 'btcc 7D after an unattested ROI change' "$(evidence 2301 7)" '{pnl}'
echo 'btcc-okx-profile-capture.pg17: complete captures attest pnl, roi for derived and native windows'

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while attempts cite the contracts' \
  'profile attempts cite btcc_futures-profile-capture@1' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' "$(registered_count postgres)" 20

psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'rollback leaves the other contracts' "$(registered_count registered)" 7
expect_count 'rollback removes the three contracts' "$(btcc_okx_count registered)" 0
expect_failure_in registered 'the registry is append-only again after the rollback' \
  'profile capture contracts are append-only' \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 1"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'a second rollback is a no-op' "$(registered_count registered)" 7
psql_in registered -f "$MIGRATIONS/$REGISTER"
expect_count 'the migration applies again after the rollback' "$(btcc_okx_count registered)" 3

psql_in template1 -c 'CREATE DATABASE drifted_rollback TEMPLATE pre_registration'
psql_in drifted_rollback -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (23, 'btcc_futures-profile-capture@1', repeat('c', 64), '{7,30,90}', '{pnl,roi}')"
expect_failure_in drifted_rollback 'the rollback refuses a row it did not register' \
  'source btcc_futures does not hold exactly the 20261128180606 registration' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' "$(btcc_okx_count drifted_rollback)" 1
echo 'btcc-okx-profile-capture.pg17: rollback ok'

echo 'btcc/okx profile capture PG17 proof passed'
