#!/usr/bin/env bash

# PostgreSQL 17 proof for
# 20261212203429_publication_score_rows_copier_count_window_carry (#1057) and
# its rollback.
#
# The pre-migration function is created from the exact 20261130113729 text, so
# the body-digest guard is exercised against the real reviewed body. Fixture:
#   mono   - one native board window (7D) and derived 30D / 90D boards, like
#            mexc_futures: the 7D board attests the copier count.
#   multi  - native 7D / 30D / 90D boards, like blofin.
#   unk    - the passed 7D board's ledger outcome is 'unknown', the state of an
#            exhaustion-verified capture without a reported population (the
#            production shape of mexc_futures 7D).
#   old    - the 7D board is outside the freshness window.
#
#   + mono 90D and 30D: a trader whose 7D row holds a copier count attested by
#     the latest PASSED 7D board publishes it, with or without a 90D
#     trader_stats row; 'copiers' leaves unevidenced_metrics; as_of is the
#     older of the row's and the sibling board's.
#   + multi 90D: a row whose own value lost its listing takes the freshest
#     sibling board's value (30D, one hour old, over 7D, two hours old).
#   = a row with an attested value of its own keeps exactly it, also when a
#     sibling board is fresher and differs.
#   + unk 90D: a passed native board whose outcome is not 'complete' feeds
#     the carry exactly as it feeds its own window (the rule is board_runs').
#   = nothing is carried from: a row that does not list copier_count; a
#     pointer at an older RAW than the latest PASSED board's; a run that is
#     not a run of that RAW; a run of that RAW bound to another timeframe; a
#     board outside the freshness window; another
#     trader.
#   = every row not named above is byte for byte what it was, for 7D, 30D and
#     90D; on the changed rows only copiers, unevidenced_metrics and as_of
#     differ; a platform segment is the same rows as the full read.
#   = owner, ACL and function settings as reviewed; replay is a no-op; a
#     drifted body is refused and left in place; rollback restores the
#     reviewed body and the previous output, is a no-op the second time, and
#     the migration applies again after it.
# The migration runs as a non-superuser owner. Isolated cluster on a private
# socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
NAME=20261212203429_publication_score_rows_copier_count_window_carry
MIGRATION="$MIGRATIONS/$NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$NAME.rollback.sql"
PREVIOUS="$MIGRATIONS/20261130113729_score_bundle_platform_segments.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
REVIEWED_SHA=38eeb7e08b10679739f726bb5da2dab2e304e013a692dde638b75ac2a8ed0624
NEW_SHA=d10475eb54b1b92cd302ccfde6fa3b73658c85815796b32eab2220259a9eac9e
SIGNATURE='arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)'

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/copier-window-carry-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((57000 + ($$ % 8000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  if ((code != 0)) && [[ -f "$LOG_FILE" ]]; then tail -40 "$LOG_FILE" >&2 || true; fi
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

psql_as() {
  local role="$1"
  shift
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}
scalar() { psql_as postgres -Atqc "$1"; }
assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}
prosrc_sha() {
  scalar "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex')
            FROM pg_proc WHERE oid = to_regprocedure('$SIGNATURE')"
}
# Prints a migration from the first line that starts with $2 through the next
# line that equals $3.
statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated LOGIN NOSUPERUSER;
CREATE ROLE service_role LOGIN NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

# --- the relations the score rows read ---------------------------------------
psql_as postgres -q >/dev/null <<'SQL'
CREATE SCHEMA arena;
CREATE SCHEMA fixture;

CREATE TABLE arena.sources (
  id int PRIMARY KEY, slug text NOT NULL UNIQUE, adapter_slug text NOT NULL DEFAULT 'fixture',
  product_type text NOT NULL DEFAULT 'futures', currency text NOT NULL DEFAULT 'USDT',
  status text NOT NULL DEFAULT 'active', serving_mode text NOT NULL DEFAULT 'serving',
  meta jsonb NOT NULL DEFAULT '{}'
);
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
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL, actual_count int,
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint
);
CREATE INDEX idx_arena_lb_snapshots_latest_good
  ON arena.leaderboard_snapshots (source_id, timeframe, scraped_at DESC)
  WHERE count_check_passed;
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int, headline_roi numeric, headline_pnl numeric, headline_win_rate numeric,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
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

INSERT INTO arena.sources (id, slug) VALUES (1, 'mono'), (2, 'multi'), (3, 'unk'), (4, 'old');

-- One board. A native board has RAW 9000000 + id and a run 'run-<id>' of an
-- acquisition in p_state; a derived board has neither.
CREATE FUNCTION fixture.board(
  p_id bigint, p_source int, p_tf int, p_age interval, p_traders bigint[],
  p_derived boolean DEFAULT false, p_state text DEFAULT 'complete'
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_at timestamptz := pg_catalog.date_trunc('second', pg_catalog.now()) - p_age;
BEGIN
  INSERT INTO arena.leaderboard_snapshots
  VALUES (p_id, p_source, p_tf, v_at, true, pg_catalog.cardinality(p_traders), p_derived,
          CASE WHEN p_derived THEN NULL ELSE 9000000 + p_id END);
  INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind, nickname)
  SELECT trader, p_source, 'T' || trader, 'human', 'trader ' || trader
    FROM pg_catalog.unnest(p_traders) AS trader
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO arena.leaderboard_entries
  SELECT v_at, p_id, trader, ordinality, 10 + ordinality, 100 * ordinality, 50
    FROM pg_catalog.unnest(p_traders) WITH ORDINALITY AS listed(trader, ordinality);
  IF NOT p_derived THEN
    INSERT INTO arena.leaderboard_acquisition_attempts VALUES (p_id, p_source, p_tf);
    INSERT INTO arena.leaderboard_acquisition_outcomes
    VALUES (p_id, p_state, 'run-' || p_id, 9000000 + p_id);
  END IF;
END
$$;
-- A trader_stats row whose board pointer is board p_board's RAW and p_run.
CREATE FUNCTION fixture.stats(
  p_trader bigint, p_tf int, p_copiers int, p_board bigint, p_run text, p_metrics text[]
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO arena.trader_stats
    (trader_id, timeframe, roi, pnl, mdd, copier_count,
     evidence_raw_object_id, evidence_source_run_id, evidence_metrics)
  VALUES (p_trader, p_tf, 12.5, 300, 18.25, p_copiers,
          9000000 + p_board, p_run, p_metrics)
$$;

-- mono: an older 7D board, the latest 7D board, derived 30D and 90D boards.
SELECT fixture.board(700, 1, 7, '6 hours', '{101,102,103,104,105,106,107}');
SELECT fixture.board(701, 1, 7, '1 hour', '{101,102,103,104,105,106,107}');
SELECT fixture.board(3001, 1, 30, '30 minutes', '{101,102,103,104,105,106,107}', true);
SELECT fixture.board(9001, 1, 90, '30 minutes', '{101,102,103,104,105,106,107}', true);
-- A complete run of RAW 9000701 that is bound to the 30D timeframe.
INSERT INTO arena.leaderboard_acquisition_attempts VALUES (799, 1, 30);
INSERT INTO arena.leaderboard_acquisition_outcomes VALUES (799, 'complete', 'run-other-tf', 9000701);

SELECT fixture.stats(101, 7, 40, 701, 'run-701', '{copier_count,roi}');
INSERT INTO arena.trader_stats (trader_id, timeframe, roi, pnl, copier_count) VALUES (101, 90, 1, 2, 38);
SELECT fixture.stats(102, 7, 41, 701, 'run-701', '{roi}');               -- not listed
SELECT fixture.stats(103, 7, 42, 700, 'run-700', '{copier_count}');      -- an older board's RAW
SELECT fixture.stats(104, 7, 43, 701, 'run-unknown', '{copier_count}');  -- not a run of the RAW
SELECT fixture.stats(105, 7, 7, 701, 'run-701', '{copier_count}');       -- no 90D row at all
SELECT fixture.stats(106, 7, 44, 701, 'run-other-tf', '{copier_count}'); -- a run of another timeframe
-- 107 has no trader_stats row: another trader's value is never taken.

-- multi: native boards of every timeframe.
SELECT fixture.board(702, 2, 7, '2 hours', '{201,202}');
SELECT fixture.board(3002, 2, 30, '1 hour', '{201,202}');
SELECT fixture.board(9002, 2, 90, '3 hours', '{201,202}');
SELECT fixture.stats(201, 90, 25, 9002, 'run-9002', '{copier_count,mdd}');
SELECT fixture.stats(201, 7, 99, 702, 'run-702', '{copier_count}');
SELECT fixture.stats(202, 90, 30, 9002, 'run-9002', '{mdd}');            -- its listing was stripped
SELECT fixture.stats(202, 7, 31, 702, 'run-702', '{copier_count}');
SELECT fixture.stats(202, 30, 32, 3002, 'run-3002', '{copier_count}');

-- unk: the 7D outcome is 'unknown'. old: the 7D board is 60 hours old.
SELECT fixture.board(703, 3, 7, '1 hour', '{301}', false, 'unknown');
SELECT fixture.board(9003, 3, 90, '1 hour', '{301}');
SELECT fixture.stats(301, 7, 50, 703, 'run-703', '{copier_count}');
SELECT fixture.board(704, 4, 7, '60 hours', '{401}');
SELECT fixture.board(9004, 4, 90, '1 hour', '{401}');
SELECT fixture.stats(401, 7, 60, 704, 'run-704', '{copier_count}');

-- Every row the function returns for the three windows, one row per key.
CREATE TABLE fixture.rows (label text, win text, platform text, trader_key text, item jsonb);
-- plpgsql: the function under test is created after this one.
CREATE FUNCTION fixture.capture(p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO fixture.rows
  SELECT p_label, win, item->>'platform', item->>'trader_key', item
    FROM pg_catalog.unnest(ARRAY['7D', '30D', '90D']) AS win,
         LATERAL pg_catalog.jsonb_array_elements(
           arena.publication_score_rows_segment_json(win, 1000, 48, NULL, NULL, NULL, NULL)
         ) AS item;
END
$$;
CREATE FUNCTION fixture.copiers(p_label text, p_win text, p_trader text) RETURNS text
LANGUAGE sql AS $$
  SELECT COALESCE(item->>'copiers', 'null') || '|' || (item->'unevidenced_metrics' ? 'copiers')::text
    FROM fixture.rows WHERE label = p_label AND win = p_win AND trader_key = p_trader
$$;
SQL

# --- the reviewed pre-migration body ------------------------------------------
{
  statement_of "$PREVIOUS" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;'
  echo "ALTER FUNCTION $SIGNATURE OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION $SIGNATURE FROM PUBLIC, anon, authenticated, service_role;"
} | psql_as postgres -q
assert_equal 'the fixture runs the reviewed 20261130113729 body' "$REVIEWED_SHA" "$(prosrc_sha)"

scalar "SELECT fixture.capture('before')" >/dev/null
assert_equal 'before: 30 rows over the three windows' 30 "$(scalar "SELECT count(*) FROM fixture.rows WHERE label = 'before'")"
assert_equal 'before: mono 90D publishes no copier count (the bug)' 0 \
  "$(scalar "SELECT count(*) FROM fixture.rows WHERE label = 'before' AND win = '90D' AND platform = 'mono' AND item->>'copiers' IS NOT NULL")"
assert_equal 'before: the unattested 90D value is named unevidenced' 'null|true' "$(scalar "SELECT fixture.copiers('before', '90D', 'T101')")"

# --- the migration --------------------------------------------------------------
psql_as postgres -q -f "$MIGRATION"
assert_equal 'the migration installs its reviewed body' "$NEW_SHA" "$(prosrc_sha)"
scalar "SELECT fixture.capture('after')" >/dev/null

assert_equal 'mono 90D: the latest 7D board value is carried' '40|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T101')")"
assert_equal 'mono 30D: the same value, no 30D row needed' '40|false' "$(scalar "SELECT fixture.copiers('after', '30D', 'T101')")"
assert_equal 'mono 90D: carried without a 90D trader_stats row' '7|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T105')")"
assert_equal 'mono 7D: the native row is what it was' '40|false' "$(scalar "SELECT fixture.copiers('after', '7D', 'T101')")"
assert_equal 'a row that does not list copier_count carries nothing' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T102')")"
assert_equal 'a pointer at an older RAW carries nothing' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T103')")"
assert_equal 'an unknown run carries nothing' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T104')")"
assert_equal 'a run bound to another timeframe carries nothing' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T106')")"
assert_equal 'a trader without a value gets no other trader''s' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T107')")"
assert_equal 'multi 90D: an attested value of its own is kept' '25|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T201')")"
assert_equal 'multi 90D: the freshest sibling board wins' '32|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T202')")"
assert_equal 'multi 30D: no row of its own, the fresher 7D board over the 90D one' '99|false' "$(scalar "SELECT fixture.copiers('after', '30D', 'T201')")"
assert_equal 'a passed board with an unknown outcome feeds its own window' '50|false|50|false' "$(scalar "SELECT fixture.copiers('before', '7D', 'T301') || '|' || fixture.copiers('after', '7D', 'T301')")"
assert_equal 'and feeds the carry all the same (production shape)' '50|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T301')")"
assert_equal 'a board outside the freshness window carries nothing' 'null|false' "$(scalar "SELECT fixture.copiers('after', '90D', 'T401')")"

# as_of: the older of the row's own and the sibling board's.
# The fixture stamps the row 30 minutes old and the sibling board 1 hour old,
# each relative to the second it was inserted in, so compare the two as_of
# values with each other, not with the clock at assertion time (that made the
# case fail whenever the run crossed a second boundary on a slow host).
assert_equal 'a carried value dates the row no newer than its board' 't' "$(scalar "
  SELECT (before.item->>'as_of')::timestamptz - (after.item->>'as_of')::timestamptz
           BETWEEN interval '29 minutes' AND interval '31 minutes'
    FROM fixture.rows AS after
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE after.label = 'after' AND before.label = 'before'
     AND win = '90D' AND trader_key = 'T101'")"
assert_equal 'a row older than its sibling board keeps its as_of' 't' "$(scalar "
  SELECT after.item->'as_of' = before.item->'as_of'
    FROM fixture.rows AS after
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE after.label = 'after' AND before.label = 'before'
     AND win = '90D' AND trader_key = 'T202'")"

# Exactly these rows changed, and only in these keys.
assert_equal 'the changed rows are exactly the carried ones' \
  '30D/T101,30D/T105,30D/T201,90D/T101,90D/T105,90D/T202,90D/T301' "$(scalar "
  SELECT string_agg(win || '/' || trader_key, ',' ORDER BY win, trader_key)
    FROM fixture.rows AS after
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE after.label = 'after' AND before.label = 'before' AND after.item <> before.item")"
assert_equal 'no row appeared or disappeared' '30|30' "$(scalar "
  SELECT (SELECT count(*) FROM fixture.rows WHERE label = 'after') || '|' || count(*)
    FROM fixture.rows AS after
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE after.label = 'after' AND before.label = 'before'")"
assert_equal 'only copiers, unevidenced_metrics and as_of differ' 0 "$(scalar "
  SELECT count(*)
    FROM fixture.rows AS after
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE after.label = 'after' AND before.label = 'before'
     AND after.item - '{copiers,unevidenced_metrics,as_of}'::text[]
         <> before.item - '{copiers,unevidenced_metrics,as_of}'::text[]")"
assert_equal 'a platform segment is the same rows as the full read' 't' "$(scalar "
  SELECT arena.publication_score_rows_segment_json('90D', 1000, 48, ARRAY['mono'], NULL, NULL, NULL)
       = (SELECT jsonb_agg(item ORDER BY (item->>'board_rank')::int)
            FROM fixture.rows WHERE label = 'after' AND win = '90D' AND platform = 'mono')")"

# A later write that changes the 7D value strips its listing (the table
# trigger does this in production; the fixture applies its effect): nothing is
# carried any more.
psql_as postgres -q -c "UPDATE arena.trader_stats SET copier_count = 39, evidence_metrics = '{roi}' WHERE trader_id = 101 AND timeframe = 7"
assert_equal 'a value whose listing was stripped is not carried' 'null' "$(scalar "
  SELECT COALESCE(item->>'copiers', 'null')
    FROM jsonb_array_elements(arena.publication_score_rows_segment_json('90D', 1000, 48, NULL, NULL, NULL, NULL)) AS item
   WHERE item->>'trader_key' = 'T101'")"
psql_as postgres -q -c "UPDATE arena.trader_stats SET copier_count = 40, evidence_metrics = '{copier_count,roi}' WHERE trader_id = 101 AND timeframe = 7"

# --- catalog ------------------------------------------------------------------
assert_equal 'owner, SECURITY DEFINER, STABLE, search_path' 'postgres|true|s|{"search_path=pg_catalog, pg_temp"}' "$(scalar "
  SELECT proowner::regrole::text || '|' || prosecdef::text || '|' || provolatile::text || '|' || proconfig::text
    FROM pg_proc WHERE oid = to_regprocedure('$SIGNATURE')")"
assert_equal 'no API role executes it' 'false|false|false' "$(scalar "
  SELECT has_function_privilege('anon', '$SIGNATURE', 'EXECUTE')::text || '|'
      || has_function_privilege('authenticated', '$SIGNATURE', 'EXECUTE')::text || '|'
      || has_function_privilege('service_role', '$SIGNATURE', 'EXECUTE')::text")"

# --- replay, drift, rollback -----------------------------------------------------
psql_as postgres -q -f "$MIGRATION"
assert_equal 'replay is a no-op' "$NEW_SHA" "$(prosrc_sha)"

psql_as postgres -q -f "$ROLLBACK"
assert_equal 'rollback restores the reviewed body' "$REVIEWED_SHA" "$(prosrc_sha)"
scalar "SELECT fixture.capture('rolled-back')" >/dev/null
assert_equal 'rollback restores the previous output' '30|30' "$(scalar "
  SELECT (SELECT count(*) FROM fixture.rows WHERE label = 'rolled-back') || '|' || count(*)
    FROM fixture.rows AS restored
    JOIN fixture.rows AS before USING (win, platform, trader_key)
   WHERE restored.label = 'rolled-back' AND before.label = 'before' AND restored.item = before.item")"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'a second rollback is a no-op' "$REVIEWED_SHA" "$(prosrc_sha)"

# A drifted body is refused by both files and left in place.
{
  statement_of "$PREVIOUS" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;' \
    | sed 's/-- score-bundle-segment@1:/-- drifted score-bundle-segment@1:/'
} | psql_as postgres -q
DRIFTED_SHA="$(prosrc_sha)"
[[ "$DRIFTED_SHA" != "$REVIEWED_SHA" ]] || { echo 'the drift fixture did not change the body' >&2; exit 1; }
for file in "$MIGRATION" "$ROLLBACK"; do
  if output="$(psql_as postgres -q -f "$file" 2>&1)"; then
    echo "a drifted body was accepted by $file" >&2
    exit 1
  fi
  grep -q "$DRIFTED_SHA" <<<"$output" || { echo "unexpected refusal: $output" >&2; exit 1; }
done
assert_equal 'a drifted body is refused and left in place' "$DRIFTED_SHA" "$(prosrc_sha)"

statement_of "$PREVIOUS" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;' \
  | psql_as postgres -q
psql_as postgres -q -f "$MIGRATION"
assert_equal 'the migration applies again after the rollback' "$NEW_SHA" "$(prosrc_sha)"

echo "publication-score-rows-copier-count-window-carry.pg17: ok"
