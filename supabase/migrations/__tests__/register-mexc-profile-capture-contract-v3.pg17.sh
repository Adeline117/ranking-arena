#!/usr/bin/env bash
# PostgreSQL 17 proof for
# 20261204194819_register_mexc_profile_capture_contract_v3, its rollback, and
# the mexc_futures 30D / 90D capture it registers (#953). Owns an isolated
# cluster on a private socket; never connects to application data.
#
# Like Supabase, the cluster superuser is supabase_admin and every fixture
# object, migration and the rollback run as a NOSUPERUSER postgres role (the
# table owner), so a statement only a superuser may run fails here exactly as
# it does in production.
#
# The captures are REAL: the worker's own production captures of one trader
# (uid 98113466), recorded verbatim as RawPage[] from arena.raw_objects
# (lib/ingest/adapters/mexc/__tests__/fixtures/recorded-98113466-30d.json and
# recorded-98113466-90d.json), parsed by the adapter's parser, judged by
# buildProfileAcquisition with the contract hash, and written with the exact
# PROFILE_STATS_UPSERT_SQL. No request is made.
#
# Three contract versions are exercised:
#   @3  the live code contract (MEXC_FUTURES_PROFILE_CAPTURE, {30,90},
#       mdd, pnl, roi, sharpe, total_positions, win_rate);
#   @2  a frozen copy of the document 20261204140109 registered ({30,90},
#       pnl, roi);
#   @1  a frozen copy of the document 20261201102006 registered ({30}, pnl,
#       roi).
#   The driver asserts the frozen copies hash to the reviewed 527b9327... and
#   e4fe57da... values, so they are those documents and not approximations.
#
# Registration state before this migration (every earlier registration is
# applied, so the code registry can be compared with the database):
#   20261117015119 register_profile_capture_contracts
#   20261120235710 register_blofin_spot_profile_capture_contract
#   20261121000026 register_bitget_cfd_profile_capture_contract
#   20261128180606 register_btcc_okx_profile_capture_contracts
#   20261201102006 register_mexc_profile_capture_contract (@1)
#   20261204140109 register_mexc_profile_capture_contract_v2 (@2)
#
# Proves:
#   order    - the registration refuses to run before the ledger (215328),
#              before @1 is registered (20261201102006) and before @2 is
#              registered (20261204140109); nothing lands;
#   serving  - the expected set and the public serving read side are the real
#              readers (lib/serving-read-side.sh); with mexc_futures active,
#              serving, leaderboard-capture registered, 7D native and 30D/90D
#              derived, every season is sealed and serving. Applying this
#              migration leaves the expected set and every season's public row
#              count byte-identical; a new seal after it serves the same (no
#              #508-style emptying). Control: a LEADERBOARD capture
#              registration of another source on the same state does change
#              the expected set and empties every season, so the comparison
#              detects the #508 failure mode;
#   exact    - every code registry row is registered field by field (name,
#              sha256, timeframes, sorted metric keys), and the only database
#              rows the code registry does not hold are the reviewed @1 and @2
#              rows, unchanged; start accepts @3 at 30D and 90D, refuses it at
#              7D and with a drifted hash; start STILL accepts @2 at 30D and
#              90D and @1 at 30D; the versions' hashes are not interchangeable;
#   refusal  - a replay, a drifted @1 row, a drifted @2 row (hash, timeframes,
#              metrics), an extra row for the source, an adapter mismatch, a
#              product-type mismatch and a missing source each refuse the whole
#              migration; nothing lands;
#   @2 open  - an attempt opened under @2 before the migration is completed
#              after it, and its stamp survives for exactly {pnl,roi}: a @2
#              attempt never attests the Sharpe ratio, drawdown, win rate or
#              trade count, even when the writer asks for them;
#   positive - the recorded 30D capture under @3 and the recorded 90D capture
#              under @3 each close their attempt, and the writer's stamp
#              survives the trigger for exactly
#              {mdd,pnl,roi,sharpe,total_positions,win_rate} with the recorded
#              values; the 30D and 90D values of all six differ;
#   negative - a 7D profile write carries no attested metric and cannot be
#              stamped with a 30D attempt; the recorded 30D capture offered
#              for a 90D attempt does not complete, attests nothing, and its
#              attempt cannot be stamped on the 90D row; a later write that
#              changes one attested value drops exactly that metric;
#   rollback - refused while an attempt cites @3 (attempts citing @2 do not
#              block it); otherwise it removes exactly the @3 row, leaves @1,
#              @2 and the append-only trigger intact, is a no-op on a second
#              run, and the migration applies again after it; a drifted @3 row
#              is refused.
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
REGISTER_V1=20261201102006_register_mexc_profile_capture_contract.sql
REGISTER_V2=20261204140109_register_mexc_profile_capture_contract_v2.sql
REGISTER=20261204194819_register_mexc_profile_capture_contract_v3.sql
ROLLBACK=20261204194819_register_mexc_profile_capture_contract_v3.rollback.sql
NAME=register-mexc-profile-capture-contract-v3.pg17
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

TMP_ROOT="$(mktemp -d /tmp/mexc-profile-capture-v3-pg17.XXXXXX)"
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

mexc_count() {
  psql_in "$1" -tA -c "SELECT count(*) FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'mexc_futures'"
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
# {30,90}, public alias mexc, leaderboard capture registered), and the trader
# of the recorded captures (exchange uid 98113466).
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
  (35, 'okx_spot', 'okx', 'active', 'spot', '{90}', '{7,30}', '{}');
INSERT INTO arena.leaderboard_capture_contracts
SELECT id, adapter_slug, 'arena.ingest.leaderboard-acquisition-manifest@3',
       'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
FROM arena.sources WHERE slug IN ('binance_futures', 'bybit_copytrade', 'btcc_futures', 'mexc_futures');
INSERT INTO arena.traders (id, source_id, exchange_trader_id) VALUES
  (1902, 19, '98113466');
CREATE SEQUENCE public.raw_ids START 9001;
SQL

V1_NAME='mexc_futures-profile-capture@1'
V1_SHA='e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7'
V2_NAME='mexc_futures-profile-capture@2'
V2_SHA='527b93274cc62f5e3cb547c81456bbdd9111ddd86cfe534d0b5d272584825c64'
V3_NAME='mexc_futures-profile-capture@3'
V3_SHA='95abd83e4da1a825493ce9f8e9dcbe636ffc3bb1c58689134f20627239706688'
FULL='{mdd,pnl,roi,sharpe,total_positions,win_rate}'
REFUSED='does not hold exactly the reviewed mexc_futures-profile-capture@1 and mexc_futures-profile-capture@2 registrations of 20261201102006 and 20261204140109'

# The source's registry rows, one line.
mexc_rows() {
  psql_in "$1" -Atc "SELECT coalesce(string_agg(contract.capture_contract || ' ' ||
      contract.contract_sha256 || ' ' || contract.timeframes::text || ' ' ||
      contract.attestable_metrics::text, ' | ' ORDER BY contract.capture_contract), 'none')
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug = 'mexc_futures'"
}
V1_ROW="$V1_NAME $V1_SHA {30} {pnl,roi}"
V2_ROW="$V2_NAME $V2_SHA {30,90} {pnl,roi}"
V3_ROW="$V3_NAME $V3_SHA {30,90} $FULL"

# ---------------------------------------------------------------------------
# TypeScript side: the production capture path over the recorded pages.
#   gen.ts <attempt_id> <timeframe> <contract version 1|2|3> <recorded window 30d|90d>
# prints the contract name and hash, the outcome, the manifest and the exact
# publishProfile parameters ($2..$20) of the stored block.
# ---------------------------------------------------------------------------
GEN="$TMP_ROOT/gen.ts"
cat >"$GEN" <<TS
import { readFileSync } from 'fs'
import { join } from 'path'
import type { RawPage } from '$ROOT_DIR/lib/ingest/core/types'
import { parseMexcProfile } from '$ROOT_DIR/lib/ingest/adapters/mexc/parsers'
import { MEXC_FUTURES_PROFILE_CAPTURE } from '$ROOT_DIR/lib/ingest/adapters/mexc/profile-capture-contract'
import { buildProfileAcquisition, lastStatsBlock } from '$ROOT_DIR/lib/ingest/profile-capture/capture'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
  type ProfileCaptureContract,
} from '$ROOT_DIR/lib/ingest/profile-capture/contract'
import { validateStats } from '$ROOT_DIR/lib/ingest/staging/validate'
import { PROFILE_PUBLICATION_EPOCH_KEY } from '$ROOT_DIR/lib/ingest/serving/profile-stats-sql'

const FIXTURES = '$ROOT_DIR/lib/ingest/adapters/mexc/__tests__/fixtures'
const TRADER = '98113466'
const [attemptId, tfText, version, recorded] = process.argv.slice(2)
const timeframe = Number(tfText) as 7 | 30 | 90
const slug = 'mexc_futures'

// @3 is whatever the worker's registry resolves for the source.
const live = getProfileCaptureContract(slug)
if (!live) throw new Error(slug + ' has no profile capture contract in the code registry')
if (live !== MEXC_FUTURES_PROFILE_CAPTURE) throw new Error('the registry does not resolve the mexc contract')
if (live.captureContract !== '$V3_NAME') throw new Error('the code contract is not @3')
// @2 as 20261204140109 registered it: the same document with the @2 name and
// the roi / pnl metric declarations only. Its hash must be the reviewed one.
const frozenV2: ProfileCaptureContract = {
  ...live,
  captureContract: '$V2_NAME',
  metrics: { roi: live.metrics.roi, pnl: live.metrics.pnl },
}
if (profileCaptureContractSha256(frozenV2) !== '$V2_SHA') {
  throw new Error('the frozen @2 contract is not the document 20261204140109 registered')
}
// @1 as 20261201102006 registered it: @2 with the @1 name and the 30D-only
// window list.
const frozenV1: ProfileCaptureContract = {
  ...frozenV2,
  captureContract: '$V1_NAME',
  timeframes: [30],
}
if (profileCaptureContractSha256(frozenV1) !== '$V1_SHA') {
  throw new Error('the frozen @1 contract is not the document 20261201102006 registered')
}
const contract = version === '1' ? frozenV1 : version === '2' ? frozenV2 : live

function main() {
  const pages = JSON.parse(
    readFileSync(join(FIXTURES, 'recorded-' + TRADER + '-' + recorded + '.json'), 'utf8')
  ) as RawPage[]
  const ctx = { sourceSlug: slug, currency: 'USDT', tfLabelMap: {},
    scrapedAt: new Date(Date.now() - 60_000).toISOString(), meta: {} }
  const profiles = pages.map((p) => parseMexcProfile(p.payload, ctx as never))
  const parsed = lastStatsBlock(profiles, timeframe)?.block ?? null
  const stored = parsed === null ? null : (validateStats([parsed], []).valid[0] ?? null)
  const sha = profileCaptureContractSha256(contract)
  const result = buildProfileAcquisition({ contract, contractSha256: sha, attemptId,
    exchangeTraderId: TRADER, timeframe, pages, parsed, stored })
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
    manifest: result.manifest ?? null, roi: s?.roi ?? null,
    metrics: '{' + (result.attestedMetrics ?? []).join(',') + '}', params,
  }))
}
main()
TS

gen() { (cd "$ROOT_DIR" && npx --no-install tsx "$GEN" "$@"); }
field() { node -e 'const v = JSON.parse(process.argv[1])[process.argv[2]]; process.stdout.write(v === null ? "" : typeof v === "string" ? v : JSON.stringify(v))' "$1" "$2"; }
new_uuid() { node -e 'process.stdout.write(require("crypto").randomUUID())'; }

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

# start_attempt <attempt_id> <timeframe> <name> <sha>  -> attempt_seq
start_attempt() {
  psql_in postgres -At -v id="$1" -v contract="$3" -v sha="$4" <<SQL
SELECT attempt_seq FROM arena.start_profile_acquisition_attempt(
  :'id', 19, 1902, $2, :'contract', :'sha', NULL);
SQL
}

# finish_and_publish <attempt_id> <attempt_seq> <timeframe> <generator json> [stamp]
# Closes the attempt as complete over a RAW row that cites it, then writes the
# stats block with the production upsert. The writer stamps the metrics the
# capture attested, or [stamp] when given (to show the trigger narrows a stamp
# wider than the attempt's outcome).
finish_and_publish() {
  local attempt_id="$1" seq="$2" tf="$3" json="$4"
  local raw_id contract want stamp
  contract="$(field "$json" contract)"
  if [[ "$contract" == "$V3_NAME" ]]; then want="$FULL"; else want='{pnl,roi}'; fi
  stamp="${5:-$(field "$json" metrics)}"
  expect_count "mexc_futures ${tf}d under $contract: capture outcome" \
    "$(field "$json" terminal)/$(field "$json" reason)" 'complete/'
  expect_count "mexc_futures ${tf}d under $contract: capture attested" \
    "$(field "$json" metrics)" "$want"
  raw_id="$(psql_in postgres -At -c "SELECT nextval('public.raw_ids')")"
  psql_in postgres -v id="$attempt_id" -v contract="$contract" >/dev/null <<SQL
INSERT INTO arena.raw_objects VALUES ($raw_id, 19, 'tier_b', 1902, $tf, clock_timestamp(),
  'raw/$raw_id', 1, repeat('e', 64), false, jsonb_build_object('profile_capture',
  jsonb_build_object('attempt_id', :'id', 'capture_contract', :'contract')));
SQL
  psql_in postgres -v id="$attempt_id" -v run="$(field "$json" run)" -v manifest="$(field "$json" manifest)" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($seq, :'id', 'complete', NULL, $raw_id,
  :'run', :'manifest'::jsonb);
SQL
  psql_in postgres -c "$PREPARE" \
    -c "EXECUTE profile_upsert(1902, $(field "$json" params), $seq, '$stamp')" \
    >/dev/null
}

# capture_and_publish <timeframe> <contract version> <recorded window>
capture_and_publish() {
  local tf="$1" version="$2" recorded="$3"
  local attempt_id json
  attempt_id="$(new_uuid)"
  json="$(gen "$attempt_id" "$tf" "$version" "$recorded")"
  LAST_SEQ="$(start_attempt "$attempt_id" "$tf" "$(field "$json" contract)" "$(field "$json" sha)")"
  finish_and_publish "$attempt_id" "$LAST_SEQ" "$tf" "$json"
}

evidence() {
  psql_in postgres -At -c "SELECT coalesce(profile_evidence_attempt_seq::text, 'NULL') || ' ' ||
      coalesce(profile_evidence_metrics::text, 'NULL')
    FROM arena.trader_stats WHERE trader_id = 1902 AND timeframe = $1"
}
stored_values() {
  psql_in postgres -At -c "SELECT roi || '/' || pnl || '/' || sharpe || '/' || mdd || '/' ||
      win_rate || '/' || total_positions FROM arena.trader_stats
    WHERE trader_id = 1902 AND timeframe = $1"
}
attempt_contract() {
  psql_in postgres -At -c "SELECT attempt.capture_contract || ' ' || attempt.timeframe || ' ' ||
      outcome.terminal_state || ' ' || outcome.attested_metrics::text
    FROM arena.profile_acquisition_attempts AS attempt
    JOIN arena.profile_acquisition_outcomes AS outcome USING (attempt_seq)
    WHERE attempt.attempt_seq = $1"
}

# ---------------------------------------------------------------------------
# order: the ledger first, then @1, then @2, then this migration.
# ---------------------------------------------------------------------------
psql_in postgres -f "$MIGRATIONS/$STEP2A"
expect_failure_in postgres 'the registration refuses to run before the ledger' \
  'mexc profile capture contract @3 registration requires 20261116215328' \
  "\\i $MIGRATIONS/$REGISTER"
psql_in postgres -f "$MIGRATIONS/$LEDGER"
psql_in postgres -f "$MIGRATIONS/$REGISTER_FIRST"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BLOFIN_SPOT"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BITGET_CFD"
psql_in postgres -f "$MIGRATIONS/$REGISTER_BTCC_OKX"
expect_count 'registry before the @1 registration' "$(registered_count postgres)" 10
expect_failure_in postgres 'the registration refuses to run before @1 is registered' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (no @1) landed rows' "$(mexc_rows postgres)" 'none'
# Snapshot: no mexc_futures contract at all (drifted @1 cases).
psql_in template1 -c 'CREATE DATABASE pre_v1 TEMPLATE postgres'

psql_in postgres -f "$MIGRATIONS/$REGISTER_V1"
expect_count 'registry before the @2 registration' "$(registered_count postgres)" 11
expect_failure_in postgres 'the registration refuses to run before @2 is registered' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (no @2) landed rows' "$(mexc_rows postgres)" "$V1_ROW"
# Snapshot: @1 only (drifted @2 cases).
psql_in template1 -c 'CREATE DATABASE pre_v2 TEMPLATE postgres'

psql_in postgres -f "$MIGRATIONS/$REGISTER_V2"
expect_count 'registry before this migration' "$(registered_count postgres)" 12
expect_count 'mexc_futures holds exactly @1 and @2 before this migration' \
  "$(mexc_rows postgres)" "$V1_ROW | $V2_ROW"
expect_failure_in postgres '@3 cannot start an attempt before its registration' \
  'is not registered for source 19 timeframe 90' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 90,
     '$V3_NAME', '$V3_SHA', NULL)"

# An attempt opened under @2 by the worker release that is running when the
# migration is applied. It is completed after the migration (see "@2 open").
OPEN_V2_ID="$(new_uuid)"
OPEN_V2_SEQ="$(start_attempt "$OPEN_V2_ID" 30 "$V2_NAME" "$V2_SHA")"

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
echo "$NAME: every season serves before ($SERVING_BEFORE)"

# Snapshot the pre-registration state (@1 and @2) for the refusal cases.
psql_in template1 -c 'CREATE DATABASE pre_registration TEMPLATE postgres'

psql_in postgres -f "$MIGRATIONS/$REGISTER"
expect_count 'registry after this migration' "$(registered_count postgres)" 13
expect_count 'mexc_futures holds exactly @1, @2 and @3 after this migration' \
  "$(mexc_rows postgres)" "$V1_ROW | $V2_ROW | $V3_ROW"
expect_count 'the expected set is unchanged by the registration' \
  "$(expected_set postgres)" "$EXPECTED_BEFORE"
expect_count 'every season serves the same public rows after the registration' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
expect_count 'the next publication serves the same public rows' \
  "$(serving_state postgres)" "$SERVING_BEFORE"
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
# Snapshot: registered, no attempt cites @3 yet (rollback case). It holds the
# open @2 attempt.
psql_in template1 -c 'CREATE DATABASE registered TEMPLATE postgres'

# ---------------------------------------------------------------------------
# exact: every code registry row is registered, field by field; the only
# database-only rows are the reviewed @1 and @2 rows.
# ---------------------------------------------------------------------------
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

psql_in postgres -v registry="$REGISTRY_JSON" -v v1_name="$V1_NAME" -v v1_sha="$V1_SHA" \
  -v v2_name="$V2_NAME" -v v2_sha="$V2_SHA" -v v3_name="$V3_NAME" -v v3_sha="$V3_SHA" <<'SQL'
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

-- bitget_bots_futures / bitget_bots_spot are registered later (20261204201842,
-- proved in register-bitget-bots-profile-capture-contracts.pg17.sh); this
-- database stops at the mexc_futures @3 registration.
DELETE FROM code_registry WHERE source_slug IN ('bitget_bots_futures', 'bitget_bots_spot');
-- gtrade is registered later too (20261204215228, proved in
-- register-gtrade-profile-capture-contract.pg17.sh).
DELETE FROM code_registry WHERE source_slug = 'gtrade';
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

CREATE TEMPORARY TABLE reviewed AS
SELECT :'v1_name'::text AS v1_name, :'v1_sha'::text AS v1_sha,
       :'v2_name'::text AS v2_name, :'v2_sha'::text AS v2_sha,
       :'v3_name'::text AS v3_name, :'v3_sha'::text AS v3_sha;

DO $exact$
DECLARE
  v_missing text;
  v_extra text;
  v_reviewed reviewed%ROWTYPE;
BEGIN
  SELECT * INTO STRICT v_reviewed FROM reviewed;
  SELECT string_agg(format('%s', c), '; ') INTO v_missing
  FROM (SELECT * FROM code_registry EXCEPT SELECT * FROM registered) AS c;
  -- The two superseded rows: registered, no longer in the code registry.
  SELECT string_agg(format('%s', r), '; ') INTO v_extra
  FROM (
    SELECT * FROM registered
    EXCEPT SELECT * FROM code_registry
    EXCEPT SELECT 'mexc_futures', v_reviewed.v1_name, v_reviewed.v1_sha,
                  '{30}'::smallint[], '{pnl,roi}'::text[]
    EXCEPT SELECT 'mexc_futures', v_reviewed.v2_name, v_reviewed.v2_sha,
                  '{30,90}'::smallint[], '{pnl,roi}'::text[]
  ) AS r;
  IF v_missing IS NOT NULL OR v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'registry drift: code-only [%], database-only [%]', v_missing, v_extra;
  END IF;
  IF (SELECT count(*) FROM registered) <> (SELECT count(*) FROM code_registry) + 2 THEN
    RAISE EXCEPTION 'registered row count is not the code registry plus the superseded @1 and @2 rows';
  END IF;
  IF (SELECT count(*) FROM code_registry
      WHERE source_slug = 'mexc_futures'
        AND capture_contract = v_reviewed.v3_name
        AND contract_sha256 = v_reviewed.v3_sha
        AND timeframes = '{30,90}'
        AND attestable_metrics = '{mdd,pnl,roi,sharpe,total_positions,win_rate}') <> 1 THEN
    RAISE EXCEPTION 'the code registry does not hold the reviewed mexc_futures @3 contract';
  END IF;
  IF (SELECT count(*) FROM registered
      WHERE source_slug = 'mexc_futures'
        AND capture_contract = v_reviewed.v1_name
        AND contract_sha256 = v_reviewed.v1_sha
        AND timeframes = '{30}' AND attestable_metrics = '{pnl,roi}') <> 1 THEN
    RAISE EXCEPTION 'the reviewed mexc_futures @1 row is not registered unchanged';
  END IF;
  IF (SELECT count(*) FROM registered
      WHERE source_slug = 'mexc_futures'
        AND capture_contract = v_reviewed.v2_name
        AND contract_sha256 = v_reviewed.v2_sha
        AND timeframes = '{30,90}' AND attestable_metrics = '{pnl,roi}') <> 1 THEN
    RAISE EXCEPTION 'the reviewed mexc_futures @2 row is not registered unchanged';
  END IF;
END
$exact$;
SQL
CHECKS=$((CHECKS + 1))

# start_probe <timeframe> <name> <sha>: start inside a transaction that is
# rolled back, so an accepted probe leaves no attempt behind.
start_probe() {
  psql_in postgres -At <<SQL
BEGIN;
SELECT 'accepted' FROM arena.start_profile_acquisition_attempt(
  gen_random_uuid(), 19, 1902, $1, '$2', '$3', NULL);
ROLLBACK;
SQL
}
for tf in 30 90; do
  expect_count "start accepts @3 at ${tf}d" "$(start_probe "$tf" "$V3_NAME" "$V3_SHA")" 'accepted'
done
expect_failure_in postgres 'start refuses @3 at 7d' \
  'is not registered for source 19 timeframe 7' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 7,
     '$V3_NAME', '$V3_SHA', NULL)"
for tf in 30 90; do
  expect_failure_in postgres "start refuses @3 with a drifted hash at ${tf}d" \
    "is not registered for source 19 timeframe $tf" \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, $tf,
       '$V3_NAME', repeat('0', 64), NULL)"
done
for tf in 30 90; do
  expect_count "start still accepts @2 at ${tf}d" "$(start_probe "$tf" "$V2_NAME" "$V2_SHA")" 'accepted'
done
expect_failure_in postgres 'start refuses @2 at 7d' \
  'is not registered for source 19 timeframe 7' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 7,
     '$V2_NAME', '$V2_SHA', NULL)"
expect_count 'start still accepts @1 at 30d' "$(start_probe 30 "$V1_NAME" "$V1_SHA")" 'accepted'
for tf in 7 90; do
  expect_failure_in postgres "start refuses @1 at ${tf}d" \
    "is not registered for source 19 timeframe $tf" \
    "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, $tf,
       '$V1_NAME', '$V1_SHA', NULL)"
done
# The versions are not interchangeable: a name with another version's hash.
expect_failure_in postgres 'start refuses the @2 name with the @3 hash' \
  'is not registered for source 19 timeframe 30' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 30,
     '$V2_NAME', '$V3_SHA', NULL)"
expect_failure_in postgres 'start refuses the @3 name with the @2 hash' \
  'is not registered for source 19 timeframe 30' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 30,
     '$V3_NAME', '$V2_SHA', NULL)"
expect_failure_in postgres 'start refuses the @3 name with the @1 hash' \
  'is not registered for source 19 timeframe 30' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 30,
     '$V3_NAME', '$V1_SHA', NULL)"
expect_count 'the probes left no attempt behind' \
  "$(psql_in postgres -Atc 'SELECT count(*) FROM arena.profile_acquisition_attempts')" 1
echo "$NAME: order and exact registration ok"

# ---------------------------------------------------------------------------
# refusal: replay, drifted @1 / @2, extra row, adapter / product mismatch, missing
# source. Each refuses the whole migration; nothing lands.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'a replay is refused' "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused replay changed the registry' "$(registered_count postgres)" 13
expect_count 'a refused replay changed the mexc_futures rows' \
  "$(mexc_rows postgres)" "$V1_ROW | $V2_ROW | $V3_ROW"

clone() {
  psql_in template1 -c "CREATE DATABASE $1 TEMPLATE $2"
}

# A drifted @1 row next to the reviewed @2 row.
clone drifted_v1 pre_v1
psql_in drifted_v1 -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, '$V1_NAME', repeat('b', 64), '{30}', '{pnl,roi}'),
         (19, '$V2_NAME', '$V2_SHA', '{30,90}', '{pnl,roi}')"
expect_failure_in drifted_v1 'a @1 row with a drifted hash is refused' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to a drifted @1 hash' \
  "$(mexc_count drifted_v1)" 2

# A drifted @2 row next to the reviewed @1 row: hash, timeframes, metrics.
clone drifted_hash pre_v2
psql_in drifted_hash -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, '$V2_NAME', repeat('b', 64), '{30,90}', '{pnl,roi}')"
expect_failure_in drifted_hash 'a @2 row with a drifted hash is refused' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to a drifted @2 hash' \
  "$(mexc_count drifted_hash)" 2

clone drifted_timeframes pre_v2
psql_in drifted_timeframes -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, '$V2_NAME', '$V2_SHA', '{30}', '{pnl,roi}')"
expect_failure_in drifted_timeframes 'a @2 row with drifted timeframes is refused' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to drifted @2 timeframes' \
  "$(mexc_count drifted_timeframes)" 2

clone drifted_metrics pre_v2
psql_in drifted_metrics -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, '$V2_NAME', '$V2_SHA', '{30,90}', '{pnl,roi,sharpe}')"
expect_failure_in drifted_metrics 'a @2 row with drifted metrics is refused' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to drifted @2 metrics' \
  "$(mexc_count drifted_metrics)" 2

clone extra_row pre_registration
psql_in extra_row -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, 'mexc_futures-profile-capture@4', repeat('d', 64), '{30}', '{pnl,roi}')"
expect_failure_in extra_row 'an unreviewed extra row next to @1 and @2 is refused' \
  "$REFUSED" "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration landed a row next to an extra one' \
  "$(mexc_count extra_row)" 3

clone wrong_adapter pre_registration
psql_in wrong_adapter -c "UPDATE arena.sources SET adapter_slug = 'mexc_v2' WHERE slug = 'mexc_futures'"
expect_failure_in wrong_adapter 'an adapter mismatch is refused' \
  'profile capture contract source mexc_futures uses adapter mexc_v2, reviewed mexc' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (adapter) landed rows' \
  "$(mexc_rows wrong_adapter)" "$V1_ROW | $V2_ROW"

clone wrong_product pre_registration
psql_in wrong_product -c "UPDATE arena.sources SET product_type = 'spot' WHERE slug = 'mexc_futures'"
expect_failure_in wrong_product 'a product-type mismatch is refused' \
  'profile capture contract source mexc_futures is product type spot, reviewed futures' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (product) landed rows' \
  "$(mexc_rows wrong_product)" "$V1_ROW | $V2_ROW"

clone missing_source pre_registration
psql_in missing_source -c "UPDATE arena.sources SET slug = 'mexc_futures_retired' WHERE slug = 'mexc_futures'"
expect_failure_in missing_source 'a missing source is refused' \
  'profile capture contract source mexc_futures does not exist' \
  "\\i $MIGRATIONS/$REGISTER"
expect_count 'a refused registration (missing source) landed rows' \
  "$(registered_count missing_source)" 12
echo "$NAME: refusals ok"

# ---------------------------------------------------------------------------
# @2 open: the attempt opened under @2 before the migration is completed after
# it. The completion RPC resolves the attempt's own contract (@2), not the
# newest row of the source. The @3 worker's parser stores the Sharpe ratio,
# drawdown, win rate and trade count too, but a @2 attempt attests roi and pnl
# only: a writer stamp that asks for all six is narrowed to {pnl,roi}.
# ---------------------------------------------------------------------------
OPEN_V2_JSON="$(gen "$OPEN_V2_ID" 30 2 30d)"
expect_count 'the frozen @2 contract hashes to the registered @2 row' \
  "$(field "$OPEN_V2_JSON" contract) $(field "$OPEN_V2_JSON" sha)" "$V2_NAME $V2_SHA"
FROZEN_V1_JSON="$(gen "$(new_uuid)" 30 1 30d)"
expect_count 'the frozen @1 contract hashes to the registered @1 row' \
  "$(field "$FROZEN_V1_JSON" contract) $(field "$FROZEN_V1_JSON" sha)" "$V1_NAME $V1_SHA"
finish_and_publish "$OPEN_V2_ID" "$OPEN_V2_SEQ" 30 "$OPEN_V2_JSON" "$FULL"
expect_count 'the @2 attempt opened before the migration completed after it' \
  "$(attempt_contract "$OPEN_V2_SEQ")" "$V2_NAME 30 complete {pnl,roi}"
expect_count 'mexc 30D under @2: the trigger kept only what @2 attests' \
  "$(evidence 30)" "$OPEN_V2_SEQ {pnl,roi}"
echo "$NAME: an attempt opened under @2 before the migration completes after it, for {pnl,roi} only"

# ---------------------------------------------------------------------------
# positive: the recorded 30D and 90D captures under @3 attest all six.
# ---------------------------------------------------------------------------
capture_and_publish 30 3 30d
SEQ_30="$LAST_SEQ"
expect_count 'the @3 30D attempt' "$(attempt_contract "$SEQ_30")" "$V3_NAME 30 complete $FULL"
expect_count 'mexc 30D under @3: the trigger kept' "$(evidence 30)" "$SEQ_30 $FULL"
# roi 0.1503 x100, pnl, sharpRatio, maxDrawdown 0.0867 x100, winRate 0.678
# x100 and openTimes of the recorded THIRTY_DAYS response.
VALUES_30='15.03/1144.1473542669953/3.6403/8.67/67.8/879'
expect_count 'mexc 30D stored roi/pnl/sharpe/mdd/win_rate/total_positions' \
  "$(stored_values 30)" "$VALUES_30"

# negative: the recorded 30D capture offered for a 90D attempt. The parser
# yields a 30D block, so there is no 90D block: the capture does not complete,
# attests nothing, and its attempt cannot be stamped on the 90D row.
WRONG_ID="$(new_uuid)"
WRONG_JSON="$(gen "$WRONG_ID" 90 3 30d)"
expect_count 'the 30D capture offered for a 90D attempt: outcome' \
  "$(field "$WRONG_JSON" terminal)/$(field "$WRONG_JSON" reason)" \
  'processing_failed/stats_block_missing'
expect_count 'the 30D capture offered for a 90D attempt: attested' \
  "$(field "$WRONG_JSON" metrics)" '{}'
WRONG_SEQ="$(start_attempt "$WRONG_ID" 90 "$V3_NAME" "$V3_SHA")"
psql_in postgres -v id="$WRONG_ID" >/dev/null <<SQL
SELECT arena.finish_profile_acquisition_attempt($WRONG_SEQ, :'id',
  '$(field "$WRONG_JSON" terminal)', '$(field "$WRONG_JSON" reason)', NULL, NULL, NULL);
SQL
expect_count 'the 30D capture offered for a 90D attempt: ledger outcome' \
  "$(attempt_contract "$WRONG_SEQ")" "$V3_NAME 90 processing_failed {}"
# There is no 90D block to publish. A 90D row written without evidence (as a
# worker without a complete attempt writes it) attests nothing.
psql_in postgres >/dev/null <<'SQL'
INSERT INTO arena.trader_stats (trader_id, timeframe, as_of, roi, pnl, sharpe, mdd, win_rate,
                                total_positions)
VALUES (1902, 90, now() - interval '1 hour', 15.03, 1144.1473542669953, 3.6403, 8.67, 67.8, 879);
SQL
expect_count 'mexc 90D after the wrong-window capture attests nothing' "$(evidence 90)" 'NULL NULL'
for seq in "$WRONG_SEQ" "$SEQ_30"; do
  expect_failure_in postgres "attempt $seq cannot be stamped on the 90d row" \
    'is not a complete capture of trader 1902 timeframe 90' \
    "UPDATE arena.trader_stats SET profile_evidence_attempt_seq = $seq,
       profile_evidence_metrics = '$FULL' WHERE trader_id = 1902 AND timeframe = 90"
done
echo "$NAME: a 30D capture offered for a 90D attempt attests nothing"

capture_and_publish 90 3 90d
SEQ_90="$LAST_SEQ"
expect_count 'the @3 90D attempt' "$(attempt_contract "$SEQ_90")" "$V3_NAME 90 complete $FULL"
expect_count 'mexc 90D under @3: the trigger kept' "$(evidence 90)" "$SEQ_90 $FULL"
# roi 0.1346 x100, pnl, sharpRatio, maxDrawdown 0.2413 x100, winRate 0.674
# x100 and openTimes of the recorded NINETY_DAYS response.
VALUES_90='13.46/2486.6304495189365/4.0587/24.13/67.4/2350'
expect_count 'mexc 90D stored roi/pnl/sharpe/mdd/win_rate/total_positions' \
  "$(stored_values 90)" "$VALUES_90"
# Window dependence: every one of the six stored values differs between the
# 30D and the 90D capture of the same trader.
expect_count 'the six 30D values all differ from the 90D ones' \
  "$(psql_in postgres -At -c "SELECT (a.roi <> b.roi)::int + (a.pnl <> b.pnl)::int +
      (a.sharpe <> b.sharpe)::int + (a.mdd <> b.mdd)::int + (a.win_rate <> b.win_rate)::int +
      (a.total_positions <> b.total_positions)::int
    FROM arena.trader_stats AS a, arena.trader_stats AS b
    WHERE a.trader_id = 1902 AND a.timeframe = 30 AND b.trader_id = 1902 AND b.timeframe = 90")" 6
# The 90D write left the 30D attestation alone.
expect_count 'mexc 30D after the 90D capture' "$(evidence 30)" "$SEQ_30 $FULL"

# A later write that changes one attested value (no new attestation) drops
# exactly that metric.
psql_in postgres >/dev/null <<'SQL'
UPDATE arena.trader_stats SET roi = roi + 1 WHERE trader_id = 1902 AND timeframe = 90;
SQL
expect_count 'mexc 90D after an unattested ROI change' \
  "$(evidence 90)" "$SEQ_90 {mdd,pnl,sharpe,total_positions,win_rate}"
psql_in postgres >/dev/null <<'SQL'
UPDATE arena.trader_stats SET sharpe = sharpe + 1 WHERE trader_id = 1902 AND timeframe = 90;
SQL
expect_count 'mexc 90D after an unattested Sharpe change' \
  "$(evidence 90)" "$SEQ_90 {mdd,pnl,total_positions,win_rate}"
echo "$NAME: the recorded 30D and 90D captures attest all six metrics under @3"

# negative: 7D is not contracted. Its profile write carries no attempt (none
# can be started, see exact), so no metric is attested, and neither window's
# attestation can be stamped onto it.
psql_in postgres >/dev/null <<'SQL'
INSERT INTO arena.trader_stats (trader_id, timeframe, as_of, roi, pnl, sharpe, mdd, win_rate,
                                total_positions)
VALUES (1902, 7, now(), 15.03, 1144.1473542669953, 3.6403, 8.67, 67.8, 879);
SQL
expect_count 'mexc_futures 7d: an uncontracted write attests nothing' "$(evidence 7)" 'NULL NULL'
for seq in "$SEQ_30" "$SEQ_90"; do
  expect_failure_in postgres "attempt $seq cannot be stamped on the 7d row" \
    'is not a complete capture of trader 1902 timeframe 7' \
    "UPDATE arena.trader_stats SET profile_evidence_attempt_seq = $seq,
       profile_evidence_metrics = '$FULL' WHERE trader_id = 1902 AND timeframe = 7"
done
echo "$NAME: a 7D profile write is never attested"

# ---------------------------------------------------------------------------
# rollback.
# ---------------------------------------------------------------------------
expect_failure_in postgres 'the rollback refuses while attempts cite @3' \
  "profile attempts cite $V3_NAME" \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed the registry' \
  "$(mexc_rows postgres)" "$V1_ROW | $V2_ROW | $V3_ROW"

# The registered snapshot holds an open @2 attempt and none under @3.
expect_count 'attempts in the registered snapshot' \
  "$(psql_in registered -Atc "SELECT string_agg(DISTINCT capture_contract, ',')
     FROM arena.profile_acquisition_attempts")" "$V2_NAME"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'rollback leaves the other contracts' "$(registered_count registered)" 12
expect_count 'rollback removes @3 and keeps @1 and @2 as registered' \
  "$(mexc_rows registered)" "$V1_ROW | $V2_ROW"
expect_failure_in registered 'the registry is append-only again after the rollback' \
  'profile capture contracts are append-only' \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 19"
expect_count '@2 still starts a 90D attempt after the rollback' \
  "$(psql_in registered -At <<SQL
BEGIN;
SELECT 'accepted' FROM arena.start_profile_acquisition_attempt(
  gen_random_uuid(), 19, 1902, 90, '$V2_NAME', '$V2_SHA', NULL);
ROLLBACK;
SQL
)" 'accepted'
expect_failure_in registered '@3 no longer starts an attempt after the rollback' \
  'is not registered for source 19 timeframe 90' \
  "SELECT arena.start_profile_acquisition_attempt(gen_random_uuid(), 19, 1902, 90,
     '$V3_NAME', '$V3_SHA', NULL)"
psql_in registered -f "$ROLLBACKS/$ROLLBACK"
expect_count 'a second rollback is a no-op' "$(mexc_rows registered)" "$V1_ROW | $V2_ROW"
expect_count 'a second rollback left the other contracts' "$(registered_count registered)" 12
psql_in registered -f "$MIGRATIONS/$REGISTER"
expect_count 'the migration applies again after the rollback' \
  "$(mexc_rows registered)" "$V1_ROW | $V2_ROW | $V3_ROW"

clone drifted_rollback pre_registration
psql_in drifted_rollback -c "INSERT INTO arena.profile_capture_contracts
  (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
  VALUES (19, '$V3_NAME', repeat('c', 64), '{30,90}', '$FULL')"
DRIFTED_BEFORE="$(mexc_rows drifted_rollback)"
expect_failure_in drifted_rollback 'the rollback refuses a @3 row it did not register' \
  'source mexc_futures does not hold exactly the 20261204194819 registration' \
  "\\i $ROLLBACKS/$ROLLBACK"
expect_count 'a refused rollback changed a drifted registry' \
  "$(mexc_rows drifted_rollback)" "$DRIFTED_BEFORE"
echo "$NAME: rollback ok"
echo "$NAME: all checks passed ($CHECKS assertions)"
