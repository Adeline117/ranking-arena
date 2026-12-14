#!/usr/bin/env bash
# PG17 proof for 20261214003134 (promote gtrade from shadow to serving, #1098)
# and its rollback.
#
# Real code under test, taken verbatim from the migrations: the capture-gated
# expected set (20261118113759), the serving seasons reader and public view
# (20261124114140, via lib/serving-read-side.sh) and the score bundle segment
# function (20261203111529). Stand-ins: the score rows function (a fixture
# table, filtered like the real one to active+serving registry rows of the
# requested platforms, carrying roi_pct), the trust rule (a fixture table),
# the exhaustion registry and the profile capture registry (one row each, as
# 20261130113155 and 20261204215228 write them); each has its own proof.
#
# Where roi_pct comes from is proved with the real functions elsewhere:
# register-gtrade-profile-capture-contract.pg17.sh (a complete capture under
# gtrade-profile-capture@1 keeps {roi} attested; a tampered, deleted or
# out-of-horizon one does not) and profile-acquisition-evidence.pg17.sh (the
# score rows function gives roi_pct from trader_stats only while 'roi' is
# attested by a complete in-window attempt). Here roi_pct is the fixture's
# input and the proof is what the promotion does with it:
#
#   + preflight passes with an attested ROI on every row, and with exactly
#     half of a window's rows: gtrade serves, it is isolated
#     (awaiting_first_publication) in every season whose head does not list
#     it, every season serves the same rows as before, no other source row
#     changes (bitfinex stays shadow)
#   + the next publication of a season clears the isolation, lists gtrade in
#     its head and serves its rows next to the others
#   + rollback before that publication restores the source row and the
#     isolation table exactly; after it, the rollback refuses
#   - refused, with nothing written: no attested ROI in a window (profiles
#     not captured yet, or stale), fewer than half, a board without a PASSED
#     snapshot, a stale board, a failed crawl after the PASSED one, an
#     untrusted snapshot, score rows that do not match the board, a stale
#     score row, a legacy_platform alias, a missing exhaustion registration,
#     a missing or different profile capture contract, a missing roi_basis
#     column, a replay, and a promotion that would push a season over the
#     isolation bound

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261214003134_promote_gtrade_rank_serving.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261214003134_promote_gtrade_rank_serving.rollback.sql"
BUNDLE_MIGRATION="$MIGRATIONS/20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql"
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

TMP_ROOT="$(mktemp -d /tmp/gtrade-rank-promotion-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((44000 + ($$ % 5000)))}"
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
  local db="$1" label="$2" expected="$3" file="${4:-$TARGET}"
  if psql_db "$db" -q -f "$file" >"$ERROR_FILE" 2>&1; then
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

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "FAIL: $1" >&2
    echo "  expected: $2" >&2
    echo "  actual:   $3" >&2
    exit 1
  fi
  echo "ok: $1"
}

# shellcheck source=lib/serving-read-side.sh
source "$ROOT_DIR/supabase/migrations/__tests__/lib/serving-read-side.sh"

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

# Base tables in the columns the readers use. gtrade is as production holds
# it after 20260718123000 (shadow, missing-ROI-basis blocker in meta, no
# legacy_platform alias), 20261130113155 (manifest@3 and exhaustion
# registration) and 20261204215228 (profile capture contract). bitfinex was
# shadowed by the same file and must stay there.
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;
CREATE SCHEMA fixture;

CREATE TABLE arena.exchanges (id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture'), (3, 'gtrade', 'gTrade');

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id int NOT NULL DEFAULT 1 REFERENCES arena.exchanges(id),
  adapter_slug text NOT NULL,
  product_type text NOT NULL DEFAULT 'futures',
  trader_kind_scope text NOT NULL DEFAULT 'human',
  status text NOT NULL,
  serving_mode text NOT NULL,
  currency text NOT NULL DEFAULT 'USDT',
  meta jsonb NOT NULL DEFAULT '{}',
  timeframes_native integer[] NOT NULL DEFAULT '{7,30,90}',
  timeframes_derived integer[] NOT NULL DEFAULT '{}',
  page_size int,
  expected_count int
);
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, status, serving_mode, currency, meta, page_size, expected_count) VALUES
  (1, 'binance_futures', 1, 'binance', 'futures', 'active', 'serving', 'USDT', '{}', 20, 3000),
  (2, 'hyperliquid', 1, 'hyperliquid', 'onchain', 'active', 'serving', 'USDC', '{}', 100, 3000),
  (3, 'gmx', 1, 'gmx', 'onchain', 'active', 'serving', 'USD', '{}', 20, 60),
  (4, 'kucoin_futures', 1, 'kucoin', 'futures', 'active', 'serving', 'USDT', '{}', 12, 300),
  (30, 'gtrade', 3, 'gtrade', 'onchain', 'active', 'shadow', 'USDC',
   '{"per_tf_urls": true, "aggregate_from_trades_table": true, "rank_visibility": "shadow", "rank_visibility_blocker": "missing_real_roi_basis", "rank_visibility_reviewed_at": "2026-07-18", "rank_visibility_note": "Upstream exposes PnL/trades but no capital basis; ROI must remain NULL."}',
   1000, 35),
  (31, 'bitfinex', 1, 'bitfinex', 'spot', 'active', 'shadow', 'USD',
   '{"rank_visibility": "shadow", "rank_visibility_blocker": "missing_real_roi_basis", "rank_visibility_reviewed_at": "2026-07-18", "rank_visibility_note": "Upstream rankings expose absolute USD PnL/volume but no ROI."}',
   100, 100);

CREATE TABLE arena.leaderboard_capture_contracts (
  source_id smallint PRIMARY KEY REFERENCES arena.sources(id),
  capture_contract text NOT NULL,
  adapter_slug text NOT NULL,
  attempt_binding_contract text NOT NULL,
  requires_runner_git_sha boolean NOT NULL
);
INSERT INTO arena.leaderboard_capture_contracts
SELECT source_row.id, 'arena.ingest.leaderboard-acquisition-manifest@3', source_row.adapter_slug,
       'arena.ingest.leaderboard-acquisition-attempt-binding@1', true
  FROM arena.sources AS source_row;

-- 20261118114230 columns this file reads; the row as 20261130113155 writes it.
CREATE TABLE arena.leaderboard_exhaustion_contracts (
  source_id smallint PRIMARY KEY REFERENCES arena.sources(id),
  completeness_contract text NOT NULL,
  declaration jsonb NOT NULL
);
INSERT INTO arena.leaderboard_exhaustion_contracts VALUES
  (30, 'arena.ingest.leaderboard-exhaustion-completeness@1',
   '{"completeness_mode": "exhausted", "list_path": [], "row_key_path": ["address"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "first_page_reread"}, "max_duplicate_rows": 0}');

-- 20261116215328 columns this file reads; the row as 20261204215228 writes it.
CREATE TABLE arena.profile_capture_contracts (
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  capture_contract text NOT NULL,
  contract_sha256 text NOT NULL,
  timeframes smallint[] NOT NULL,
  attestable_metrics text[] NOT NULL,
  PRIMARY KEY (source_id, capture_contract)
);
INSERT INTO arena.profile_capture_contracts VALUES
  (30, 'gtrade-profile-capture@1',
   '4e3f0c3c5c5fc142ee923fc7ecbf3dcf04c204f5d9ba164fe9c477de3adfbe83', '{7,30,90}', '{roi}');

-- 20260610223901 columns the bundle reads.
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL, scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL, count_check_passed boolean NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE INDEX ON arena.leaderboard_entries (snapshot_id, rank);

CREATE TABLE public.leaderboard_count_cache (
  season_id text NOT NULL, source text NOT NULL, total_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (season_id, source)
);

-- Stand-ins. Score rows: one fixture row per row the real function would
-- return, filtered like it to active+serving registry rows of the platforms.
CREATE TABLE fixture.score_rows (
  season_id text NOT NULL, registry_slug text NOT NULL, platform text NOT NULL,
  trader text NOT NULL, as_of timestamptz NOT NULL, board_as_of timestamptz NOT NULL,
  -- Non-null only with an attested, complete, in-window profile capture.
  roi_pct numeric
);
CREATE FUNCTION arena.publication_score_rows_segment_json(
  p_window text, p_limit integer, p_max_age_hours integer, p_platforms text[],
  p_excluded_platforms text[], p_rank_after integer, p_rank_upto integer
) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'platform', score.platform, 'trader_key', score.trader,
           'as_of', score.as_of, 'board_as_of', score.board_as_of,
           'roi_pct', score.roi_pct)
           ORDER BY score.platform, score.trader), '[]'::jsonb)
    FROM fixture.score_rows AS score
    JOIN arena.sources AS source_row ON source_row.slug = score.registry_slug
   WHERE score.season_id = p_window
     AND source_row.status = 'active' AND source_row.serving_mode = 'serving'
     AND (p_platforms IS NULL OR score.platform = ANY (p_platforms))
     AND NOT (score.platform = ANY (COALESCE(p_excluded_platforms, '{}'::text[])))
$$;
-- Trust rule: trust_bound per snapshot from a fixture table, false otherwise.
CREATE TABLE fixture.trust (snapshot_id bigint PRIMARY KEY, trust_bound boolean NOT NULL);
CREATE FUNCTION public.rank_publication_trust_evidence(p_snapshot_ids bigint[])
RETURNS TABLE (snapshot_id bigint, trust_bound boolean, raw_object_id bigint,
               source_run_id text, manifest_raw_object_id bigint)
LANGUAGE sql STABLE AS $$
  SELECT requested.id, COALESCE(trust.trust_bound, false), NULL::bigint, NULL::text, NULL::bigint
    FROM (SELECT DISTINCT pg_catalog.unnest(p_snapshot_ids) AS id) AS requested
    LEFT JOIN fixture.trust AS trust ON trust.snapshot_id = requested.id
$$;

-- gtrade: one PASSED, trusted, 6-row board per window two hours ago
-- (snapshot 7, 30, 90), its 6 score rows an hour old, each with an ROI.
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
SELECT window_days, 30, window_days, date_trunc('second', now()) - interval '2 hours', 6, true
  FROM unnest(ARRAY[7, 30, 90]) AS window_days;
INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, rank)
SELECT snapshot.scraped_at, snapshot.id, trader.n, trader.n
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN generate_series(1, 6) AS trader(n);
INSERT INTO fixture.trust SELECT id, true FROM arena.leaderboard_snapshots;
INSERT INTO fixture.score_rows
SELECT snapshot.timeframe || 'D', 'gtrade', 'gtrade', 'gt-' || trader.n,
       now() - interval '1 hour', snapshot.scraped_at, 10 + trader.n
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN generate_series(1, 6) AS trader(n);
SQL

serving_read_side_install postgres
# 20261204221302: the label column the publisher writes next to the computed ROI.
psql_db postgres -q -c "ALTER TABLE public.leaderboard_ranks ADD COLUMN IF NOT EXISTS roi_basis text"

{
  echo 'SET search_path = pg_catalog, pg_temp;'
  serving_statement_of "$BUNDLE_MIGRATION" \
    'CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(' \
    '$function$;'
} >"$TMP_ROOT/real.sql"
psql_db postgres -q -f "$TMP_ROOT/real.sql" >/dev/null

# Every season serves its four sources (3 rows each), gtrade outside.
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
BEFORE_SERVING="$(serving_state postgres)"
assert_equal "before: every season serves its four sources" "30D:12|7D:12|90D:12" "$BEFORE_SERVING"

for db in main half rollback no_roi few_roi no_passed stale failed_after untrusted rows_short row_stale alias exhaustion no_profile other_profile no_column bound; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done

source_rows() {
  psql_db "$1" -Atqc "
    SELECT md5(string_agg(source_row::text, '|' ORDER BY source_row.id))
      FROM arena.sources AS source_row WHERE slug <> 'gtrade'"
}
gtrade_row() {
  psql_db "$1" -Atqc "SELECT source_row::text FROM arena.sources AS source_row WHERE slug = 'gtrade'"
}
isolations() {
  psql_db "$1" -Atqc "
    SELECT COALESCE(string_agg(season_id || ':' || filter_source || ':' || array_to_string(reasons, ','),
                               ' ' ORDER BY season_id, filter_source), '')
      FROM arena.leaderboard_publication_source_isolations"
}
state() { echo "$(gtrade_row "$1")#$(source_rows "$1")#$(isolations "$1")#$(serving_state "$1")"; }

PRE_OTHERS="$(source_rows main)"
PRE_GTRADE="$(gtrade_row main)"
PRE_STATE="$(state main)"

# ── Preflight passes ──

psql_db main -q -f "$TARGET" >/dev/null
assert_equal "gtrade is serving with the promotion recorded" \
  "serving|serving|gtrade-rank-promotion@1|missing_real_roi_basis|2026-07-18|#1098|true" \
  "$(psql_db main -Atqc "
    SELECT serving_mode || '|' || (meta->>'rank_visibility') || '|' || (meta->>'rank_visibility_contract') || '|' ||
           (meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_blocker') || '|' ||
           (meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_reviewed_at') || '|' ||
           (meta->'rank_visibility_promotion'->>'issue') || '|' ||
           (NOT (meta ? 'rank_visibility_blocker') AND (meta->>'per_tf_urls') = 'true')
      FROM arena.sources WHERE slug = 'gtrade'")"
assert_equal "no other source row changes (bitfinex stays shadow)" "$PRE_OTHERS" "$(source_rows main)"
assert_equal "bitfinex is still shadow" "shadow" "$(psql_db main -Atqc "SELECT serving_mode FROM arena.sources WHERE slug = 'bitfinex'")"
assert_equal "gtrade is isolated awaiting its first publication in every season" \
  "30D:gtrade:awaiting_first_publication 7D:gtrade:awaiting_first_publication 90D:gtrade:awaiting_first_publication" \
  "$(isolations main)"
assert_equal "each isolation has its 'isolated' event under the head's cohort" "3" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events AS event
    JOIN arena.public_ranked_leaderboard_serving_heads AS head
      ON head.season_id = event.season_id AND head.score_cohort_id = event.score_cohort_id
   WHERE event.filter_source = 'gtrade' AND event.action = 'isolated'")"
assert_equal "every season serves the same rows as before" "$BEFORE_SERVING" "$(serving_state main)"

# Exactly half of a window's rows with an attested ROI is still enough.
psql_db half -q -c "UPDATE fixture.score_rows SET roi_pct = NULL WHERE season_id = '30D' AND trader IN ('gt-1', 'gt-2', 'gt-3')"
psql_db half -q -f "$TARGET" >/dev/null
assert_equal "a window with an attested ROI on exactly half of its rows is promoted" "serving" \
  "$(psql_db half -Atqc "SELECT serving_mode FROM arena.sources WHERE slug = 'gtrade'")"

# ── Rollback before the first publication restores everything exactly ──

psql_db rollback -q -f "$TARGET" >/dev/null
psql_db rollback -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores gtrade, the other sources, the isolation table and serving" \
  "$PRE_STATE" "$(state rollback)"
assert_equal "rollback restores the gtrade row byte for byte" "$PRE_GTRADE" "$(gtrade_row rollback)"
psql_db rollback -q -f "$TARGET" >/dev/null
assert_equal "the promotion applies again after a rollback" "serving" \
  "$(psql_db rollback -Atqc "SELECT serving_mode FROM arena.sources WHERE slug = 'gtrade'")"

# ── The next publication puts gtrade on the board ──

serving_seal main 7D 3
assert_equal "the 7D head now lists gtrade with the four other sources" \
  "{binance_futures,gmx,gtrade,hyperliquid,kucoin_futures}" "$(psql_db main -Atqc "
  SELECT expected_sources FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = '7D'")"
assert_equal "7D serves gtrade's rows next to the others; 30D/90D keep serving" \
  "30D:12|7D:15|90D:12" "$(serving_state main)"
assert_equal "7D serves 3 gtrade rows" "3" "$(psql_db main -Atqc "
  SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '7D' AND source = 'gtrade'")"
assert_equal "only the 7D isolation cleared" \
  "30D:gtrade:awaiting_first_publication 90D:gtrade:awaiting_first_publication" "$(isolations main)"

expect_failure main "rollback after gtrade was published" \
  "gtrade rollback refused: a sealed serving head already lists it" "$ROLLBACK"
expect_failure main "replay" "gtrade promotion source drift: gtrade"

# ── Refusals: nothing written ──

refuse() {
  local db="$1" label="$2" change="$3" expected="$4" before
  psql_db "$db" -q -c "$change"
  before="$(state "$db")"
  expect_failure "$db" "$label" "$expected"
  assert_equal "refused $label leaves everything as it was" "$before" "$(state "$db")"
}
refuse no_passed "a 90D board without a PASSED snapshot" \
  "UPDATE arena.leaderboard_snapshots SET count_check_passed = false WHERE id = 90" \
  "gtrade promotion: 90D board is not publishable"
refuse stale "a 30D board older than 48 hours" \
  "UPDATE arena.leaderboard_snapshots SET scraped_at = scraped_at - interval '3 days' WHERE id = 30;
   UPDATE arena.leaderboard_entries SET scraped_at = scraped_at - interval '3 days' WHERE snapshot_id = 30" \
  "gtrade promotion: 30D board is not publishable"
refuse failed_after "a failed crawl after the PASSED 7D board" \
  "INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
   VALUES (700, 30, 7, now() - interval '1 hour', 2, false)" \
  "gtrade promotion: 7D board is not publishable"
refuse untrusted "an untrusted 90D snapshot" \
  "UPDATE fixture.trust SET trust_bound = false WHERE snapshot_id = 90" \
  "gtrade promotion: 90D snapshot 90 has no attempt-bound trust evidence"
refuse rows_short "score rows missing for a 30D board entry" \
  "DELETE FROM fixture.score_rows WHERE season_id = '30D' AND trader = 'gt-6'" \
  "gtrade promotion: 30D has 5 score rows for 6 rank-limited board entries"
refuse row_stale "a 7D score row older than 48 hours" \
  "UPDATE fixture.score_rows SET as_of = now() - interval '3 days' WHERE season_id = '7D' AND trader = 'gt-1'" \
  "gtrade promotion: 7D has 1 score rows the publisher would refuse"
refuse alias "gtrade under a legacy_platform alias" \
  "UPDATE arena.sources SET meta = meta || '{\"legacy_platform\": \"gains\"}' WHERE slug = 'gtrade'" \
  "gtrade promotion source drift: gtrade"
refuse exhaustion "no exhaustion registration" \
  "DELETE FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 30" \
  "gtrade promotion source drift: gtrade"
refuse no_profile "no profile capture contract" \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 30" \
  "gtrade promotion source drift: gtrade"
refuse other_profile "a profile capture contract other than the reviewed one" \
  "UPDATE arena.profile_capture_contracts SET contract_sha256 = repeat('0', 64) WHERE source_id = 30" \
  "gtrade promotion source drift: gtrade"
refuse no_column "no roi_basis column for the label" \
  "ALTER TABLE public.leaderboard_ranks DROP COLUMN roi_basis" \
  "gtrade promotion requires public.leaderboard_ranks.roi_basis"
# The read-side cases: roi_pct is null when no complete in-window profile
# capture attests it (not captured under the contract yet, or gone stale).
refuse no_roi "a 90D board with no attested ROI (profiles not captured, or stale)" \
  "UPDATE fixture.score_rows SET roi_pct = NULL WHERE season_id = '90D'" \
  "gtrade promotion: 90D has an attested ROI on only 0 of 6 score rows"
refuse few_roi "a 7D board with an attested ROI on fewer than half of its rows" \
  "UPDATE fixture.score_rows SET roi_pct = NULL WHERE season_id = '7D' AND trader NOT IN ('gt-1', 'gt-2')" \
  "gtrade promotion: 7D has an attested ROI on only 2 of 6 score rows"

# A 7D head whose gmx and kucoin_futures witnesses are 3 days old serves at the
# isolation bound (2 of 4 not current); isolating gtrade too would cross it.
psql_db bound -q <<'SQL'
UPDATE public.leaderboard_source_freshness SET source_as_of = source_as_of - interval '3 days'
 WHERE season_id = '7D' AND source IN ('gmx', 'kucoin_futures');
UPDATE arena.public_ranked_leaderboard_serving_sources SET source_as_of = source_as_of - interval '3 days'
 WHERE season_id = '7D' AND source IN ('gmx', 'kucoin_futures');
UPDATE arena.leaderboard_rank_publications AS publication
   SET proofs = (
     SELECT jsonb_agg(jsonb_build_object(
              'source', freshness.source,
              'source_as_of', to_char(freshness.source_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
              'recorded_at', to_char(freshness.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
              'score_cohort_id', freshness.score_cohort_id,
              'rank_mutation_seq', freshness.rank_mutation_seq,
              'published_rank_count', freshness.published_rank_count,
              'published_identity_sha256', freshness.published_identity_sha256))
       FROM public.leaderboard_source_freshness AS freshness
      WHERE freshness.season_id = '7D')
 WHERE publication.season_id = '7D';
SQL
assert_equal "the aged 7D head still serves at the bound (its two stale sources hide their own rows)" "30D:12|7D:6|90D:12" "$(serving_state bound)"
BOUND_BEFORE="$(state bound)"
expect_failure bound "a promotion that would push 7D over the isolation bound" \
  "gtrade promotion would stop serving season(s): 7D"
assert_equal "refused bound case leaves everything as it was" "$BOUND_BEFORE" "$(state bound)"

echo "PASS: gtrade rank promotion (20261214003134) and rollback"
