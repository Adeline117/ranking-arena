#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261212213409 (bitget_bots derived 7D window, #1067).
# The reviewed predecessors are installed first, verbatim from their
# migrations: the source contract CHECK of 20261111134210 and the entry guard
# function and trigger of 20261115013558.
#
#   = before: timeframes_derived = {7} violates the source contract, and a
#     derived 7D entry is refused by the entry guard
#   + after: both sources hold timeframes_derived = {7}; {} is still valid,
#     {90}, {7,90} and {30} are not; a native set other than {30} is not
#   + the native 30D identity-only entry is accepted exactly as before, and a
#     30D entry with a headline is still refused
#   + a derived 7D entry with a roi or pnl headline and raw
#     {derived, derived_sort, stats_as_of, profile_attempt_seq} is accepted
#   - refused: derived 30D, derived 90D, native 7D, a derived 7D row with a
#     win rate, without any headline, with a RAW object on its snapshot, with
#     an extra or missing raw key, without its attempt, for a trader whose
#     bot identity is outside the canonical contract
#   = a human source's entries are not judged by the guard
#   = a replay changes nothing; a re-shaped source refuses the migration
# The migration is applied by a non-superuser owner. Isolated cluster on a
# private socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
CONTRACT_MIGRATION="$MIGRATIONS/20261111134210_bitget_bots_canonical_timeframe_partial_seed.sql"
GUARD_MIGRATION="$MIGRATIONS/20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql"
NEW_MIGRATION="$MIGRATIONS/20261212213409_bitget_bots_derived_7d_window.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql; do
  if [[ ! -x "$PG_BIN/$executable" ]]; then
    echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/bots-derived-7d-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((53000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    tail -40 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_as() {
  local role="$1"
  shift
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon NOSUPERUSER;
CREATE ROLE authenticated NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
SQL


ERROR_FILE="$TMP_ROOT/error.log"

# Prints the lines of $1 from the first line starting with $2 through the
# first later line equal to $3.
section_of() {
  FIRST="$2" LAST="$3" awk '
    !printing && index($0, ENVIRON["FIRST"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST"] { exit }
  ' "$1"
}

psql_as postgres -q <<'SQL'
CREATE SCHEMA arena;
CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  adapter_slug text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  serving_mode text NOT NULL DEFAULT 'serving',
  trader_kind_scope text NOT NULL,
  currency text NOT NULL DEFAULT 'USDT',
  product_type text NOT NULL,
  timeframes_native int[] NOT NULL,
  timeframes_derived int[] NOT NULL DEFAULT '{}',
  page_size int,
  pagination_kind text,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  trader_kind text NOT NULL,
  bot_strategy text,
  meta jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  is_derived boolean NOT NULL DEFAULT false,
  raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL,
  snapshot_id bigint NOT NULL,
  trader_id bigint NOT NULL,
  timeframe smallint NOT NULL,
  rank int NOT NULL,
  headline_roi numeric,
  headline_pnl numeric,
  headline_win_rate numeric,
  currency text NOT NULL DEFAULT 'USDT',
  raw jsonb
);
INSERT INTO arena.sources
  (id, slug, adapter_slug, trader_kind_scope, product_type, timeframes_native, page_size, pagination_kind, meta)
VALUES
  (3, 'bitget_futures', 'bitget', 'human', 'futures', '{7,30,90}', 20, 'numeric', '{}'),
  (4, 'bitget_bots_futures', 'bitget_bots', 'bot', 'futures', '{30}', 20, 'numeric',
   '{"boards": ["futures_grid", "futures_martingale"]}'),
  (5, 'bitget_bots_spot', 'bitget_bots', 'bot', 'spot', '{30}', 20, 'numeric',
   '{"boards": ["spot_grid", "spot_martingale"]}');
-- One canonical futures grid bot, one bot whose identity drifted, one human.
INSERT INTO arena.traders VALUES
  (401, 4, '1407441340463329280', 'bot', 'grid',
   '{"bot": {"exchange_bot_id": "1407441340463329280", "product_id": "p1", "owner_account_id": "a1",
             "owner_name": "o", "pair": "BTCUSDT", "product_type": "futures", "strategy": "grid",
             "direction": "long", "created_at_origin": null, "runtime_days": 10,
             "profit_share_rate": 0.1, "status": "2"}}'),
  (402, 4, '1407441340463329281', 'bot', 'grid', '{"bot": {"exchange_bot_id": "other"}}'),
  (301, 3, 'human-1', 'human', NULL, '{}');
-- Snapshots: native 30D, derived 7D / 30D / 90D, native 7D, a derived 7D that
-- (wrongly) carries a RAW object, and a human 90D board.
INSERT INTO arena.leaderboard_snapshots VALUES
  (1, 4, 30, '2026-12-12 00:00+00', false, 9001),
  (2, 4, 7,  '2026-12-12 00:05+00', true,  NULL),
  (3, 4, 30, '2026-12-12 00:06+00', true,  NULL),
  (4, 4, 90, '2026-12-12 00:07+00', true,  NULL),
  (5, 4, 7,  '2026-12-12 00:08+00', false, 9002),
  (6, 4, 7,  '2026-12-12 00:09+00', true,  9003),
  (7, 3, 90, '2026-12-12 00:10+00', false, 9004);
SQL

# The reviewed predecessors, verbatim.
{
  echo 'BEGIN;'
  section_of "$CONTRACT_MIGRATION" 'ALTER TABLE arena.sources' '  ) NOT VALID;' | sed -n '/ADD CONSTRAINT/,$p' | sed '1s/^/ALTER TABLE arena.sources\n/'
  section_of "$GUARD_MIGRATION" 'CREATE OR REPLACE FUNCTION arena.guard_bitget_bot_leaderboard_entry()' '$function$;'
  section_of "$GUARD_MIGRATION" 'CREATE TRIGGER guard_bitget_bot_leaderboard_entry' 'EXECUTE FUNCTION arena.guard_bitget_bot_leaderboard_entry();'
  echo 'COMMIT;'
} >"$TMP_ROOT/predecessors.sql"
psql_as postgres -q -f "$TMP_ROOT/predecessors.sql"

NATIVE_RAW='{"strategyId": "1407441340463329280", "strategyType": 2, "productId": "p1", "strAccountId": "a1", "status": "2"}'
DERIVED_RAW='{"derived": true, "derived_sort": "roi", "stats_as_of": "2026-12-12T00:00:00Z", "profile_attempt_seq": 77}'

# entry <snapshot> <trader> <timeframe> <scraped_at> <roi> <pnl> <win_rate> <raw>
entry() {
  psql_as postgres -q -v ON_ERROR_STOP=1 -c "
    INSERT INTO arena.leaderboard_entries
      (scraped_at, snapshot_id, trader_id, timeframe, rank, headline_roi, headline_pnl, headline_win_rate, raw)
    VALUES ('$4', $1, $2, $3, 1, $5, $6, $7, '$8'::jsonb)"
}
accepts() {
  local label="$1"; shift
  if ! entry "$@" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label was refused" >&2; cat "$ERROR_FILE" >&2; exit 1
  fi
  echo "ok: $label accepted"
}
refuses() {
  local label="$1" expected="$2"; shift 2
  if entry "$@" >"$ERROR_FILE" 2>&1; then
    echo "FAIL: $label was accepted" >&2; exit 1
  fi
  if [[ "$(<"$ERROR_FILE")" != *"$expected"* ]]; then
    echo "FAIL: $label refused for the wrong reason" >&2; cat "$ERROR_FILE" >&2; exit 1
  fi
  echo "ok: $label refused"
}
derived_of() { psql_as postgres -Atqc "SELECT string_agg(slug || '=' || timeframes_derived::text, ',' ORDER BY slug) FROM arena.sources WHERE adapter_slug = 'bitget_bots'"; }
set_derived() { psql_as postgres -q -c "UPDATE arena.sources SET timeframes_derived = '$1' WHERE slug = 'bitget_bots_spot'" >"$ERROR_FILE" 2>&1; }

T30='2026-12-12 00:00+00'; T7='2026-12-12 00:05+00'

# ── Before: the predecessors pin "no derived window" ──
if set_derived '{7}'; then echo 'FAIL: the old contract accepted {7}' >&2; exit 1; fi
echo 'ok: before, timeframes_derived = {7} violates the source contract'
refuses 'before, a derived 7D entry' 'require one exact 30D identity-only publication' \
  2 401 7 "$T7" 12.5 30 NULL "$DERIVED_RAW"
accepts 'before, the native 30D identity-only entry' 1 401 30 "$T30" NULL NULL NULL "$NATIVE_RAW"
psql_as postgres -q -c 'TRUNCATE arena.leaderboard_entries'

# ── Apply ──
psql_as postgres -q -f "$NEW_MIGRATION"
echo 'ok: the migration applies as a non-superuser'
assert_equal 'both sources declare derived 7D' \
  'bitget_bots_futures={7},bitget_bots_spot={7}' "$(derived_of)"

# ── The source contract ──
set_derived '{}' || { echo 'FAIL: {} refused' >&2; cat "$ERROR_FILE" >&2; exit 1; }
echo 'ok: after, timeframes_derived = {} is still valid'
for invalid in '{90}' '{7,90}' '{30}' '{7,30}'; do
  if set_derived "$invalid"; then echo "FAIL: the contract accepted $invalid" >&2; exit 1; fi
  echo "ok: after, timeframes_derived = $invalid is refused"
done
set_derived '{7}' || { echo 'FAIL: {7} refused' >&2; exit 1; }
if psql_as postgres -q -c "UPDATE arena.sources SET timeframes_native = '{7,30}' WHERE slug = 'bitget_bots_spot'" >"$ERROR_FILE" 2>&1; then
  echo 'FAIL: a native set other than {30} was accepted' >&2; exit 1
fi
echo 'ok: after, timeframes_native stays pinned to {30}'

# ── The entry guard ──
accepts 'the native 30D identity-only entry' 1 401 30 "$T30" NULL NULL NULL "$NATIVE_RAW"
refuses 'a native 30D entry with a headline' 'require one exact 30D identity-only publication' \
  1 401 30 "$T30" 12.5 NULL NULL "$NATIVE_RAW"
accepts 'a derived 7D entry with roi and pnl' 2 401 7 "$T7" 12.5 30 NULL "$DERIVED_RAW"
accepts 'a derived 7D entry with only pnl' 2 401 7 "$T7" NULL 30 NULL \
  '{"derived": true, "derived_sort": "pnl", "stats_as_of": "2026-12-12T00:00:00Z", "profile_attempt_seq": 78}'
refuses 'a derived 7D entry with a win rate' 'require one exact 7D detail-ranked publication' \
  2 401 7 "$T7" 12.5 30 55 "$DERIVED_RAW"
refuses 'a derived 7D entry without any headline' 'require one exact 7D detail-ranked publication' \
  2 401 7 "$T7" NULL NULL NULL "$DERIVED_RAW"
refuses 'a derived 30D entry' 'require one exact 7D detail-ranked publication' \
  3 401 30 '2026-12-12 00:06+00' 12.5 30 NULL "$DERIVED_RAW"
refuses 'a derived 90D entry' 'require one exact 7D detail-ranked publication' \
  4 401 90 '2026-12-12 00:07+00' 12.5 30 NULL "$DERIVED_RAW"
refuses 'a native 7D entry' 'require one exact 30D identity-only publication' \
  5 401 7 '2026-12-12 00:08+00' NULL NULL NULL "$NATIVE_RAW"
refuses 'a derived 7D entry whose snapshot carries a RAW object' 'require one exact 7D detail-ranked publication' \
  6 401 7 '2026-12-12 00:09+00' 12.5 30 NULL "$DERIVED_RAW"
refuses 'a derived 7D entry without its attempt' 'must name its attested profile attempt' \
  2 401 7 "$T7" 12.5 30 NULL '{"derived": true, "derived_sort": "roi", "stats_as_of": "2026-12-12T00:00:00Z"}'
refuses 'a derived 7D entry with an extra raw key' 'must name its attested profile attempt' \
  2 401 7 "$T7" 12.5 30 NULL '{"derived": true, "derived_sort": "roi", "stats_as_of": "x", "profile_attempt_seq": 77, "strategyId": "1"}'
refuses 'a derived 7D entry sorted by an unreviewed metric' 'must name its attested profile attempt' \
  2 401 7 "$T7" 12.5 30 NULL '{"derived": true, "derived_sort": "win_rate", "stats_as_of": "x", "profile_attempt_seq": 77}'
refuses 'a derived 7D entry with the identity projection as raw' 'must name its attested profile attempt' \
  2 401 7 "$T7" 12.5 30 NULL "$NATIVE_RAW"
refuses 'a derived 7D entry at another scraped_at than its snapshot' 'require one exact 30D identity-only publication' \
  2 401 7 '2026-12-12 01:00+00' 12.5 30 NULL "$DERIVED_RAW"
refuses 'a derived 7D entry for a bot outside the canonical identity' 'trader identity is outside the canonical contract' \
  2 402 7 "$T7" 12.5 30 NULL "$DERIVED_RAW"
accepts 'a human source entry (not judged by the guard)' 7 301 90 '2026-12-12 00:10+00' 5 6 7 '{"anything": 1}'
assert_equal 'four entries were stored' '4' "$(psql_as postgres -Atqc 'SELECT count(*) FROM arena.leaderboard_entries')"

# ── Replay and refusal ──
BEFORE="$(psql_as postgres -Atqc "SELECT md5(string_agg(s::text, '|' ORDER BY id)) FROM arena.sources AS s")"
psql_as postgres -q -f "$NEW_MIGRATION"
assert_equal 'a replay changes no source row' "$BEFORE" \
  "$(psql_as postgres -Atqc "SELECT md5(string_agg(s::text, '|' ORDER BY id)) FROM arena.sources AS s")"

psql_as postgres -q -c "UPDATE arena.sources SET status = 'disabled' WHERE slug = 'bitget_bots_spot'"
if psql_as postgres -q -f "$NEW_MIGRATION" >"$ERROR_FILE" 2>&1; then
  echo 'FAIL: the migration applied with a source outside the reviewed shape' >&2; exit 1
fi
if [[ "$(<"$ERROR_FILE")" != *'expected the two canonical active bots sources, found 1'* ]]; then
  echo 'FAIL: the re-shaped source was refused for the wrong reason' >&2; cat "$ERROR_FILE" >&2; exit 1
fi
echo 'ok: a re-shaped source refuses the migration'

echo 'bitget_bots derived 7D window PG17 proof passed'
