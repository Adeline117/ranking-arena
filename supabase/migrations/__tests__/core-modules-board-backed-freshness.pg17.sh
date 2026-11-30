#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261129221307_core_modules_board_backed_freshness.sql
# (issue #657): public.arena_core_modules no longer drops a trader of the
# served sealed leaderboard because trader_stats.as_of is older than 48 hours.
#
# The sealed public leaderboard is the real one: the proof of 20261124114140
# (stale-source-hides-only-its-own-rows.pg17.sh) is sourced unmodified, so its
# whole proof runs first and leaves its cluster, the real
# public.public_ranked_leaderboard view chain and its helpers (psql_as, seal,
# statement_of, assert_equal) in this shell. arena.trader_stats is created
# verbatim from 20260610223901 plus the evidence columns of 20261116205144;
# public.arena_core_modules is installed verbatim from 20261114101605 with its
# owner and grants. arena.traders, arena.leaderboard_snapshots and
# arena.trader_series are stand-ins with the columns the function reads.
#
#   = a row whose as_of is inside 48 hours: byte-identical before and after
#     (on the board or not)
#   + as_of 100 days old, on the served sealed board, board evidence from a
#     passed board scraped 3 hours ago: NULL before; after, the evidence-listed
#     metrics, asOf = that board, board-written extras only, no series
#   + the same through a source served under its legacy_platform name
#   - still NULL: not on the sealed board; no board evidence; evidence board
#     older than 48 hours, failed its count check, of another source or of
#     another timeframe; a source whose sealed watermark is older than 48
#     hours (fresh board, not served); a season that is not sealed
#   = attributes, owner, grants; replay; any other body refused; rollback
# Isolated cluster on a private socket; never touches application data.

set -Eeuo pipefail

CORE_ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CORE_MIGRATIONS="$CORE_ROOT_DIR/supabase/migrations"
CORE_LIVE="$CORE_MIGRATIONS/20261114101605_first_screen_core_modules_sealed_only.sql"
CORE_STATS="$CORE_MIGRATIONS/20260610223901_arena_leaderboard_and_stats.sql"
CORE_MIGRATION="$CORE_MIGRATIONS/20261129221307_core_modules_board_backed_freshness.sql"
CORE_ROLLBACK="$CORE_ROOT_DIR/scripts/maintenance/rollbacks/20261129221307_core_modules_board_backed_freshness.rollback.sql"
LATEST_VIEW_PROOF="$CORE_MIGRATIONS/__tests__/stale-source-hides-only-its-own-rows.pg17.sh"

CORE_OLD_SHA='c06d21af6497cc952dc7072095ed76ee448a3ec351ee0514d164e1f8fb374fba'
CORE_NEW_SHA='c87a26f5bf9e03b4e2817d93b954acf7c92f6ff1d96844f5f6053f1b88e3f795'

# shellcheck source=/dev/null
source "$LATEST_VIEW_PROOF"

for helper in psql_as seal statement_of assert_equal; do
  if [[ "$(type -t "$helper")" != "function" ]]; then
    echo "core modules: $LATEST_VIEW_PROOF no longer defines $helper" >&2
    exit 1
  fi
done

CORE_SIGNATURE="'public.arena_core_modules(text,text,integer)'::regprocedure"
core_sha() {
  psql_as postgres -Atqc "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = $CORE_SIGNATURE"
}
core_attributes() {
  psql_as postgres -Atqc "
    SELECT concat_ws('|', pg_get_userbyid(p.proowner), l.lanname, p.provolatile, p.prosecdef,
             p.proisstrict, p.proconfig::text, p.proargnames::text, p.prorettype::regtype::text,
             p.proacl::text, pg_get_function_identity_arguments(p.oid))
      FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang WHERE p.oid = $CORE_SIGNATURE"
}
# What anon reads for source $1, trader $2, timeframe $3 (default 90).
core() {
  psql_as anon -Atqc "SELECT COALESCE(public.arena_core_modules('$1', '$2', ${3:-90})::text, 'null')"
}
# The same without asOf (a moving timestamp), for exact comparisons.
core_body() {
  psql_as anon -Atqc "SELECT COALESCE((public.arena_core_modules('$1', '$2', ${3:-90}) - 'asOf')::text, 'null')"
}

# 90D sealed: alpha (6 rows), beta, gamma and delta current; expired sealed 60
# hours ago (not served, inside the isolation bound: 1 of 5). 30D is not
# sealed for alpha.
seal 90D '[
  {"source":"alpha","age_hours":3,"rows":6},
  {"source":"beta","age_hours":5,"rows":1},
  {"source":"gamma","age_hours":4,"rows":1},
  {"source":"delta","age_hours":2,"rows":1},
  {"source":"expired","age_hours":60,"rows":1}
]'
seal 30D '[{"source":"beta","age_hours":5,"rows":1}]'
assert_equal "fixture: the sealed 90D board serves alpha, beta, gamma, delta and not the expired source" \
  "alpha:6,beta:1,delta:1,gamma:1" "$(served_rows 90D)"

{
  cat <<'SQL'
ALTER TABLE arena.sources ADD COLUMN adapter_slug text NOT NULL DEFAULT 'fixture';
CREATE TABLE arena.traders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id int NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  UNIQUE (source_id, exchange_trader_id)
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id int NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  raw_object_id bigint,
  count_check_passed boolean NOT NULL
);
CREATE TABLE arena.trader_series (
  trader_id bigint NOT NULL, timeframe smallint NOT NULL, metric text NOT NULL,
  ts timestamptz NOT NULL, value numeric
);
SQL
  statement_of "$CORE_STATS" 'CREATE TABLE arena.trader_stats (' ');'
  cat <<'SQL'
ALTER TABLE arena.trader_stats
  ADD COLUMN evidence_raw_object_id bigint,
  ADD COLUMN evidence_source_run_id text,
  ADD COLUMN evidence_metrics text[];
SQL
  # The production definition, owner and grants, verbatim from 20261114101605.
  statement_of "$CORE_LIVE" 'CREATE OR REPLACE FUNCTION public.arena_core_modules(' '$function$;'
  cat <<'SQL'
ALTER FUNCTION public.arena_core_modules(text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.arena_core_modules(text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_core_modules(text, text, integer)
  TO anon, authenticated, service_role;

-- A source served under its legacy_platform name ("delta").
INSERT INTO arena.sources (slug, exchange_id, product_type, status, serving_mode, meta)
VALUES ('delta_registry', 1, 'futures', 'active', 'serving', '{"legacy_platform":"delta"}');

INSERT INTO arena.traders (source_id, exchange_trader_id)
SELECT source.id, trader.name
  FROM (VALUES
    ('alpha', 'alpha-1'), ('alpha', 'alpha-2'), ('alpha', 'alpha-3'), ('alpha', 'alpha-4'),
    ('alpha', 'alpha-5'), ('alpha', 'alpha-6'), ('alpha', 'alpha-off'), ('alpha', 'alpha-off-fresh'),
    ('beta', 'beta-1'), ('delta_registry', 'delta-1'), ('expired', 'expired-1')
  ) AS trader(source, name)
  JOIN arena.sources AS source ON source.slug = trader.source;

-- Boards: 501 alpha 90D passed, 3 hours old; 502 alpha 90D passed, 60 hours
-- old; 503 alpha 90D failed its count check; 504 alpha 30D passed; 601 beta
-- 90D passed; 701 delta_registry 90D passed; 801 expired 90D passed, 1 hour.
INSERT INTO arena.leaderboard_snapshots
SELECT board.id, source.id, board.timeframe,
       pg_catalog.now() - pg_catalog.make_interval(hours => board.age_hours),
       board.id, board.passed
  FROM (VALUES
    (501, 'alpha', 90, 3, true), (502, 'alpha', 90, 60, true), (503, 'alpha', 90, 2, false),
    (504, 'alpha', 30, 3, true), (601, 'beta', 90, 5, true),
    (701, 'delta_registry', 90, 2, true), (801, 'expired', 90, 1, true)
  ) AS board(id, source, timeframe, age_hours, passed)
  JOIN arena.sources AS source ON source.slug = board.source;

-- Every stats row holds the same values: ROI and PnL the board re-sends,
-- and sharpe / aum / volume / a profile-only extras key an old profile crawl
-- left behind (which is what keeps as_of old).
INSERT INTO arena.trader_stats
  (trader_id, timeframe, as_of, currency, roi, pnl, sharpe, mdd, win_rate, aum, volume,
   extras, evidence_raw_object_id, evidence_source_run_id, evidence_metrics)
SELECT trader.id, row_spec.timeframe,
       pg_catalog.now() - pg_catalog.make_interval(hours => row_spec.as_of_age_hours),
       'USDT', 12.5, 3400, 1.7, 22, 61, 900000, 5000000,
       '{"merged_portfolio_count":2,"sortino":2.1,"calmar":0.9,"style":"scalper"}',
       row_spec.evidence_raw,
       CASE WHEN row_spec.evidence_raw IS NOT NULL THEN pg_catalog.repeat('a', 64) END,
       CASE WHEN row_spec.evidence_raw IS NOT NULL THEN ARRAY['roi', 'pnl', 'sortino'] END
  FROM (VALUES
    ('alpha-1', 90, 1, 501),            -- fresh, on the board
    ('alpha-2', 90, 2400, 501),         -- stale as_of, on the board, current board evidence
    ('alpha-2', 30, 2400, 504),         -- the same trader in a season that is not sealed
    ('alpha-3', 90, 2400, NULL),        -- on the board, no board evidence
    ('alpha-4', 90, 2400, 502),         -- evidence board 60 hours old
    ('alpha-5', 90, 2400, 503),         -- evidence board failed its count check
    ('alpha-6', 90, 2400, 601),         -- evidence is another source's board
    ('alpha-off', 90, 2400, 501),       -- current board evidence, not on the sealed board
    ('alpha-off-fresh', 90, 1, NULL),   -- fresh, not on the board (unchanged behaviour)
    ('beta-1', 90, 2400, 504),          -- evidence is a board of another source and timeframe
    ('delta-1', 90, 2400, 701),         -- served under the legacy_platform name
    ('expired-1', 90, 2400, 801)        -- fresh board, source's sealed watermark 60 hours old
  ) AS row_spec(name, timeframe, as_of_age_hours, evidence_raw)
  JOIN arena.traders AS trader ON trader.exchange_trader_id = row_spec.name;

INSERT INTO arena.trader_series
SELECT trader.id, 90, 'roi', pg_catalog.now() - interval '200 days', 4.2
  FROM arena.traders AS trader;
SQL
} >"$TMP_ROOT/core-fixture.sql"
psql_as postgres -q -f "$TMP_ROOT/core-fixture.sql" >/dev/null

assert_equal "fixture installs the 20261114101605 body the migration pins" "$CORE_OLD_SHA" "$(core_sha)"
CORE_OLD_ATTRS="$(core_attributes)"
CORE_FRESH_ON_BOARD="$(core alpha alpha-1)"
CORE_FRESH_OFF_BOARD="$(core alpha alpha-off-fresh)"
if [[ "$CORE_FRESH_ON_BOARD" != *'"sharpe": 1.7'* || "$CORE_FRESH_ON_BOARD" != *'"style": "scalper"'* \
      || "$CORE_FRESH_ON_BOARD" != *'"series": {"roi"'* ]]; then
  echo "fixture: a fresh row should carry every metric, extras and the series: $CORE_FRESH_ON_BOARD" >&2
  exit 1
fi

# ── before: the issue ──
assert_equal "before: a trader of the served sealed board with an old as_of reads NULL (#657)" \
  "null|null" "$(core alpha alpha-2)|$(core delta_registry delta-1)"

psql_as postgres -q -f "$CORE_MIGRATION" >/dev/null
assert_equal "migration installs the reviewed body" "$CORE_NEW_SHA" "$(core_sha)"
assert_equal "owner, language, volatility, SECURITY DEFINER, SET, arguments, return type and ACL are unchanged" \
  "$CORE_OLD_ATTRS" "$(core_attributes)"

# ── unchanged: fresh rows ──
assert_equal "a fresh row on the board is byte-identical" "$CORE_FRESH_ON_BOARD" "$(core alpha alpha-1)"
assert_equal "a fresh row off the board is byte-identical" "$CORE_FRESH_OFF_BOARD" "$(core alpha alpha-off-fresh)"

# ── positive: stale as_of, on the sealed board, current board evidence ──
CORE_BOARD_BACKED='{"stats": {"pnl": 3400, "roi": 12.5}, "extras": {"sortino": 2.1, "merged_portfolio_count": 2}, "series": {}, "currency": "USDT", "timeframe": 90}'
assert_equal "old as_of on the sealed board: evidence-listed metrics and board-written extras only" \
  "$CORE_BOARD_BACKED" "$(core_body alpha alpha-2)"
assert_equal "its asOf is the evidence board's scrape time, not the old as_of" "t" \
  "$(psql_as postgres -Atqc "
     SELECT (public.arena_core_modules('alpha', 'alpha-2', 90)->>'asOf')::timestamptz
            = (SELECT scraped_at FROM arena.leaderboard_snapshots WHERE id = 501)")"
assert_equal "the same through a source served under its legacy_platform name" \
  "$CORE_BOARD_BACKED" "$(core_body delta_registry delta-1)"

# ── negative ──
assert_equal "not on the sealed board (same board evidence): NULL" "null" "$(core alpha alpha-off)"
assert_equal "on the board without board evidence: NULL" "null" "$(core alpha alpha-3)"
assert_equal "evidence board older than 48 hours: NULL" "null" "$(core alpha alpha-4)"
assert_equal "evidence board failed its count check: NULL" "null" "$(core alpha alpha-5)"
assert_equal "evidence is another source's board: NULL" "null" "$(core alpha alpha-6)"
assert_equal "evidence is a board of another timeframe: NULL" "null" "$(core beta beta-1)"
assert_equal "a source whose sealed watermark is older than 48 hours: NULL" "null" "$(core expired expired-1)"
assert_equal "a season that is not sealed for the source: NULL" "null" "$(core alpha alpha-2 30)"
assert_equal "an unknown trader: NULL" "null" "$(core alpha nobody)"

# The sealed publication is the authority: once the source's watermark leaves
# the window (or the season is refused) the row is gone again.
assert_equal "after the source's sealed watermark expires the row is NULL again" "null" \
  "$(psql_as postgres -Atq <<'SQL' | tail -1
BEGIN;
UPDATE arena.public_ranked_leaderboard_serving_sources
   SET source_as_of = source_as_of - interval '50 hours' WHERE season_id = '90D' AND source = 'alpha';
UPDATE public.leaderboard_source_freshness
   SET source_as_of = source_as_of - interval '50 hours' WHERE season_id = '90D' AND source = 'alpha';
SELECT COALESCE(public.arena_core_modules('alpha', 'alpha-2', 90)::text, 'null');
ROLLBACK;
SQL
)"
assert_equal "outside that transaction the row is still served" "$CORE_BOARD_BACKED" "$(core_body alpha alpha-2)"

# ── replay; any other body refused ──
psql_as postgres -q -f "$CORE_MIGRATION" >/dev/null
assert_equal "a replay changes nothing" "$CORE_NEW_SHA|$CORE_OLD_ATTRS|$CORE_BOARD_BACKED" \
  "$(core_sha)|$(core_attributes)|$(core_body alpha alpha-2)"

# ── rollback ──
psql_as postgres -q -f "$CORE_ROLLBACK" >/dev/null
assert_equal "rollback restores the 20261114101605 body, attributes and results" \
  "$CORE_OLD_SHA|$CORE_OLD_ATTRS|null|$CORE_FRESH_ON_BOARD" \
  "$(core_sha)|$(core_attributes)|$(core alpha alpha-2)|$(core alpha alpha-1)"
psql_as postgres -q -f "$CORE_ROLLBACK" >/dev/null
assert_equal "a second rollback run is a no-op" "$CORE_OLD_SHA" "$(core_sha)"
psql_as postgres -q -f "$CORE_MIGRATION" >/dev/null
assert_equal "the migration applies again after a rollback" "$CORE_NEW_SHA|$CORE_BOARD_BACKED" \
  "$(core_sha)|$(core_body alpha alpha-2)"

psql_as postgres -q -c "
  CREATE OR REPLACE FUNCTION public.arena_core_modules(p_source text, p_trader text, p_timeframe integer)
  RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS \$function\$ SELECT '{}'::pg_catalog.jsonb \$function\$;"
CORE_TAMPERED_SHA="$(core_sha)"
if psql_as postgres -q -f "$CORE_MIGRATION" >/dev/null 2>"$TMP_ROOT/core-refused.err"; then
  echo "an unreviewed body was overwritten" >&2
  exit 1
fi
grep -q "is neither the 20261114101605 definition nor this migration's" "$TMP_ROOT/core-refused.err" \
  || { cat "$TMP_ROOT/core-refused.err" >&2; exit 1; }
if psql_as postgres -q -f "$CORE_ROLLBACK" >/dev/null 2>"$TMP_ROOT/core-refused.err"; then
  echo "the rollback overwrote an unreviewed body" >&2
  exit 1
fi
grep -q "is not the 20261129221307 definition" "$TMP_ROOT/core-refused.err" \
  || { cat "$TMP_ROOT/core-refused.err" >&2; exit 1; }
assert_equal "an unreviewed body is refused by the migration and the rollback and left in place" \
  "$CORE_TAMPERED_SHA" "$(core_sha)"

echo "core-modules-board-backed-freshness PG17 proof passed"
