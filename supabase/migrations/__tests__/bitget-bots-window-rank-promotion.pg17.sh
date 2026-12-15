#!/usr/bin/env bash
# PG17 proof for 20261214205040 (release bitget_bots_futures and
# bitget_bots_spot into the public ranking for 7D and 30D only, #1137) and
# its rollback.
#
# Real code under test, taken verbatim from the migrations: the seven
# functions the file replaces, each from the LATEST other migration that
# defines it (looked up at run time, so a later redefinition makes this proof
# fail on the body digest, as the migration would) - the score rows function,
# the score bundle segment function, the expected set, the count-gate pending
# reader and the weekly / first-screen / exchange readers - plus the serving
# seasons reader and public view (lib/serving-read-side.sh) and the rank guard
# exactly as 20261115013558 builds it. The score rows run for real over bot
# boards shaped like production's: a native 30D board with NULL headlines
# whose values are profile-attested trader_stats, and a derived 7D board
# whose headlines are proven by entry evidence. Stand-in: the trust rule (a
# fixture table; it has its own proof).
#
# The three reader functions and the count-gate pending reader read tables
# this fixture does not build, so every session runs with
# check_function_bodies off; they are replaced and compared as text, never
# called. Everything the migration itself calls runs for real.
#
#   + preflight passes: both sources are isolated (awaiting_first_publication)
#     in 7D and 30D and in no other season, every season serves the same rows
#     as before, no source row changes, the rank guard accepts a 7D / 30D bot
#     row and refuses a 90D one
#   + each rewritten function differs from its reviewed body only by the
#     exclusion lines, replaced by one release line each
#   + the next publication of 7D clears the isolation, lists both sources in
#     its head and serves their rows; a 90D publication never lists them
#   + rollback before that publication restores every function byte for byte,
#     the guard and the isolation table; after it, the rollback refuses
#   + a later crawl held by the count gate with a population proof (the spot
#     board's normal state) does not refuse
#   - refused, with nothing written: a board without a PASSED snapshot, a
#     stale board, an unproven failed crawl after the PASSED one, an untrusted
#     snapshot, score rows that do not match the board, a board whose rows
#     carry no attested values, source drift, a missing profile capture
#     contract, a missing guard, a function whose body is not the reviewed
#     one, a replay, and a promotion that would push a season over the
#     isolation bound

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
TARGET_NAME="20261214205040_promote_bitget_bots_window_rank_serving"
TARGET="$MIGRATIONS/$TARGET_NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$TARGET_NAME.rollback.sql"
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

TMP_ROOT="$(mktemp -d /tmp/bitget-bots-rank-promotion-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((49000 + ($$ % 5000)))}"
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
  PGOPTIONS='-c client_min_messages=warning -c check_function_bodies=off' \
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

# The migration whose definition of $1 production holds: the latest other
# migration that defines it, except for the two readers the launch list
# redefined AFTER 20261115013558 (it applies 20261113012028 and
# 20261114101605 later than their timestamps suggest; production prosrc md5,
# 2026-12-15).
latest_definition_of() {
  local found
  case "$1" in
    public.arena_weekly_leaders)
      found="$MIGRATIONS/20261113012028_public_snapshot_readers_sealed_freshness.sql" ;;
    public.arena_first_screen)
      found="$MIGRATIONS/20261114101605_first_screen_core_modules_sealed_only.sql" ;;
    *)
      found="$(grep -l "^CREATE OR REPLACE FUNCTION $1(" "$MIGRATIONS"/*.sql \
        | grep -v "/$TARGET_NAME.sql$" | sort | tail -1)" ;;
  esac
  if [[ -z "$found" || ! -f "$found" ]]; then
    echo "no migration defines $1" >&2
    exit 1
  fi
  echo "$found"
}
real_function() {
  serving_statement_of "$(latest_definition_of "$1")" \
    "CREATE OR REPLACE FUNCTION $1(" '$function$;'
}

REWRITTEN_SIGNATURES=(
  'arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)'
  'public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)'
  'arena.freshness_expected_sources_internal(boolean)'
  'public.arena_count_gate_pending_windows()'
  'public.arena_weekly_leaders(integer)'
  'public.arena_first_screen(text,text)'
  'public.arena_exchange_rankings(integer)'
)

"$PG_BIN/initdb" -D "$DATA_DIR" --auth-local=trust --auth-host=trust \
  --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" -w start >/dev/null

# Base tables in the columns the readers use. The two bot sources are as
# production holds them after 20261212213409 and 20261204201842.
psql_db postgres -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE postgres NOLOGIN SUPERUSER;
CREATE SCHEMA arena;
CREATE SCHEMA fixture;

CREATE TABLE arena.exchanges (id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture'), (2, 'bitget', 'Bitget');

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
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, status, serving_mode, page_size, expected_count) VALUES
  (1, 'binance_futures', 1, 'binance', 'futures', 'active', 'serving', 20, 3000),
  (2, 'hyperliquid', 1, 'hyperliquid', 'onchain', 'active', 'serving', 100, 3000),
  (3, 'gmx', 1, 'gmx', 'onchain', 'active', 'serving', 20, 60),
  (4, 'kucoin_futures', 1, 'kucoin', 'futures', 'active', 'serving', 12, 300);
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, trader_kind_scope, status, serving_mode,
                           meta, timeframes_native, timeframes_derived, page_size, expected_count) VALUES
  (10, 'bitget_bots_futures', 2, 'bitget_bots', 'futures', 'bot', 'active', 'serving',
   '{"boards": ["futures_grid", "futures_martingale"]}', '{30}', '{7}', 20, 200),
  (11, 'bitget_bots_spot', 2, 'bitget_bots', 'spot', 'bot', 'active', 'serving',
   '{"boards": ["spot_grid", "spot_martingale"]}', '{30}', '{7}', 20, 130);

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

-- 20261116215328 columns the preflight reads; rows as 20261204201842 writes.
CREATE TABLE arena.profile_capture_contracts (
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  capture_contract text NOT NULL,
  contract_sha256 text NOT NULL,
  timeframes smallint[] NOT NULL,
  attestable_metrics text[] NOT NULL,
  PRIMARY KEY (source_id, capture_contract)
);
INSERT INTO arena.profile_capture_contracts VALUES
  (10, 'bitget_bots_futures-profile-capture@1', repeat('a', 64), '{7,30}', '{roi,pnl}'),
  (11, 'bitget_bots_spot-profile-capture@1', repeat('b', 64), '{7,30}', '{roi,pnl}');

-- The relations the bundle and the score rows read, in the columns they use.
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL, scraped_at timestamptz NOT NULL,
  actual_count int NOT NULL, count_check_passed boolean NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}',
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int, headline_roi numeric, headline_pnl numeric, headline_win_rate numeric,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE INDEX ON arena.leaderboard_entries (snapshot_id, rank);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY, source_id int NOT NULL, exchange_trader_id text NOT NULL,
  trader_kind text, nickname text, avatar_url_mirror text, avatar_url_origin text
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL, timeframe smallint NOT NULL,
  roi numeric, pnl numeric, win_rate numeric, mdd numeric, sharpe numeric,
  copier_count int, total_positions int, extras jsonb NOT NULL DEFAULT '{}',
  evidence_raw_object_id bigint, evidence_source_run_id text,
  evidence_metrics text[], profile_evidence_metrics text[],
  profile_evidence_attempt_seq bigint,
  PRIMARY KEY (trader_id, timeframe)
);
CREATE TABLE arena.leaderboard_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL
);
CREATE TABLE arena.leaderboard_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, terminal_state text NOT NULL, source_run_id text,
  source_payload_raw_object_id bigint
);
CREATE TABLE arena.profile_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id int NOT NULL, trader_id bigint NOT NULL,
  timeframe smallint NOT NULL, recorded_started_at timestamptz NOT NULL
);
CREATE TABLE arena.profile_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, terminal_state text NOT NULL,
  attested_metrics text[] NOT NULL DEFAULT '{}', manifest jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.derived_leaderboard_evidence (snapshot_id bigint PRIMARY KEY);
CREATE TABLE arena.derived_leaderboard_entry_evidence (
  snapshot_id bigint NOT NULL, trader_id bigint NOT NULL, metrics text[] NOT NULL,
  profile_attempt_seq bigint NOT NULL
);
CREATE TABLE public.leaderboard_count_cache (
  season_id text NOT NULL, source text NOT NULL, total_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (season_id, source)
);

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

-- Each bot source, as production holds its boards (#719): six bots (trader
-- id = source id * 1000 + n); bot 6 has no window figures (about 5% of bots).
--   native 30D (snapshot id = source id * 100 + 30): RAW and a complete
--     acquisition run, every entry headline NULL (the entry guard), the 30D
--     roi / pnl in trader_stats attested by a complete, fresh profile capture;
--   derived 7D (source id * 100 + 7): no RAW, roi / pnl headlines proven by
--     entry evidence citing a complete, fresh 7D profile capture.
INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind, nickname)
SELECT source_row.id * 1000 + bot.n, source_row.id, 'bot-' || bot.n, 'bot', 'bot ' || bot.n
  FROM arena.sources AS source_row CROSS JOIN generate_series(1, 6) AS bot(n)
 WHERE source_row.adapter_slug = 'bitget_bots';

INSERT INTO arena.leaderboard_snapshots
  (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived, raw_object_id)
SELECT source_row.id * 100 + window_days, source_row.id, window_days,
       date_trunc('second', now()) - interval '2 hours', 6, true,
       window_days = 7,
       CASE WHEN window_days = 30 THEN 9000000 + source_row.id * 100 + 30 END
  FROM arena.sources AS source_row
 CROSS JOIN unnest(ARRAY[7, 30]) AS window_days
 WHERE source_row.adapter_slug = 'bitget_bots';
INSERT INTO arena.leaderboard_entries (scraped_at, snapshot_id, trader_id, rank, headline_roi, headline_pnl)
SELECT snapshot.scraped_at, snapshot.id, snapshot.source_id * 1000 + bot.n, bot.n,
       CASE WHEN snapshot.is_derived THEN bot.n * 1.5 END,
       CASE WHEN snapshot.is_derived THEN bot.n * 10 END
  FROM arena.leaderboard_snapshots AS snapshot
 CROSS JOIN generate_series(1, 6) AS bot(n);
INSERT INTO fixture.trust SELECT id, true FROM arena.leaderboard_snapshots;

INSERT INTO arena.leaderboard_acquisition_attempts
SELECT snapshot.id, snapshot.source_id, snapshot.timeframe
  FROM arena.leaderboard_snapshots AS snapshot WHERE NOT snapshot.is_derived;
INSERT INTO arena.leaderboard_acquisition_outcomes
SELECT snapshot.id, 'complete', 'run-' || snapshot.id, snapshot.raw_object_id
  FROM arena.leaderboard_snapshots AS snapshot WHERE NOT snapshot.is_derived;

-- Profile captures three hours ago (attempt_seq = trader id * 100 + window).
INSERT INTO arena.profile_acquisition_attempts
SELECT trader.id * 100 + window_days, trader.source_id, trader.id, window_days,
       date_trunc('second', now()) - interval '3 hours'
  FROM arena.traders AS trader CROSS JOIN unnest(ARRAY[7, 30]) AS window_days
 WHERE trader.id % 1000 < 6;
INSERT INTO arena.profile_acquisition_outcomes
SELECT attempt.attempt_seq, 'complete', '{roi,pnl}',
       jsonb_build_object('metrics', jsonb_build_object(
         'roi', jsonb_build_object('value', (attempt.trader_id % 1000) * 1.5),
         'pnl', jsonb_build_object('value', (attempt.trader_id % 1000) * 10)))
  FROM arena.profile_acquisition_attempts AS attempt;
INSERT INTO arena.trader_stats
  (trader_id, timeframe, roi, pnl, profile_evidence_metrics, profile_evidence_attempt_seq)
SELECT trader.id, 30, (trader.id % 1000) * 2.5, (trader.id % 1000) * 20, '{roi,pnl}', trader.id * 100 + 30
  FROM arena.traders AS trader WHERE trader.id % 1000 < 6;
INSERT INTO arena.derived_leaderboard_evidence
SELECT id FROM arena.leaderboard_snapshots WHERE is_derived;
INSERT INTO arena.derived_leaderboard_entry_evidence
SELECT snapshot.id, trader.id, '{roi,pnl}', trader.id * 100 + 7
  FROM arena.leaderboard_snapshots AS snapshot
  JOIN arena.traders AS trader ON trader.source_id = snapshot.source_id
 WHERE snapshot.is_derived AND trader.id % 1000 < 6;

-- The spot board's normal state: a later crawl held by the count gate, with
-- a population proof (its reported total moved by more than the tolerance).
INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed, meta)
VALUES (119930, 11, 30, now() - interval '30 minutes', 4, false,
        '{"count_population_proof": "reported_population_verified"}');
SQL

serving_read_side_install postgres

{
  echo 'SET search_path = pg_catalog, pg_temp;'
  real_function arena.publication_score_rows_segment_json
  real_function public.arena_score_inputs_publish_bundle_segment_json
  real_function public.arena_count_gate_pending_windows
  real_function public.arena_weekly_leaders
  real_function public.arena_first_screen
  real_function public.arena_exchange_rankings
  # The rank guard exactly as 20261115013558 builds it.
  serving_statement_of "$MIGRATIONS/20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql" \
    '  ADD CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority' \
    '  ) NOT VALID;' | sed '1s/^/ALTER TABLE public.leaderboard_ranks\n/'
  echo 'ALTER TABLE public.leaderboard_ranks'
  echo '  VALIDATE CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority;'
  echo "COMMENT ON CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority"
  echo "  ON public.leaderboard_ranks IS"
  echo "  'Blocks Bitget inception-cumulative bot metrics from public timeframe ranks until an explicit promotion migration.';"
} >"$TMP_ROOT/real.sql"
psql_db postgres -q -f "$TMP_ROOT/real.sql" >/dev/null
assert_equal "the quarantine rank guard is installed" \
  "CHECK ((source <> ALL (ARRAY['bitget_bots_futures'::text, 'bitget_bots_spot'::text])))" \
  "$(psql_db postgres -Atqc "
    SELECT pg_get_constraintdef(oid) FROM pg_constraint
     WHERE conname = 'leaderboard_ranks_block_cumulative_bitget_bot_authority'")"
assert_equal "before: no bot source is declared in any season" "0" "$(psql_db postgres -Atqc "
  SELECT count(*) FROM arena.freshness_expected_sources_internal(true)
   WHERE filter_source LIKE 'bitget_bots%'")"

# Every season serves its four sources (3 rows each), the bots outside.
for season in 7D 30D 90D; do
  serving_seal postgres "$season" 3
done
BEFORE_SERVING="$(serving_state postgres)"
assert_equal "before: every season serves its four sources" "30D:12|7D:12|90D:12" "$BEFORE_SERVING"

for db in main rollback guard no_passed stale failed_after untrusted rows_short no_values \
          drift no_profile no_guard body bound; do
  "$PG_BIN/createdb" -h "$SOCKET_DIR" -p "$PORT" -T postgres "$db"
done

source_rows() {
  psql_db "$1" -Atqc "
    SELECT md5(string_agg(source_row::text, '|' ORDER BY source_row.id)) FROM arena.sources AS source_row"
}
guards() {
  psql_db "$1" -Atqc "
    SELECT string_agg(conrelid::regclass || '.' || conname || '=' || pg_get_constraintdef(oid) || ':' || convalidated
                      || ':' || COALESCE(obj_description(oid, 'pg_constraint'), ''),
                      ' | ' ORDER BY conrelid::regclass::text, conname)
      FROM pg_constraint WHERE conname LIKE '%bitget_bot%'"
}
isolations() {
  psql_db "$1" -Atqc "
    SELECT COALESCE(string_agg(season_id || ':' || filter_source || ':' || array_to_string(reasons, ','),
                               ' ' ORDER BY season_id, filter_source), '')
      FROM arena.leaderboard_publication_source_isolations"
}
function_bodies() {
  local signature list=''
  for signature in "${REWRITTEN_SIGNATURES[@]}"; do
    list+="${list:+,}'$signature'"
  done
  psql_db "$1" -Atqc "
    SELECT string_agg(function_row.oid::regprocedure || '=' || md5(pg_get_functiondef(function_row.oid))
                      || ':' || function_row.proowner::regrole || ':' || COALESCE(function_row.proacl::text, ''),
                      ' ' ORDER BY function_row.oid::regprocedure::text)
      FROM pg_proc AS function_row
     WHERE function_row.oid = ANY (ARRAY[$list]::regprocedure[])"
}
state() {
  echo "$(source_rows "$1")#$(guards "$1")#$(isolations "$1")#$(function_bodies "$1")#$(serving_state "$1")"
}

PRE_SOURCES="$(source_rows main)"
PRE_GUARDS="$(guards main)"
PRE_BODIES="$(function_bodies main)"
PRE_STATE="$(state main)"

# ── Preflight passes ──

psql_db main -q -f "$TARGET" >/dev/null
assert_equal "no source row changes" "$PRE_SOURCES" "$(source_rows main)"
assert_equal "both sources are isolated awaiting their first publication in 7D and 30D, and nowhere else" \
  "30D:bitget_bots_futures:awaiting_first_publication 30D:bitget_bots_spot:awaiting_first_publication 7D:bitget_bots_futures:awaiting_first_publication 7D:bitget_bots_spot:awaiting_first_publication" \
  "$(isolations main)"
assert_equal "each isolation has its 'isolated' event under the head's cohort" "4" "$(psql_db main -Atqc "
  SELECT count(*) FROM arena.leaderboard_publication_source_isolation_events AS event
    JOIN arena.public_ranked_leaderboard_serving_heads AS head
      ON head.season_id = event.season_id AND head.score_cohort_id = event.score_cohort_id
   WHERE event.filter_source LIKE 'bitget_bots%' AND event.action = 'isolated'")"
assert_equal "every season serves the same rows as before" "$BEFORE_SERVING" "$(serving_state main)"
assert_equal "the rank guard refuses the two sources outside 7D and 30D" \
  "leaderboard_ranks.leaderboard_ranks_block_bitget_bot_outside_windows=CHECK (((source <> ALL (ARRAY['bitget_bots_futures'::text, 'bitget_bots_spot'::text])) OR (season_id = ANY (ARRAY['7D'::text, '30D'::text])))):true:Bitget bots rank on the exchange's own 7D and 30D window figures only (20261214205040, #719); the figure labelled 90 is cumulative since creation, so no other season may carry a bot rank row." \
  "$(guards main)"
bot_rows() {
  psql_db main -Atq <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT (bundle->'physicalBoards'->0->>'registry_slug') || '|' || (
         SELECT string_agg((score.value->>'trader_key') || ':' || (score.value->>'trader_kind') || ':'
                           || COALESCE(score.value->>'roi_pct', '-') || ':' || COALESCE(score.value->>'pnl_usd', '-'),
                           ' ' ORDER BY (score.value->>'board_rank')::int)
           FROM jsonb_array_elements(bundle->'scoreRows') AS score(value))
  FROM public.arena_score_inputs_publish_bundle_segment_json(
         '$1', 1000, 48, ARRAY['bitget_bots_spot'], NULL, NULL, NULL) AS bundle;
COMMIT;
SQL
}
assert_equal "30D bot score rows carry the profile-attested trader_stats values (bot 6 has none)" \
  "bitget_bots_spot|bot-1:bot:2.5:20 bot-2:bot:5.0:40 bot-3:bot:7.5:60 bot-4:bot:10.0:80 bot-5:bot:12.5:100 bot-6:bot:-:-" \
  "$(bot_rows 30D)"
assert_equal "7D bot score rows carry the headlines their entry evidence proves (bot 6 has none)" \
  "bitget_bots_spot|bot-1:bot:1.5:10 bot-2:bot:3.0:20 bot-3:bot:4.5:30 bot-4:bot:6.0:40 bot-5:bot:7.5:50 bot-6:bot:-:-" \
  "$(bot_rows 7D)"
assert_equal "a 90D read has no bot board and no bot row" "" "$(bot_rows 90D)"

# The guard, on a copy (rank rows would change what the other cases compare).
psql_db guard -q -f "$TARGET" >/dev/null
for season in 7D 30D; do
  psql_db guard -q -c "INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, computed_at)
                       VALUES ('$season', 'bitget_bots_spot', 'x', now())" >/dev/null
done
echo "ok: a 7D and a 30D bot rank row are accepted"
for season in 90D overall; do
  for source in bitget_bots_futures bitget_bots_spot; do
    if psql_db guard -q -c "INSERT INTO public.leaderboard_ranks (season_id, source, source_trader_id, computed_at)
                            VALUES ('$season', '$source', 'x', now())" >/dev/null 2>&1; then
      echo "FAIL: a $season $source rank row was accepted" >&2
      exit 1
    fi
  done
done
echo "ok: 90D and any other season still refuse a bot rank row"
# The expected set leaves an isolated source out; without the isolation rows
# it shows what the registry now declares.
psql_db guard -q -c "DELETE FROM arena.leaderboard_publication_source_isolations"
assert_equal "the registry declares both sources in 7D and 30D only" \
  "bitget_bots_futures:30D bitget_bots_futures:7D bitget_bots_spot:30D bitget_bots_spot:7D" \
  "$(psql_db guard -Atqc "
    SELECT string_agg(DISTINCT filter_source || ':' || season_id, ' ' ORDER BY filter_source || ':' || season_id)
      FROM arena.freshness_expected_sources_internal(false) WHERE filter_source LIKE 'bitget_bots%'")"

# ── Each statement differs from the reviewed one only by the exclusion ──

EXCLUSION_LINE="^< +(-- bitget-bot-cumulative-(rank|public-reader)-quarantine@1|AND NOT \\(|[a-z_]+\\.slug = ANY \\(|ARRAY\\[|ARRAY\\['bitget_bots_futures', 'bitget_bots_spot'\\]::pg_catalog\\.text\\[\\]|'bitget_bots_futures',|'bitget_bots_spot'|\\]::pg_catalog\\.text\\[\\]|\\)|OR [a-z_]+\\.adapter_slug = 'bitget_bots')$"
EXPECTED_RELEASES=(1 1 1 1 2 1 2)
index=0
for signature in "${REWRITTEN_SIGNATURES[@]}"; do
  name="${signature%%(*}"
  releases="${EXPECTED_RELEASES[$index]}"
  index=$((index + 1))
  real_function "$name" >"$TMP_ROOT/reviewed.sql"
  serving_statement_of "$TARGET" "CREATE OR REPLACE FUNCTION $name(" '$function$;' >"$TMP_ROOT/released.sql"
  serving_statement_of "$ROLLBACK" "CREATE OR REPLACE FUNCTION $name(" '$function$;' >"$TMP_ROOT/restored.sql"
  if [[ ! -s "$TMP_ROOT/reviewed.sql" || ! -s "$TMP_ROOT/released.sql" ]]; then
    echo "FAIL: $name statements not extracted" >&2
    exit 1
  fi
  diff "$TMP_ROOT/reviewed.sql" "$TMP_ROOT/released.sql" >"$TMP_ROOT/diff.txt" || true
  added="$(grep -c '^> ' "$TMP_ROOT/diff.txt" || true)"
  added_other="$(grep '^> ' "$TMP_ROOT/diff.txt" | grep -cvE '^> +-- bitget-bot-window-rank-release@1$' || true)"
  removed="$(grep -c '^< ' "$TMP_ROOT/diff.txt" || true)"
  removed_other="$(grep '^< ' "$TMP_ROOT/diff.txt" | grep -cvE "$EXCLUSION_LINE" || true)"
  assert_equal "$name: $releases release line(s) added to the reviewed statement, nothing else" \
    "$releases|0" "$added|$added_other"
  if ((removed < releases * 6)); then
    echo "FAIL: $name lost only $removed lines" >&2
    exit 1
  fi
  assert_equal "$name: only exclusion lines removed" "0" "$removed_other"
  assert_equal "$name: no bot source named afterwards" "0" \
    "$(grep -c 'bitget_bots\|bitget-bot-cumulative' "$TMP_ROOT/released.sql" || true)"
  if ! cmp -s "$TMP_ROOT/reviewed.sql" "$TMP_ROOT/restored.sql"; then
    echo "FAIL: the rollback does not restate the reviewed $name byte for byte" >&2
    exit 1
  fi
  echo "ok: $name: the rollback restates the reviewed statement byte for byte"
done

# ── Rollback before the first publication restores everything exactly ──

psql_db rollback -q -f "$TARGET" >/dev/null
psql_db rollback -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the sources, the guard, the isolation table, the functions and serving" \
  "$PRE_STATE" "$(state rollback)"
assert_equal "rollback restores the guard definition and comment byte for byte" "$PRE_GUARDS" "$(guards rollback)"
assert_equal "rollback restores every function byte for byte" "$PRE_BODIES" "$(function_bodies rollback)"
psql_db rollback -q -f "$TARGET" >/dev/null
assert_equal "the promotion applies again after a rollback" "4" "$(psql_db rollback -Atqc "
  SELECT count(*) FROM arena.leaderboard_publication_source_isolations WHERE filter_source LIKE 'bitget_bots%'")"

# ── The next publication puts the bots on the 7D board; 90D never lists them ──

serving_seal main 7D 3
assert_equal "the 7D head now lists both bot sources with the four others" \
  "{binance_futures,bitget_bots_futures,bitget_bots_spot,gmx,hyperliquid,kucoin_futures}" "$(psql_db main -Atqc "
  SELECT expected_sources FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = '7D'")"
assert_equal "7D serves the bot rows next to the others; 30D/90D keep serving" \
  "30D:12|7D:18|90D:12" "$(serving_state main)"
assert_equal "only the 7D isolations cleared" \
  "30D:bitget_bots_futures:awaiting_first_publication 30D:bitget_bots_spot:awaiting_first_publication" \
  "$(isolations main)"
serving_seal main 90D 3
assert_equal "a new 90D publication lists no bot source" \
  "{binance_futures,gmx,hyperliquid,kucoin_futures}" "$(psql_db main -Atqc "
  SELECT expected_sources FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = '90D'")"

expect_failure main "rollback after the bots were published" \
  "bitget bot rollback refused: a sealed serving head already lists a bot source" "$ROLLBACK"
expect_failure main "replay" "bitget bot promotion requires the rank guard of 20261115013558"

# ── Refusals: nothing written ──

refuse() {
  local db="$1" label="$2" change="$3" expected="$4" before
  psql_db "$db" -q -c "$change"
  before="$(state "$db")"
  expect_failure "$db" "$label" "$expected"
  assert_equal "refused $label leaves everything as it was" "$before" "$(state "$db")"
}
refuse no_passed "a spot 7D board without a PASSED snapshot" \
  "UPDATE arena.leaderboard_snapshots SET count_check_passed = false WHERE id = 1107" \
  "bitget bot promotion: bitget_bots_spot 7D board is not publishable"
refuse stale "a futures 30D board older than 48 hours" \
  "UPDATE arena.leaderboard_snapshots SET scraped_at = scraped_at - interval '3 days' WHERE id = 1030;
   UPDATE arena.leaderboard_entries SET scraped_at = scraped_at - interval '3 days' WHERE snapshot_id = 1030" \
  "bitget bot promotion: bitget_bots_futures 30D board is not publishable"
refuse failed_after "an unproven failed crawl after the PASSED futures 7D board" \
  "INSERT INTO arena.leaderboard_snapshots (id, source_id, timeframe, scraped_at, actual_count, count_check_passed)
   VALUES (100799, 10, 7, now() - interval '1 hour', 2, false)" \
  "bitget bot promotion: bitget_bots_futures 7D board is not publishable"
refuse untrusted "an untrusted spot 30D snapshot" \
  "UPDATE fixture.trust SET trust_bound = false WHERE snapshot_id = 1130" \
  "bitget bot promotion: bitget_bots_spot 30D snapshot 1130 has no bound trust evidence"
refuse rows_short "a board entry without its trader row (no score row)" \
  "DELETE FROM arena.traders WHERE id = 10005" \
  "bitget bot promotion: bitget_bots_futures 7D has 5 score rows for 6 rank-limited board entries"
refuse no_values "a spot 7D board whose rows carry no proven values" \
  "DELETE FROM arena.derived_leaderboard_entry_evidence WHERE snapshot_id = 1107 AND trader_id <> 11001" \
  "bitget bot promotion: bitget_bots_spot 7D has only 1 of 6 score rows with an attested ROI and PnL"
refuse drift "a bot source without its derived 7D window" \
  "UPDATE arena.sources SET timeframes_derived = '{}' WHERE slug = 'bitget_bots_spot'" \
  "bitget bot promotion source drift: bitget_bots_spot"
refuse no_profile "a bot source without its profile capture contract" \
  "DELETE FROM arena.profile_capture_contracts WHERE source_id = 10" \
  "bitget bot promotion source drift: bitget_bots_futures"
refuse no_guard "a missing quarantine guard" \
  "ALTER TABLE public.leaderboard_ranks DROP CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority" \
  "bitget bot promotion requires the rank guard of 20261115013558"

# A function somebody redefined since the review (here: one comment added)
# stops the file before anything is replaced.
psql_db body -q <<'SQL'
DO $$
BEGIN
  EXECUTE replace(
    pg_get_functiondef('public.arena_first_screen(text,text)'::regprocedure),
    '-- bitget-bot-cumulative-public-reader-quarantine@1',
    '-- bitget-bot-cumulative-public-reader-quarantine@1 (redefined)');
END $$;
SQL
BODY_BEFORE="$(state body)"
expect_failure body "a function whose body is not the reviewed one" \
  "bitget bot promotion: function body is not the reviewed one: public.arena_first_screen(text,text) (found "
assert_equal "refused redefined function leaves everything as it was" "$BODY_BEFORE" "$(state body)"

# A 7D head whose gmx and kucoin_futures witnesses are 3 days old serves at
# the isolation bound; isolating the two bot sources too would cross it.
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
assert_equal "the aged 7D head still serves at the bound" "30D:12|7D:6|90D:12" "$(serving_state bound)"
BOUND_BEFORE="$(state bound)"
expect_failure bound "a promotion that would push 7D over the isolation bound" \
  "bitget bot promotion would stop serving season(s): 7D"
assert_equal "refused bound case leaves everything as it was" "$BOUND_BEFORE" "$(state bound)"

echo "PASS: bitget bots 7D/30D rank promotion (20261214205040) and rollback"
