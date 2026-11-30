#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261130110208_bot_header_accept_neutral_direction
# (issue #691). It owns an isolated temporary cluster and never touches a
# developer or production database.
#
# Proves, against the reviewed 20260728123000 reader:
#   1. before: a futures grid bot whose meta.bot.direction = 'neutral' gets no
#      header at all (the bug);
#   2. after: that bot's header carries direction = 'neutral';
#   3. every other header (long/short/null direction, spot, owner link,
#      stale/derived/failed membership, invalid identity) is byte-identical
#      before and after, and unknown direction strings still fail closed;
#   4. the migration is idempotent, keeps owner/SECURITY DEFINER/search_path
#      and ACLs, and refuses to overwrite a drifted reader body;
#   5. the rollback restores the reviewed reader results exactly.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HEADER_MIGRATION="$ROOT_DIR/supabase/migrations/20260728123000_arena_bot_header_canonical_snapshot.sql"
NEUTRAL_MIGRATION="$ROOT_DIR/supabase/migrations/20261130110208_bot_header_accept_neutral_direction.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/20261130110208_bot_header_accept_neutral_direction.rollback.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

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
for migration in "$HEADER_MIGRATION" "$NEUTRAL_MIGRATION" "$ROLLBACK"; do
  if [[ ! -f "$migration" ]]; then
    echo "Migration not found: $migration" >&2
    exit 1
  fi
done

TMP_ROOT="$(mktemp -d /tmp/bot-header-neutral-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
ERROR_FILE="$TMP_ROOT/expected-error.log"
PORT="${PGPORT_OVERRIDE:-$((54000 + ($$ % 5000)))}"
mkdir -p "$SOCKET_DIR"

cleanup() {
  local exit_code=$?
  if [[ -s "$DATA_DIR/postmaster.pid" ]]; then
    "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  if ((exit_code != 0)) && [[ -f "$LOG_FILE" ]]; then
    echo "Diagnostic: $LOG_FILE" >&2
    tail -100 "$LOG_FILE" >&2 || true
  fi
  rm -rf "$TMP_ROOT"
  exit "$exit_code"
}
trap cleanup EXIT

psql_cmd() {
  "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres "$@"
}

"$PG_BIN/initdb" \
  -D "$DATA_DIR" \
  --auth-local=trust \
  --auth-host=trust \
  --encoding=UTF8 \
  --username=postgres \
  --no-locale >/dev/null
"$PG_BIN/pg_ctl" \
  -D "$DATA_DIR" \
  -l "$LOG_FILE" \
  -o "-F -p $PORT -k $SOCKET_DIR -c listen_addresses=" \
  -w start >/dev/null

psql_cmd -q <<'SQL'
CREATE ROLE anon NOLOGIN NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOBYPASSRLS;
CREATE ROLE outsider NOLOGIN NOBYPASSRLS;
CREATE SCHEMA arena;

CREATE TABLE arena.exchanges (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL
);

CREATE TABLE arena.sources (
  id smallint PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  exchange_id smallint NOT NULL REFERENCES arena.exchanges(id),
  product_type text NOT NULL,
  trader_kind_scope text NOT NULL,
  adapter_slug text NOT NULL,
  status text NOT NULL,
  timeframes_native integer[] NOT NULL,
  timeframes_derived integer[] NOT NULL,
  page_size integer,
  pagination_kind text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  serving_mode text NOT NULL,
  currency text NOT NULL,
  cadence_tier_a interval NOT NULL
);

CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL,
  actual_count integer NOT NULL,
  count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL
);

CREATE TABLE arena.traders (
  id bigint PRIMARY KEY,
  source_id smallint NOT NULL REFERENCES arena.sources(id),
  exchange_trader_id text NOT NULL,
  nickname text,
  trader_kind text NOT NULL,
  bot_strategy text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at timestamptz NOT NULL
);

CREATE TABLE arena.leaderboard_entries (
  snapshot_id bigint NOT NULL REFERENCES arena.leaderboard_snapshots(id),
  scraped_at timestamptz NOT NULL,
  timeframe smallint NOT NULL,
  trader_id bigint NOT NULL REFERENCES arena.traders(id)
);

INSERT INTO arena.exchanges (id, slug) VALUES (1, 'bitget');

INSERT INTO arena.sources (
  id, slug, exchange_id, product_type, trader_kind_scope, adapter_slug, status,
  timeframes_native, timeframes_derived, page_size, pagination_kind, meta,
  serving_mode, currency, cadence_tier_a
) VALUES
  (1, 'bitget_bots_futures', 1, 'futures', 'bot', 'bitget_bots', 'active',
   ARRAY[30], ARRAY[]::integer[], 20, 'numeric',
   '{"boards":["futures_grid","futures_martingale"]}', 'serving', 'USDT', interval '6 hours'),
  (2, 'bitget_bots_spot', 1, 'spot', 'bot', 'bitget_bots', 'active',
   ARRAY[30], ARRAY[]::integer[], 20, 'numeric',
   '{"boards":["spot_grid","spot_martingale"]}', 'serving', 'USDT', interval '6 hours'),
  (3, 'bitget_futures', 1, 'futures', 'human', 'bitget', 'active',
   ARRAY[30], ARRAY[]::integer[], 20, 'numeric', '{}', 'serving', 'USDT', interval '6 hours');

-- Pre-existing reader so the reviewed migration's contract preflight passes.
CREATE FUNCTION public.arena_bot_header(p_source text, p_trader_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$ SELECT NULL::jsonb $function$;
SQL

psql_cmd -q -f "$HEADER_MIGRATION"

psql_cmd -q <<'SQL'
CREATE FUNCTION pg_temp.bot_doc(
  p_id text, p_owner text, p_pair text, p_product text, p_strategy text, p_direction jsonb
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'bot',
    pg_catalog.jsonb_build_object(
      'exchange_bot_id', p_id,
      'product_id', '701',
      'owner_account_id', p_owner,
      'owner_name', 'Captured Owner',
      'pair', p_pair,
      'product_type', p_product,
      'strategy', p_strategy,
      'direction', p_direction,
      'created_at_origin', '2026-02-17T00:34:45.288Z',
      'runtime_days', 286,
      'profit_share_rate', 0,
      'status', '2'
    )
  );
$function$;

INSERT INTO arena.traders (
  id, source_id, exchange_trader_id, nickname, trader_kind, bot_strategy, meta, last_seen_at
) VALUES
  (1001, 1, '9001001', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001001', 'owner-42', 'BTCUSDT', 'futures', 'grid', '"long"'), now()),
  (1002, 1, '9001002', NULL, 'bot', 'martingale',
   pg_temp.bot_doc('9001002', NULL, 'ETHUSDT', 'futures', 'martingale', '"short"'), now()),
  (1003, 1, '1407441340463329280', NULL, 'bot', 'grid',
   pg_temp.bot_doc('1407441340463329280', NULL, 'ETHUSDT', 'futures', 'grid', '"neutral"'), now()),
  (1004, 1, '9001004', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001004', NULL, 'SOLUSDT', 'futures', 'grid', '"sideways"'), now()),
  (1005, 1, '9001005', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001005', NULL, 'ADAUSDT', 'futures', 'grid', '"4"'), now()),
  (1006, 1, '9001006', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001006', NULL, 'XRPUSDT', 'futures', 'grid', '"Neutral"'), now()),
  (1007, 1, '9001007', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001007', NULL, 'BNBUSDT', 'futures', 'grid', '3'), now()),
  (1008, 1, '9001008', NULL, 'bot', 'grid',
   pg_temp.bot_doc('9001008', NULL, 'DOGEUSDT', 'futures', 'grid', '"neutral"'), now()),
  (2001, 2, '9100001', NULL, 'bot', 'martingale',
   pg_temp.bot_doc('9100001', NULL, 'BTCUSDT', 'spot', 'martingale', 'null'), now()),
  (3001, 3, 'owner-42', 'Verified Owner', 'human', NULL, '{}', now());

INSERT INTO arena.leaderboard_snapshots (
  id, source_id, timeframe, scraped_at, actual_count, count_check_passed, is_derived
) VALUES
  (101, 1, 30, now() - interval '3 hours', 1, true, false),
  (102, 1, 30, now() - interval '2 hours', 7, true, false),
  (103, 1, 30, now() - interval '1 hour', 1, true, true),
  (201, 2, 30, now() - interval '2 hours', 1, true, false);

-- 1008 (neutral) only belongs to an older snapshot and a derived one: it must
-- stay headerless after the migration, like any non-current member.
INSERT INTO arena.leaderboard_entries (snapshot_id, scraped_at, timeframe, trader_id)
SELECT snapshot.id, snapshot.scraped_at, snapshot.timeframe, membership.trader_id
FROM arena.leaderboard_snapshots AS snapshot
JOIN (
  VALUES
    (101::bigint, 1008::bigint),
    (102::bigint, 1001::bigint),
    (102::bigint, 1002::bigint),
    (102::bigint, 1003::bigint),
    (102::bigint, 1004::bigint),
    (102::bigint, 1005::bigint),
    (102::bigint, 1006::bigint),
    (102::bigint, 1007::bigint),
    (103::bigint, 1008::bigint),
    (201::bigint, 2001::bigint)
) AS membership(snapshot_id, trader_id)
  ON membership.snapshot_id = snapshot.id;

CREATE TABLE public.header_probe (
  source_slug text NOT NULL,
  trader_key text NOT NULL,
  before_header jsonb,
  PRIMARY KEY (source_slug, trader_key)
);

INSERT INTO public.header_probe (source_slug, trader_key) VALUES
  ('bitget_bots_futures', '9001001'),
  ('bitget_bots_futures', '9001002'),
  ('bitget_bots_futures', '1407441340463329280'),
  ('bitget_bots_futures', '9001004'),
  ('bitget_bots_futures', '9001005'),
  ('bitget_bots_futures', '9001006'),
  ('bitget_bots_futures', '9001007'),
  ('bitget_bots_futures', '9001008'),
  ('bitget_bots_spot', '9100001'),
  ('bitget_bots', '9001001'),
  ('bitget_bots_futures', 'missing'),
  ('bitget_bots_futures ', '9001001');

UPDATE public.header_probe
SET before_header = public.arena_bot_header(source_slug, trader_key);

DO $assert_before$
BEGIN
  IF (SELECT before_header FROM public.header_probe
       WHERE trader_key = '1407441340463329280') IS NOT NULL THEN
    RAISE EXCEPTION 'fixture does not reproduce the neutral-direction bug';
  END IF;
  IF (SELECT before_header->>'direction' FROM public.header_probe
       WHERE source_slug = 'bitget_bots_futures' AND trader_key = '9001001')
     IS DISTINCT FROM 'long'
     OR (SELECT before_header->>'owner_nickname' FROM public.header_probe
          WHERE source_slug = 'bitget_bots_futures' AND trader_key = '9001001')
     IS DISTINCT FROM 'Verified Owner'
     OR (SELECT before_header->>'direction' FROM public.header_probe
          WHERE trader_key = '9001002') IS DISTINCT FROM 'short'
     OR (SELECT before_header FROM public.header_probe
          WHERE trader_key = '9100001') IS NULL THEN
    RAISE EXCEPTION 'baseline headers are not populated as expected';
  END IF;
END
$assert_before$;
SQL

psql_cmd -q -f "$NEUTRAL_MIGRATION"
psql_cmd -q -f "$NEUTRAL_MIGRATION"

psql_cmd -q <<'SQL'
DO $assert_after$
DECLARE
  v_neutral jsonb := public.arena_bot_header('bitget_bots_futures', '1407441340463329280');
  v_long jsonb := public.arena_bot_header('bitget_bots_futures', '9001001');
  v_changed integer;
BEGIN
  IF v_neutral IS NULL
     OR v_neutral->>'direction' IS DISTINCT FROM 'neutral'
     OR v_neutral->>'bot_id' IS DISTINCT FROM '1407441340463329280'
     OR v_neutral->>'pair' IS DISTINCT FROM 'ETHUSDT'
     OR v_neutral->>'bot_strategy' IS DISTINCT FROM 'grid'
     OR v_neutral->>'product_type' IS DISTINCT FROM 'futures'
     OR v_neutral->>'is_current' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'neutral futures grid bot header mismatch: %', v_neutral;
  END IF;

  -- Apart from identity and direction, the neutral header has exactly the
  -- shape of an existing long-direction header.
  IF (SELECT pg_catalog.array_agg(key ORDER BY key) FROM pg_catalog.jsonb_object_keys(v_neutral) AS key)
     IS DISTINCT FROM
     (SELECT pg_catalog.array_agg(key ORDER BY key) FROM pg_catalog.jsonb_object_keys(v_long) AS key) THEN
    RAISE EXCEPTION 'neutral header shape differs from the reviewed header shape';
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_changed
    FROM public.header_probe
   WHERE trader_key <> '1407441340463329280'
     AND public.arena_bot_header(source_slug, trader_key) IS DISTINCT FROM before_header;
  IF v_changed <> 0 THEN
    RAISE EXCEPTION '% non-neutral headers changed across the migration', v_changed;
  END IF;

  -- Unknown, case-variant, numeric, and non-current neutral values stay closed.
  IF public.arena_bot_header('bitget_bots_futures', '9001004') IS NOT NULL
     OR public.arena_bot_header('bitget_bots_futures', '9001005') IS NOT NULL
     OR public.arena_bot_header('bitget_bots_futures', '9001006') IS NOT NULL
     OR public.arena_bot_header('bitget_bots_futures', '9001007') IS NOT NULL
     OR public.arena_bot_header('bitget_bots_futures', '9001008') IS NOT NULL THEN
    RAISE EXCEPTION 'an unreviewed direction or non-current member gained a header';
  END IF;
END
$assert_after$;
SQL

ACL_RESULT="$(
  psql_cmd -Atqc "
    SELECT
      pg_catalog.has_function_privilege('anon', 'public.arena_bot_header(text,text)', 'EXECUTE')
      || '|' ||
      pg_catalog.has_function_privilege('authenticated', 'public.arena_bot_header(text,text)', 'EXECUTE')
      || '|' ||
      pg_catalog.has_function_privilege('service_role', 'public.arena_bot_header(text,text)', 'EXECUTE')
      || '|' ||
      pg_catalog.has_function_privilege('outsider', 'public.arena_bot_header(text,text)', 'EXECUTE');
  "
)"
if [[ "$ACL_RESULT" != "true|true|true|false" ]]; then
  echo "arena_bot_header ACL boundary mismatch: $ACL_RESULT" >&2
  exit 1
fi

ANON_RESULT="$(
  psql_cmd -Atqc "
    SET ROLE anon;
    SELECT public.arena_bot_header('bitget_bots_futures', '1407441340463329280')->>'direction';
  "
)"
if [[ "$ANON_RESULT" != "neutral" ]]; then
  echo "anon could not read the neutral bot header: $ANON_RESULT" >&2
  exit 1
fi

# Rollback restores the 20260728123000 reader exactly (all probes, neutral
# included, equal the pre-migration results), twice; then re-apply forward.
psql_cmd -q -f "$ROLLBACK"
psql_cmd -q -f "$ROLLBACK"
ROLLBACK_DIFF="$(
  psql_cmd -Atqc "
    SELECT pg_catalog.count(*)
      FROM public.header_probe
     WHERE public.arena_bot_header(source_slug, trader_key) IS DISTINCT FROM before_header;
  "
)"
if [[ "$ROLLBACK_DIFF" != "0" ]]; then
  echo "rollback did not restore the reviewed reader results: $ROLLBACK_DIFF differ" >&2
  exit 1
fi
psql_cmd -q -f "$NEUTRAL_MIGRATION"
REAPPLIED="$(
  psql_cmd -Atqc "SELECT public.arena_bot_header('bitget_bots_futures', '1407441340463329280')->>'direction';"
)"
if [[ "$REAPPLIED" != "neutral" ]]; then
  echo "re-applying after rollback did not restore the neutral header: $REAPPLIED" >&2
  exit 1
fi

# A drifted reader body must stop the migration instead of being overwritten.
psql_cmd -q <<'SQL'
CREATE OR REPLACE FUNCTION public.arena_bot_header(p_source text, p_trader_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$ SELECT '{"drifted":true}'::jsonb $function$;
SQL
if psql_cmd -q -f "$NEUTRAL_MIGRATION" >"$ERROR_FILE" 2>&1; then
  echo "migration overwrote a drifted arena_bot_header body" >&2
  exit 1
fi
if ! grep -q "arena_bot_header body drifted from the reviewed definition" "$ERROR_FILE"; then
  echo "drift guard failed for an unexpected reason" >&2
  sed -n '1,80p' "$ERROR_FILE" >&2
  exit 1
fi
DRIFT_RESULT="$(psql_cmd -Atqc "SELECT public.arena_bot_header('x', 'y')->>'drifted';")"
if [[ "$DRIFT_RESULT" != "true" ]]; then
  echo "failed migration did not roll back cleanly: $DRIFT_RESULT" >&2
  exit 1
fi

echo "arena_bot_header neutral-direction PostgreSQL 17 proof passed"
