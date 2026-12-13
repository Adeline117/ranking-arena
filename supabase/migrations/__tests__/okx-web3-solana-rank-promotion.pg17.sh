#!/usr/bin/env bash
# PG17 proof for 20261204192852 (promote okx_web3_solana from shadow to
# serving, #957) and its rollback.
#
# Real code under test, taken verbatim from the migrations: the capture-gated
# expected set (20261118113759), the serving seasons reader and public view
# (20261124114140, via lib/serving-read-side.sh), the score bundle segment
# function (20261203111529) and the two OKX quarantine guards
# (20260724010000, install block). Stand-ins: the score rows function (a
# fixture table, filtered like the real one to active+serving registry rows of
# the requested platforms), the trust rule (a fixture table) and the exhaustion
# registry (one row, as 20261130111007 writes it); each has its own proof.
#
#   + preflight passes: okx_web3_solana serves, it is isolated
#     (awaiting_first_publication) in every season whose head does not list
#     it, every season serves the same rows as before, no other source row
#     changes, both quarantine guards are gone and okx_web3_solana rank rows
#     are accepted
#   + the next publication of a season clears the isolation, lists
#     okx_web3_solana in its head and serves its rows next to the others
#   + rollback before that publication restores the source row, the guards and
#     the isolation table exactly; after it, the rollback refuses
#   - refused, with nothing written: a board without a PASSED snapshot, a stale
#     board, a failed crawl after the PASSED one, an untrusted snapshot, score
#     rows that do not match the board, a stale score row, a legacy_platform
#     alias, a missing exhaustion registration, a missing guard, a replay, and
#     a promotion that would push a season over the isolation bound
#
# Partitions: production public.leaderboard_ranks is partitioned and the rank
# guard lives on the parent (20261111140053), so dropping it there drops the
# inherited partition copies; the serving stand-in table is not partitioned.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET="$MIGRATIONS/20261204192852_promote_okx_web3_solana_rank_serving.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261204192852_promote_okx_web3_solana_rank_serving.rollback.sql"
BUNDLE_MIGRATION="$MIGRATIONS/20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql"
GUARD_MIGRATION="$MIGRATIONS/20260724010000_shadow_unverified_okx_web3_ranks.sql"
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

TMP_ROOT="$(mktemp -d /tmp/okx-web3-rank-promotion-pg17.XXXXXX)"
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

# Base tables in the columns the readers use. okx_web3_solana is as
# production holds it after 20260724010000 (shadow, quarantine meta, no
# legacy_platform alias), 20261114211034 (manifest@3) and 20261130111007
# (live-board exhaustion registration).
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;
CREATE SCHEMA fixture;

CREATE TABLE arena.exchanges (id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture'), (3, 'okx_web3', 'OKX Wallet');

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
  (30, 'okx_web3_solana', 3, 'okx_web3', 'onchain', 'active', 'shadow', 'USDC',
   '{"near_realtime": true, "pnl_calendar": true, "rank_visibility": "shadow", "rank_visibility_contract": "okx-web3-ranking-quarantine@1", "rank_visibility_blocker": "population_and_window_authority_unverified", "rank_visibility_blockers": ["population_authority_unverified", "native_window_boundary_unverified", "usd_comparison_method_unreviewed"], "rank_visibility_reviewed_at": "2026-07-24", "rank_visibility_note": "Keep OKX Web3 collection; exclude public ranking."}',
   20, 4000);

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

-- 20261118114230 columns this file reads; the row as 20261130111007 writes it.
CREATE TABLE arena.leaderboard_exhaustion_contracts (
  source_id smallint PRIMARY KEY REFERENCES arena.sources(id),
  completeness_contract text NOT NULL,
  declaration jsonb NOT NULL
);
INSERT INTO arena.leaderboard_exhaustion_contracts VALUES
  (30, 'arena.ingest.leaderboard-exhaustion-completeness@1',
   '{"completeness_mode": "exhausted", "list_path": ["data", "rankingInfos"], "row_key_path": ["walletAddress"], "end_signal": {"kind": "short_page"}, "board_version": {"kind": "reported_total_drift", "path": ["data", "totalCount"], "max_drift_bps": 100}, "max_duplicate_rows": 40}');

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
  trader text NOT NULL, as_of timestamptz NOT NULL, board_as_of timestamptz NOT NULL
);
CREATE FUNCTION arena.publication_score_rows_segment_json(
  p_window text, p_limit integer, p_max_age_hours integer, p_platforms text[],
  p_excluded_platforms text[], p_rank_after integer, p_rank_upto integer
) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'platform', score.platform, 'trader_key', score.trader,
           'as_of', score.as_of, 'board_as_of', score.board_as_of)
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

-- okx_web3_solana: one PASSED, trusted, 5-row board per window two hours ago
-- (snapshot 7, 30, 90), its 5 score rows an hour old.
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
SELECT window_days, 30, window_days, date_trunc('second', now()) - interval '2 hours', 5, true
  FROM unnest(ARRAY[7, 30, 90]) AS window_days;
INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, rank)
SELECT snapshot.scraped_at, snapshot.id, trader.n, trader.n
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN generate_series(1, 5) AS trader(n);
INSERT INTO fixture.trust SELECT id, true FROM arena.leaderboard_snapshots;
INSERT INTO fixture.score_rows
SELECT snapshot.timeframe || 'D', 'okx_web3_solana', 'okx_web3_solana', 'ow-' || trader.n,
       now() - interval '1 hour', snapshot.scraped_at
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN generate_series(1, 5) AS trader(n);
SQL

serving_read_side_install postgres

{
  echo 'SET search_path = pg_catalog, pg_temp;'
  serving_statement_of "$BUNDLE_MIGRATION" \
    'CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(' \
    '$function$;'
  # The two guards exactly as 20260724010000 installs them.
  serving_statement_of "$GUARD_MIGRATION" 'DO $install_guards$' '$install_guards$;'
} >"$TMP_ROOT/real.sql"
psql_db postgres -q -f "$TMP_ROOT/real.sql" >/dev/null
assert_equal "the two OKX quarantine guards are installed" "2" "$(psql_db postgres -Atqc "
  SELECT count(*) FROM pg_constraint WHERE conname IN (
    'sources_block_unverified_okx_web3_solana_serving', 'leaderboard_ranks_block_unverified_okx_web3_solana')")"

# Every season serves its four sources (3 rows each), okx_web3_solana outside.
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
BEFORE_SERVING="$(serving_state postgres)"
assert_equal "before: every season serves its four sources" "30D:12|7D:12|90D:12" "$BEFORE_SERVING"

for db in main rollback no_passed stale failed_after untrusted rows_short row_stale alias exhaustion guards bound; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done

source_rows() {
  psql_db "$1" -Atqc "
    SELECT md5(string_agg(source_row::text, '|' ORDER BY source_row.id))
      FROM arena.sources AS source_row WHERE slug <> 'okx_web3_solana'"
}
okx_row() {
  psql_db "$1" -Atqc "SELECT source_row::text FROM arena.sources AS source_row WHERE slug = 'okx_web3_solana'"
}
guards() {
  psql_db "$1" -Atqc "
    SELECT COALESCE(string_agg(conrelid::regclass || '.' || conname || '=' || pg_get_constraintdef(oid) || ':' || convalidated,
                      ' | ' ORDER BY conrelid::regclass::text, conname), '')
      FROM pg_constraint WHERE conname LIKE '%okx_web3%'"
}
isolations() {
  psql_db "$1" -Atqc "
    SELECT COALESCE(string_agg(season_id || ':' || filter_source || ':' || array_to_string(reasons, ','),
                               ' ' ORDER BY season_id, filter_source), '')
      FROM arena.leaderboard_publication_source_isolations"
}
state() { echo "$(okx_row "$1")#$(source_rows "$1")#$(guards "$1")#$(isolations "$1")#$(serving_state "$1")"; }

PRE_OTHERS="$(source_rows main)"
PRE_OKX="$(okx_row main)"
PRE_GUARDS="$(guards main)"
PRE_STATE="$(state main)"

if psql_db main -q -c "INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, computed_at) VALUES ('7D', 'okx_web3_solana', 'x', now())" >/dev/null 2>&1; then
  echo "FAIL: an okx_web3_solana rank row was accepted before the promotion" >&2; exit 1
fi
echo "ok: okx_web3_solana rank rows are refused before the promotion"

# ── Preflight passes ──

psql_db main -q -f "$TARGET" >/dev/null
assert_equal "okx_web3_solana is serving with the promotion recorded" \
  "serving|serving|okx-web3-rank-promotion@1|okx-web3-ranking-quarantine@1|population_and_window_authority_unverified|#957" \
  "$(psql_db main -Atqc "
    SELECT serving_mode || '|' || (meta->>'rank_visibility') || '|' || (meta->>'rank_visibility_contract') || '|' ||
           (meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_contract') || '|' ||
           (meta->'rank_visibility_promotion'->'previous'->>'rank_visibility_blocker') || '|' ||
           (meta->'rank_visibility_promotion'->>'issue')
      FROM arena.sources WHERE slug = 'okx_web3_solana'")"
assert_equal "no other source row changes" "$PRE_OTHERS" "$(source_rows main)"
assert_equal "okx_web3_solana is isolated awaiting its first publication in every season" \
  "30D:okx_web3_solana:awaiting_first_publication 7D:okx_web3_solana:awaiting_first_publication 90D:okx_web3_solana:awaiting_first_publication" \
  "$(isolations main)"
assert_equal "each isolation has its 'isolated' event under the head's cohort" "3" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events AS event
    JOIN arena.public_ranked_leaderboard_serving_heads AS head
      ON head.season_id = event.season_id AND head.score_cohort_id = event.score_cohort_id
   WHERE event.filter_source = 'okx_web3_solana' AND event.action = 'isolated'")"
assert_equal "every season serves the same rows as before" "$BEFORE_SERVING" "$(serving_state main)"
assert_equal "both quarantine guards are gone" "" "$(guards main)"
psql_db main -q -c "BEGIN; INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, computed_at) VALUES ('7D', 'okx_web3_solana', 'x', now()); ROLLBACK;" >/dev/null
echo "ok: okx_web3_solana rank rows are accepted after the promotion"

# ── Rollback before the first publication restores everything exactly ──

psql_db rollback -q -f "$TARGET" >/dev/null
psql_db rollback -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores okx_web3_solana, the other sources, the guards, the isolation table and serving" \
  "$PRE_STATE" "$(state rollback)"
assert_equal "rollback restores the guard definitions byte for byte" "$PRE_GUARDS" "$(guards rollback)"
assert_equal "rollback restores the okx_web3_solana row byte for byte" "$PRE_OKX" "$(okx_row rollback)"
psql_db rollback -q -f "$TARGET" >/dev/null
assert_equal "the promotion applies again after a rollback" "serving" \
  "$(psql_db rollback -Atqc "SELECT serving_mode FROM arena.sources WHERE slug = 'okx_web3_solana'")"

# ── The next publication puts okx_web3_solana on the board ──

serving_seal main 7D 3
assert_equal "the 7D head now lists okx_web3_solana with the four other sources" \
  "{binance_futures,gmx,hyperliquid,kucoin_futures,okx_web3_solana}" "$(psql_db main -Atqc "
  SELECT expected_sources FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = '7D'")"
assert_equal "7D serves okx_web3_solana's rows next to the others; 30D/90D keep serving" \
  "30D:12|7D:15|90D:12" "$(serving_state main)"
assert_equal "7D serves 3 okx_web3_solana rows" "3" "$(psql_db main -Atqc "
  SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '7D' AND source = 'okx_web3_solana'")"
assert_equal "only the 7D isolation cleared" \
  "30D:okx_web3_solana:awaiting_first_publication 90D:okx_web3_solana:awaiting_first_publication" "$(isolations main)"

expect_failure main "rollback after okx_web3_solana was published" \
  "okx_web3_solana rollback refused: a sealed serving head already lists it" "$ROLLBACK"
expect_failure main "replay" "okx_web3_solana promotion requires the two OKX quarantine guards"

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
  "okx_web3_solana promotion: 90D board is not publishable"
refuse stale "a 30D board older than 48 hours" \
  "UPDATE arena.leaderboard_snapshots SET scraped_at = scraped_at - interval '3 days' WHERE id = 30;
   UPDATE arena.leaderboard_entries SET scraped_at = scraped_at - interval '3 days' WHERE snapshot_id = 30" \
  "okx_web3_solana promotion: 30D board is not publishable"
refuse failed_after "a failed crawl after the PASSED 7D board" \
  "INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
   VALUES (700, 30, 7, now() - interval '1 hour', 2, false)" \
  "okx_web3_solana promotion: 7D board is not publishable"
refuse untrusted "an untrusted 90D snapshot" \
  "UPDATE fixture.trust SET trust_bound = false WHERE snapshot_id = 90" \
  "okx_web3_solana promotion: 90D snapshot 90 has no attempt-bound trust evidence"
refuse rows_short "score rows missing for a 30D board entry" \
  "DELETE FROM fixture.score_rows WHERE season_id = '30D' AND trader = 'ow-5'" \
  "okx_web3_solana promotion: 30D has 4 score rows for 5 rank-limited board entries"
refuse row_stale "a 7D score row older than 48 hours" \
  "UPDATE fixture.score_rows SET as_of = now() - interval '3 days' WHERE season_id = '7D' AND trader = 'ow-1'" \
  "okx_web3_solana promotion: 7D has 1 score rows the publisher would refuse"
refuse alias "okx_web3_solana under a legacy_platform alias" \
  "UPDATE arena.sources SET meta = meta || '{\"legacy_platform\": \"okx_web3\"}' WHERE slug = 'okx_web3_solana'" \
  "okx_web3_solana promotion source drift: okx_web3_solana"
refuse exhaustion "no live-board exhaustion registration" \
  "DELETE FROM arena.leaderboard_exhaustion_contracts WHERE source_id = 30" \
  "okx_web3_solana promotion source drift: okx_web3_solana"
refuse guards "a missing quarantine guard" \
  "ALTER TABLE public.leaderboard_ranks DROP CONSTRAINT leaderboard_ranks_block_unverified_okx_web3_solana" \
  "okx_web3_solana promotion requires the two OKX quarantine guards"

# A 7D head whose gmx and kucoin_futures witnesses are 3 days old serves at the
# isolation bound (2 of 4 not current); isolating okx_web3_solana too would cross it.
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
  "okx_web3_solana promotion would stop serving season(s): 7D"
assert_equal "refused bound case leaves everything as it was" "$BOUND_BEFORE" "$(state bound)"

echo "PASS: okx_web3_solana rank promotion (20261204192852) and rollback"
