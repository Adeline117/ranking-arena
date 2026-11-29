#!/usr/bin/env bash
# PG17 proof for 20261118114254 (postdeploy registration of mexc_futures'
# attempt-bound V3 capture as a live board: exhausted, reported_total_drift).
# The real metric-trust / attempt-ledger chain, 20261114193017,
# 20261114211033/211034, 20261115141050, 20261115160917 and 20261118114230 run
# on stub base tables first.
#
#   - before 20261118114230 the declaration is not valid: refused, no write
#   + the metric contract rows equal lib/metric-trust.ts mexc_futures field by
#     field, the exhaustion row equals MEXC_FUTURES_LEADERBOARD_EXHAUSTION, one
#     V3 capture row is registered
#   + the registered declaration (allowance min(last x 50 bps, 40 rows))
#     holds for the live shape (7100 rows, 7098 distinct, 2 duplicates); at
#     7100 it holds at 35 duplicates and fails at 36; on an 8200-row board the
#     40-row cap binds: 40 holds, 41 fails
#   + page_size 30 -> 100 (the upstream limit); nothing else changes
#   - a replay refuses and changes nothing
#   - adapter drift, a native window the contract does not cover and a
#     currency drift refuse the whole migration and leave no rows
#   + an absent source is skipped

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
PREREQ="$MIGRATIONS/20261115160917_public_source_exhaustion_and_total_capture_contracts.sql"
TARGET="$MIGRATIONS/20261118114254_mexc_futures_total_capture_contract.sql"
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

TMP_ROOT="$(mktemp -d /tmp/mexc-futures-capture-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((41000 + ($$ % 5000)))}"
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
# mexc_futures is seeded {7} native, USDT, page_size 30.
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
  (13, 'mexc_futures', 'mexc', 'inactive', 'legacy', 'USDT', 'futures', 'local', '{7}', 30);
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
# the #477 registrations, the exhaustion registry and 160917 (the registration
# this migration follows).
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
  20261115160917_public_source_exhaustion_and_total_capture_contracts.sql; do
  psql_db postgres -q -f "$MIGRATIONS/$migration" >/dev/null
done

# The serving read side (real expected set and serving seasons) for the
# serving-continuity cases at the end.
serving_read_side_install postgres

"$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres no_drift
psql_db postgres -q -f "$MIGRATIONS/20261118114230_leaderboard_exhaustion_reported_total_drift.sql" >/dev/null

for db in main absent adapter_drift window_gap currency_drift serving serving_unfixed no_heads; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done

NO_DRIFT_BEFORE="$(registry_rows no_drift)"
expect_failure no_drift "registration before the drift proof" \
  "requires the reported_total_drift proof (20261118114230)"
assert_equal "refused pre-drift registration leaves no rows" "$NO_DRIFT_BEFORE" \
  "$(registry_rows no_drift)"
BEFORE="$(registry_rows main)"
OTHERS_BEFORE="$(psql_db main -Atqc "
  SELECT string_agg(s::text, '|' ORDER BY s.id) FROM arena.sources AS s WHERE slug <> 'mexc_futures'")"

psql_db main -q -f "$TARGET"
echo "ok: migration applies"

EXPECTED_JSON="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { getRegisteredMetricSourceContract } from "./lib/metric-trust"
const contract = getRegisteredMetricSourceContract("mexc_futures")!
console.log(JSON.stringify(contract.fields.map((f) => ({
  source: "mexc_futures", version: contract.version, metric: f.metric, field_path: f.fieldPath,
  provenance: f.provenance, methodology_version: f.methodologyVersion, metric_set_id: f.metricSetId,
  timeframes: f.windowKeys.map((w) => Number(w.slice(0, -1))).sort((a, b) => a - b),
  value_unit: f.valueUnit, currencies: [...f.currencies].sort(),
  required_raw_roles: [...f.requiredRawRoles].sort(), scope: f.sourcePayloadScope,
  freshness_ms: f.maxFreshnessMs, lag_ms: f.maxWindowEndLagMs }))))
')"

assert_equal "metric contract rows equal the lib/metric-trust.ts registry" "t" "$(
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
    AND source_row.slug = 'mexc_futures'
),
expected AS (SELECT pg_catalog.jsonb_array_elements(:'expected'::jsonb) AS item)
SELECT (SELECT count(*) FROM actual) = 2
   AND (SELECT count(*) FROM actual) = (SELECT count(*) FROM expected)
   AND NOT EXISTS (SELECT item FROM expected EXCEPT SELECT item FROM actual)
SQL
)"

assert_equal "one exact V3 capture row and one exhaustion row for mexc_futures" "1|1" \
  "$(psql_db main -Atqc "
    SELECT (SELECT count(*)
              FROM arena.leaderboard_capture_contracts AS capture
              JOIN arena.sources AS source_row ON source_row.id = capture.source_id
             WHERE source_row.slug = 'mexc_futures'
               AND capture.capture_contract = 'arena.ingest.leaderboard-acquisition-manifest@3'
               AND capture.adapter_slug = 'mexc'
               AND capture.attempt_binding_contract = 'arena.ingest.leaderboard-acquisition-attempt-binding@1'
               AND capture.requires_runner_git_sha) || '|' ||
           (SELECT count(*)
              FROM arena.leaderboard_exhaustion_contracts AS contract
              JOIN arena.sources AS source_row ON source_row.id = contract.source_id
             WHERE source_row.slug = 'mexc_futures')")"

EXHAUSTION_EXPECTED="$(cd "$ROOT_DIR" && npx --no-install tsx -e '
import { MEXC_FUTURES_LEADERBOARD_EXHAUSTION } from "./lib/ingest/adapters/mexc"
console.log(JSON.stringify(MEXC_FUTURES_LEADERBOARD_EXHAUSTION))
')"
assert_equal "exhaustion row equals the adapter declaration" "t" "$(
  psql_db main -Atq -v expected="$EXHAUSTION_EXPECTED" <<'SQL'
SELECT contract.declaration = :'expected'::jsonb
   AND contract.completeness_contract = 'arena.ingest.leaderboard-exhaustion-completeness@1'
  FROM arena.leaderboard_exhaustion_contracts AS contract
  JOIN arena.sources AS source_row ON source_row.id = contract.source_id
 WHERE source_row.slug = 'mexc_futures'
SQL
)"

# The registered declaration against a capture of TOTAL/100 full pages, then
# the empty page, every page reporting TOTAL: the database's own check.
mexc_holds() {
  local total="$1" distinct="$2" duplicate="$3"
  psql_db main -Atq -v total="$total" -v distinct="$distinct" -v duplicate="$duplicate" <<'SQL'
WITH contract AS (
  SELECT contract.source_id, contract.declaration
    FROM arena.leaderboard_exhaustion_contracts AS contract
    JOIN arena.sources AS source_row ON source_row.id = contract.source_id
   WHERE source_row.slug = 'mexc_futures'
),
pages AS (
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'ordinal', n,
           'request_sha256', pg_catalog.md5('req' || n) || pg_catalog.md5('q' || n),
           'response_sha256', pg_catalog.md5('res' || n) || pg_catalog.md5('s' || n),
           'row_count', CASE WHEN n <= :total / 100 THEN 100 ELSE 0 END,
           'row_keys_sha256', pg_catalog.md5('key' || n) || pg_catalog.md5('k' || n),
           'version_token_sha256', NULL,
           'end_signal_value', NULL) ORDER BY n) AS value
    FROM pg_catalog.generate_series(1, :total / 100 + 1) AS n
)
SELECT arena.leaderboard_exhaustion_completeness_holds(
  contract.source_id,
  pg_catalog.jsonb_build_object(
    'data_contract', 'arena.ingest.leaderboard-exhaustion-completeness@1',
    'declaration', contract.declaration,
    'pages', pages.value,
    'row_keys', pg_catalog.jsonb_build_object(
      'observed', :total, 'distinct', :distinct, 'duplicate', :duplicate),
    'board_version', pg_catalog.jsonb_build_object(
      'kind', 'reported_total_drift',
      'reported_totals', pg_catalog.jsonb_build_object('min', :total, 'max', :total, 'last', :total))
  ),
  'empty_page', :total / 100 + 1, 'unknown', :total, :distinct, 0, :duplicate
)
FROM contract, pages
SQL
}
assert_equal "live shape (7098 distinct, 2 duplicates) holds" "t" "$(mexc_holds 7100 7098 2)"
assert_equal "at 7100, 35 duplicates (0.5%) hold" "t" "$(mexc_holds 7100 7065 35)"
assert_equal "at 7100, 36 duplicates exceed 0.5%" "f" "$(mexc_holds 7100 7064 36)"
assert_equal "at 8200, 40 duplicates (the row cap) hold" "t" "$(mexc_holds 8200 8160 40)"
assert_equal "at 8200, 41 duplicates exceed the row cap" "f" "$(mexc_holds 8200 8159 41)"

assert_equal "mexc_futures page_size raised to the upstream limit, windows unchanged" \
  "{7}:USDT:100:inactive" \
  "$(psql_db main -Atqc "
    SELECT timeframes_native::text || ':' || currency || ':' || page_size || ':' || status
      FROM arena.sources WHERE slug = 'mexc_futures'")"
assert_equal "no other source row changed" "$OTHERS_BEFORE" "$(psql_db main -Atqc "
  SELECT string_agg(s::text, '|' ORDER BY s.id) FROM arena.sources AS s WHERE slug <> 'mexc_futures'")"

# ── Replay and drift refuse the whole migration ──

AFTER="$(registry_rows main)"
expect_failure main "replay" "board metric source contracts already registered for: mexc_futures"
assert_equal "refused replay changes nothing" "$AFTER" "$(registry_rows main)"

psql_db adapter_drift -q -c "UPDATE arena.sources SET adapter_slug = 'mexc_v2' WHERE slug = 'mexc_futures'"
expect_failure adapter_drift "adapter drift" "mexc_futures capture adapter drift: mexc_futures"
assert_equal "refused adapter drift leaves no rows" "$BEFORE" "$(registry_rows adapter_drift)"

psql_db window_gap -q -c "UPDATE arena.sources SET timeframes_native = '{7,30}' WHERE slug = 'mexc_futures'"
expect_failure window_gap "native window without a contract" \
  "attempt-bound capture needs a population metric contract for: mexc_futures:30d"
assert_equal "refused window gap leaves no rows" "$BEFORE" "$(registry_rows window_gap)"
assert_equal "refused window gap leaves the source configuration" "{7,30}:30" \
  "$(psql_db window_gap -Atqc "SELECT timeframes_native::text || ':' || page_size FROM arena.sources WHERE slug = 'mexc_futures'")"

psql_db currency_drift -q -c "UPDATE arena.sources SET currency = 'USDC' WHERE slug = 'mexc_futures'"
expect_failure currency_drift "board contract currency drift" \
  "board metric source contract currency drift: mexc_futures"
assert_equal "refused currency drift leaves no rows" "$BEFORE" "$(registry_rows currency_drift)"

# ── An absent source is skipped ──

psql_db absent -q -c "DELETE FROM arena.sources WHERE slug = 'mexc_futures'"
psql_db absent -q -f "$TARGET"
assert_equal "absent source skipped, nothing registered" "$BEFORE" "$(registry_rows absent)"

CONTINUITY_AFFECTED="30D,7D,90D"
# ── Serving continuity (2026-11-29 P0) ──
# Registering mexc_futures between two publications must not change which seasons
# serve or how many public rows each serves; the next publication clears or
# keeps its isolation as usual. mexc_futures in its production shape:
# active/serving, native {7}, derived {30,90}, public alias mexc (read-only 2026-11-29).
for db in serving serving_unfixed; do
  psql_db "$db" -q -c "UPDATE arena.sources SET status = 'active', serving_mode = 'serving', timeframes_derived = '{30,90}', meta = meta || '{\"legacy_platform\": \"mexc\"}' WHERE slug = 'mexc_futures'"
  for season in 7D 30D 90D; do
    serving_seal "$db" "$season" 3
  done
done
SERVING_BEFORE="$(serving_state serving)"
if [[ "$SERVING_BEFORE" == *none* ]]; then
  echo "FAIL: a season does not serve before the registration: $SERVING_BEFORE" >&2
  exit 1
fi
echo "ok: sealed heads serve every season before the registration ($SERVING_BEFORE)"

# Without the continuity step (the #508 shape) the seasons the board joins go
# dark; the others keep serving.
awk '
  /^-- BEGIN serving continuity$/ || /^  -- BEGIN serving continuity postflight$/ { skip = 1 }
  !skip { print }
  /^-- END serving continuity$/ || /^  -- END serving continuity postflight$/ { skip = 0 }
' "$TARGET" >"$TMP_ROOT/unfixed.sql"
psql_db serving_unfixed -q -f "$TMP_ROOT/unfixed.sql"
EXPECTED_DARK="$(AFFECTED=30D,7D,90D awk -v RS='|' -v ORS='|' '
  BEGIN { n = split(ENVIRON["AFFECTED"], list, ","); for (i = 1; i <= n; i++) dark[list[i]] = 1 }
  { sub(/\n$/, ""); split($0, kv, ":"); print (kv[1] in dark) ? kv[1] ":none" : $0 }
' <<<"$SERVING_BEFORE")"
assert_equal "without the isolation step the registration empties the seasons mexc joins" \
  "${EXPECTED_DARK%|}" "$(serving_state serving_unfixed)"

psql_db serving -q -f "$TARGET"
assert_equal "with it, the same seasons serve the same number of public rows" \
  "$SERVING_BEFORE" "$(serving_state serving)"
assert_equal "mexc is isolated awaiting its first capture in exactly those seasons, under the head's cohort" \
  "30D,7D,90D:true" "$(psql_db serving -Atqc "
    SELECT string_agg(isolation.season_id, ',' ORDER BY isolation.season_id COLLATE \"C\") || ':' ||
           bool_and(isolation.score_cohort_id = head.score_cohort_id
                    AND isolation.reasons = ARRAY['awaiting_first_capture'])::text
      FROM arena.leaderboard_publication_source_isolations AS isolation
      JOIN arena.public_ranked_leaderboard_serving_heads AS head USING (season_id)
     WHERE isolation.filter_source = 'mexc'")"
assert_equal "one 'isolated' event per isolated season" "30D,7D,90D:isolated" \
  "$(psql_db serving -Atqc "
    SELECT string_agg(season_id, ',' ORDER BY season_id COLLATE \"C\") || ':' ||
           string_agg(DISTINCT action, ',')
      FROM arena.leaderboard_publication_source_isolation_events
     WHERE filter_source = 'mexc'")"
assert_equal "the expected set equals every serving head again" "0" \
  "$(psql_db serving -Atqc "
    SELECT count(*)
      FROM arena.public_ranked_leaderboard_serving_heads AS head
      JOIN public.arena_freshness_expected_sources() AS expected USING (season_id)
     WHERE NOT (expected.filter_source = ANY (head.expected_sources))")"

# Next publication, as publish-season.ts does it: without fresh evidence the
# board is isolated again under the new cohort and the season keeps serving;
# with fresh evidence the isolation is lifted and its rows are served.
FIRST_SEASON="${CONTINUITY_AFFECTED%%,*}"
serving_seal serving "$FIRST_SEASON" 4 '{mexc}'
assert_equal "a publication that keeps mexc isolated still serves the season" "t:1:0" \
  "$(psql_db serving -Atqc "
    SELECT ((SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '$FIRST_SEASON') > 0)::text::char
           || ':' || (SELECT count(*) FROM arena.leaderboard_publication_source_isolations
                       WHERE season_id = '$FIRST_SEASON' AND filter_source = 'mexc')
           || ':' || (SELECT count(*) FROM public.public_ranked_leaderboard
                       WHERE season_id = '$FIRST_SEASON' AND source = 'mexc')")"
serving_seal serving "$FIRST_SEASON" 4
assert_equal "a publication with fresh mexc evidence lifts the isolation and serves it" "0:4" \
  "$(psql_db serving -Atqc "
    SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations
             WHERE season_id = '$FIRST_SEASON') || ':' ||
           (SELECT count(*) FROM public.public_ranked_leaderboard
             WHERE season_id = '$FIRST_SEASON' AND source = 'mexc')")"

# With no serving head yet (a fresh install) nothing is isolated.
psql_db no_heads -q -c "UPDATE arena.sources SET status = 'active', serving_mode = 'serving', timeframes_derived = '{30,90}', meta = meta || '{\"legacy_platform\": \"mexc\"}' WHERE slug = 'mexc_futures'"
psql_db no_heads -q -f "$TARGET"
assert_equal "no serving head, no isolation" "0:0" \
  "$(psql_db no_heads -Atqc "
    SELECT (SELECT count(*) FROM arena.leaderboard_publication_source_isolations) || ':' ||
           (SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events)")"

echo "mexc_futures total capture PG17 proof passed"
