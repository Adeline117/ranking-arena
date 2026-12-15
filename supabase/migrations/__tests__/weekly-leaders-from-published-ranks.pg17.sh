#!/usr/bin/env bash

# Isolated PostgreSQL 17 proof for 20261214213117: arena_weekly_leaders pools
# the published 7D leaderboard instead of raw snapshot rows. Checks the
# preflight pin, the JSON contract, source mapping and exclusions, limit
# bounds, refusal on replay, and the verbatim rollback. Stub relations only;
# this cluster never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261214213117_weekly_leaders_from_published_ranks.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261214213117_weekly_leaders_from_published_ranks.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
OLD_SHA='72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8'
NEW_SHA='843396659c7577bd08cb23ca3ff3e0c1dc34c25d99397c8d556e54d573270fbf'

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

TMP_ROOT="$(mktemp -d /tmp/weekly-leaders-published-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((52000 + ($$ % 3000)))}"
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
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
}

body_sha() {
  psql_db -Atqc "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc
    WHERE oid = 'public.arena_weekly_leaders(integer)'::regprocedure"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA arena;
CREATE TABLE arena.exchanges (id smallint PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY, slug text NOT NULL UNIQUE, exchange_id smallint NOT NULL,
  adapter_slug text, status text NOT NULL, serving_mode text NOT NULL,
  product_type text, currency text, timeframes_derived integer[] NOT NULL DEFAULT '{}',
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigserial PRIMARY KEY, source_id smallint NOT NULL, exchange_trader_id text NOT NULL,
  nickname text, trader_kind text NOT NULL DEFAULT 'human',
  avatar_url_mirror text, avatar_url_origin text,
  UNIQUE (source_id, exchange_trader_id)
);
-- Published 7D leaderboard stand-in (a view in production).
CREATE TABLE public.public_ranked_leaderboard (
  season_id text, source text, source_trader_id text, handle text, avatar_url text,
  trader_type text, roi numeric, pnl numeric, pnl_currency text, win_rate numeric,
  computed_at timestamptz, arena_score numeric
);

INSERT INTO arena.exchanges VALUES (1, 'binance', 'Binance'), (3, 'bitget', 'Bitget'), (9, 'xt', 'XT'), (17, 'bitmart', 'BitMart');
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, status, serving_mode, product_type, currency, timeframes_derived, meta) VALUES
  (1, 'binance_futures', 1, 'binance', 'active', 'serving', 'futures', 'USDT', '{}', '{}'),
  (2, 'xt_futures', 9, 'xt', 'active', 'serving', 'futures', 'USDT', '{7}', '{"legacy_platform":"xt"}'),
  (3, 'bitget_bots_futures', 3, 'bitget_bots', 'active', 'serving', 'futures', 'USDT', '{}', '{}'),
  (4, 'xt_spot', 9, 'xt', 'inactive', 'serving', 'spot', 'USDT', '{}', '{"legacy_platform":"xt_spot"}'),
  (5, 'bitmart_futures', 17, 'bitmart', 'active', 'serving', 'futures', 'USDT', '{}',
     '{"weekly_arena_surface": true, "weekly_arena_latest": {"week": 50}}');
INSERT INTO arena.traders (source_id, exchange_trader_id, nickname, trader_kind, avatar_url_mirror, avatar_url_origin) VALUES
  (1, 'b1', 'Alice', 'human', 'https://m/b1', 'https://o/b1'),
  (2, 'x1', NULL, 'bot', NULL, NULL);
INSERT INTO public.public_ranked_leaderboard VALUES
  ('7D', 'binance_futures', 'b1', 'alice-handle', NULL, NULL, 500, 1000, 'USDT', 60, '2026-12-15 04:00Z', 80),
  ('7D', 'xt', 'x1', 'xt-handle', 'https://h/x1', 'bot', 900, NULL, NULL, NULL, '2026-12-15 04:00Z', 70),
  ('7D', 'xt', 'x2', 'tie-a', NULL, NULL, 100, 5, NULL, 40, '2026-12-15 04:00Z', 50),
  ('7D', 'binance_futures', 'b2', 'tie-b', NULL, NULL, 100, 5, 'USDT', 40, '2026-12-15 04:00Z', 60),
  ('7D', 'binance_futures', 'nullroi', 'n', NULL, NULL, NULL, 5, 'USDT', 40, '2026-12-15 04:00Z', 99),
  ('30D', 'binance_futures', 'b30', 'other-season', NULL, NULL, 99999, 5, 'USDT', 40, '2026-12-15 04:00Z', 99),
  ('7D', 'xt_spot', 's1', 'inactive-source', NULL, NULL, 99999, 5, 'USDT', 40, '2026-12-15 04:00Z', 99);
SQL

# The restored body reads raw relations that are not stubbed here; the
# rollback runs with body checking off (production has them).
# The production body before this migration, installed verbatim (its raw
# relations are not stubbed, so body checking is off for this one CREATE).
{
  echo "SET check_function_bodies = off;"
  sed -n '/^CREATE OR REPLACE FUNCTION public.arena_weekly_leaders/,/^\$function\$;$/p' "$ROLLBACK"
} | psql_db -q >/dev/null
assert_equal "pre-migration body is the pinned production body" "$OLD_SHA" "$(body_sha)"

psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "migration installs the reviewed body" "$NEW_SHA" "$(body_sha)"

rows() {
  psql_db -Atqc "SELECT string_agg(
      concat_ws('|', r->>'source', r->>'exchangeTraderId', r->>'roi', r->>'nickname', r->>'traderKind',
        coalesce(r->'pnl'->>'currency', '-'), coalesce(r->>'sourceRank', '-'), r->>'derived',
        coalesce(r->>'avatarOriginUrl', '-'), r->>'exchangeName'),
      ';' ORDER BY ord)
    FROM jsonb_array_elements(public.arena_weekly_leaders($1)->'rows') WITH ORDINALITY AS t(r, ord)"
}

assert_equal "published 7D pool, ROI order, tie by score, mapping and fallbacks" \
  "xt_futures|x1|900|xt-handle|bot|-|-|true|https://h/x1|XT;binance_futures|b1|500|Alice|human|USDT|-|false|https://o/b1|Binance;binance_futures|b2|100|tie-b|human|USDT|-|false|-|Binance;xt_futures|x2|100|tie-a|human|USDT|-|true|-|XT" \
  "$(rows 25)"
assert_equal "limit 2" "xt_futures|x1;binance_futures|b1" "$(psql_db -Atqc "
  SELECT string_agg(concat_ws('|', r->>'source', r->>'exchangeTraderId'), ';' ORDER BY ord)
  FROM jsonb_array_elements(public.arena_weekly_leaders(2)->'rows') WITH ORDINALITY AS t(r, ord)")"
assert_equal "limit below 1 is clamped to 1" "1" "$(psql_db -Atqc "
  SELECT jsonb_array_length(public.arena_weekly_leaders(0)->'rows')")"
assert_equal "null limit means 25" "4" "$(psql_db -Atqc "
  SELECT jsonb_array_length(public.arena_weekly_leaders(NULL)->'rows')")"
assert_equal "xt pnl uses the source currency when the row has none" "USDT" "$(psql_db -Atqc "
  SELECT r->'pnl'->>'currency' FROM jsonb_array_elements(public.arena_weekly_leaders(25)->'rows') r
  WHERE r->>'exchangeTraderId' = 'x2'")"
assert_equal "nonLegacyCount excludes bots and inactive sources" "3" "$(psql_db -Atqc "
  SELECT public.arena_weekly_leaders(25)->>'nonLegacyCount'")"
assert_equal "bitmart weekly passthrough" '{"week": 50}' "$(psql_db -Atqc "
  SELECT public.arena_weekly_leaders(25)->>'bitmartWeekly'")"
assert_equal "anon may execute" "t" "$(psql_db -Atqc "
  SELECT has_function_privilege('anon', 'public.arena_weekly_leaders(integer)', 'EXECUTE')")"
assert_equal "PUBLIC may not execute" "f" "$(psql_db -Atqc "
  SELECT bool_or(acl.grantee = 0) FROM pg_proc, aclexplode(proacl) AS acl
  WHERE oid = 'public.arena_weekly_leaders(integer)'::regprocedure")"

# Once a bot-source row is published (the bot publication migration), the
# pool shows it like any other published row; raw-only rows never appear.
psql_db -qc "INSERT INTO public.public_ranked_leaderboard VALUES
  ('7D', 'bitget_bots_futures', 'bot1', 'grid-bot', NULL, 'bot', 950, 5, 'USDT', 40, '2026-12-15 04:00Z', 90)" >/dev/null
assert_equal "a published bot-source row is pooled" "bitget_bots_futures|bot1|Bitget" "$(psql_db -Atqc "
  SELECT concat_ws('|', r->>'source', r->>'exchangeTraderId', r->>'exchangeName')
  FROM jsonb_array_elements(public.arena_weekly_leaders(1)->'rows') r")"

if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse to run over its own body" >&2
  exit 1
fi
assert_equal "refused replay leaves the body" "$NEW_SHA" "$(body_sha)"

PGOPTIONS="-c check_function_bodies=off" psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "rollback restores the production body verbatim" "$OLD_SHA" "$(body_sha)"
PGOPTIONS="-c check_function_bodies=off" psql_db -q -f "$ROLLBACK" >/dev/null
assert_equal "second rollback keeps it" "$OLD_SHA" "$(body_sha)"
psql_db -q -f "$MIGRATION" >/dev/null
assert_equal "re-apply after rollback" "$NEW_SHA" "$(body_sha)"

psql_db -qc "CREATE OR REPLACE FUNCTION public.arena_weekly_leaders(p_limit integer DEFAULT 25)
  RETURNS jsonb LANGUAGE sql STABLE AS \$\$ SELECT '{}'::jsonb \$\$" >/dev/null
if PGOPTIONS="-c check_function_bodies=off" psql_db -q -f "$ROLLBACK" >/dev/null 2>&1; then
  echo "rollback must refuse an unknown body" >&2
  exit 1
fi
if psql_db -q -f "$MIGRATION" >/dev/null 2>&1; then
  echo "migration must refuse an unknown body" >&2
  exit 1
fi

echo 'weekly leaders from published ranks PostgreSQL 17 proof passed'
