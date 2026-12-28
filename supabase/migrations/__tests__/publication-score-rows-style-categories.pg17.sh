#!/usr/bin/env bash

# PostgreSQL 17 proof for
# 20261219211736_publication_score_rows_style_categories (#1621 PR-B2) and its
# rollback.
#
# The function is built the way production gets it: the exact text of the
# 20261214205040 body (b17295bb), so the body-digest guard is exercised
# against the real reviewed body. The fixture is the derived-proof-lateral-
# order proof's, with arena.traders.meta, and per-trader meta cases on the
# 'mono' source (native 7D board, derived 30D / 90D boards) and on 'multi':
#
#   101 fresh, two categories              -> the object, on 7D, 30D and 90D
#   102 categories 80 hours old            -> NULL
#   103 fresh, one known pair among unknown keys / values -> the known pair
#   104 fresh, empty object                -> NULL
#   105 unparseable time                   -> NULL, and no error
#   106 categories not an object           -> NULL
#   107 time one hour in the future        -> NULL
#   201 time not a string                  -> NULL
#   others: no meta                        -> NULL
#
#   same     - every read (30: 7D / 30D / 90D in full, each platform, the
#              remainder segment, rank windows) equals the read under
#              b17295bb once 'style_categories' is removed from every row,
#              and every row has the key.
#   values   - the cases above.
#   catalog  - owner, SECURITY DEFINER, STABLE, search_path and ACL as
#              reviewed.
#   replay   - the migration replays as a no-op.
#   rollback - restores b17295bb and the same output, is a no-op the second
#              time, and the migration applies again after it.
#   drift    - a drifted body is refused by both files and left in place.
# The migrations run as a non-superuser owner. Isolated cluster on a private
# socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
NAME=20261219211736_publication_score_rows_style_categories
MIGRATION="$MIGRATIONS/$NAME.sql"
ROLLBACK="$ROOT_DIR/scripts/maintenance/rollbacks/$NAME.rollback.sql"
RELEASED="$MIGRATIONS/20261214205040_promote_bitget_bots_window_rank_serving.sql"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
REVIEWED_SHA=b17295bb9306444183c97df0e08eedb6b60793b3772546370711b3645bdfaa56
NEW_SHA=0c989c3b5a59285d59e17617a0410edc89c96fba9d76745991502d8a0d3bab5a
SIGNATURE='arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)'

for executable in initdb pg_ctl psql; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/style-categories-pg17.XXXXXX)"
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
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses='' -c session_preload_libraries=auto_explain" \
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
  trader_kind text, nickname text, avatar_url_mirror text, avatar_url_origin text,
  meta jsonb NOT NULL DEFAULT '{}'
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

-- guard: rows that exercise the guard itself, on boards of their own.
INSERT INTO arena.sources (id, slug) VALUES (5, 'guard');
SELECT fixture.board(705, 5, 7, '90 minutes', '{501,502}');
SELECT fixture.board(9005, 5, 90, '150 minutes', '{501,502}');
-- 501: its own listing holds a NULL element and not copier_count, so
--   'copier_count' = ANY (...) is NULL, not false: the lookup must still run.
SELECT fixture.stats(501, 90, 61, 9005, 'run-9005', ARRAY['mdd', NULL]);
SELECT fixture.stats(501, 7, 62, 705, 'run-705', '{copier_count}');
-- 502: its own copier count is attested by a fresh complete profile capture
--   only; the fresher, different sibling value must not replace it.
INSERT INTO arena.profile_acquisition_attempts
VALUES (5020, 5, 502, 90, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '10 minutes');
INSERT INTO arena.profile_acquisition_outcomes (attempt_seq, terminal_state) VALUES (5020, 'complete');
INSERT INTO arena.trader_stats
  (trader_id, timeframe, roi, pnl, copier_count, profile_evidence_metrics, profile_evidence_attempt_seq)
VALUES (502, 90, 1, 2, 77, '{copier_count}', 5020);
SELECT fixture.stats(502, 7, 78, 705, 'run-705', '{copier_count}');

-- drv: the derived headline proof. Board 3006 is derived (30D), 706 native (7D).
INSERT INTO arena.sources (id, slug) VALUES (6, 'drv');
SELECT fixture.board(3006, 6, 30, '20 minutes', '{601,602,603,604,605,606}', true);
SELECT fixture.board(706, 6, 7, '20 minutes', '{601,602}');
INSERT INTO arena.derived_leaderboard_evidence VALUES (3006);
-- Captures: entry headlines are roi 10 + rank, pnl 100 * rank, win_rate 50.
INSERT INTO arena.profile_acquisition_attempts VALUES
  (6010, 6, 601, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes'),
  (6020, 6, 602, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes'),
  (6030, 6, 603, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes'),
  (6040, 6, 604, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '80 hours'),
  (6050, 6, 605, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes'),
  (6060, 6, 601, 30, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes'),
  (6070, 6, 601, 7, pg_catalog.date_trunc('second', pg_catalog.now()) - interval '25 minutes');
INSERT INTO arena.profile_acquisition_outcomes VALUES
  -- 601: roi and pnl proven, win_rate listed but not attested
  (6010, 'complete', '{roi,pnl}', '{"metrics":{"roi":{"value":11},"pnl":{"value":100},"win_rate":{"value":50}}}'),
  -- 602: roi value differs from the headline (12)
  (6020, 'complete', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":99},"pnl":{"value":200},"win_rate":{"value":50}}}'),
  -- 603: everything matches
  (6030, 'complete', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":13},"pnl":{"value":300},"win_rate":{"value":50}}}'),
  -- 604: matches but outside the freshness window
  (6040, 'complete', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":14},"pnl":{"value":400},"win_rate":{"value":50}}}'),
  -- 605: matches but not complete
  (6050, 'partial', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":15},"pnl":{"value":500},"win_rate":{"value":50}}}'),
  -- 6060: a capture of 601, cited for 606
  (6060, 'complete', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":16},"pnl":{"value":600},"win_rate":{"value":50}}}'),
  -- 6070: a 7D capture of 601, cited for the native 7D board
  (6070, 'complete', '{roi,pnl,win_rate}', '{"metrics":{"roi":{"value":11},"pnl":{"value":100},"win_rate":{"value":50}}}');
INSERT INTO arena.derived_leaderboard_entry_evidence VALUES
  (3006, 601, '{roi,pnl,win_rate}', 6010),
  (3006, 602, '{roi,pnl,win_rate}', 6020),
  (3006, 603, '{roi,pnl}', 6030),
  (3006, 604, '{roi,pnl,win_rate}', 6040),
  (3006, 605, '{roi,pnl,win_rate}', 6050),
  (3006, 606, '{roi,pnl,win_rate}', 6060),
  (706, 601, '{roi,pnl,win_rate}', 6070);
SELECT fixture.stats(601, 30, 3, 3006, 'run-x', '{}');

-- The exact text of every read: the three windows in full, each platform as
-- its own segment, and rank windows. Stored timestamps only (as_of and
-- board_as_of come from the tables), so two captures do not depend on when
-- they ran.
CREATE TABLE fixture.reads (
  label text NOT NULL, read text NOT NULL, output text NOT NULL, PRIMARY KEY (label, read)
);
-- plpgsql: the function under test is created after this one.
CREATE FUNCTION fixture.capture(p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO fixture.reads
  SELECT p_label, win || '/all',
         arena.publication_score_rows_segment_json(win, 1000, 48, NULL, NULL, NULL, NULL)::text
    FROM pg_catalog.unnest(ARRAY['7D', '30D', '90D']) AS win
  UNION ALL
  SELECT p_label, win || '/' || platform,
         arena.publication_score_rows_segment_json(win, 1000, 48, ARRAY[platform], NULL, NULL, NULL)::text
    FROM pg_catalog.unnest(ARRAY['7D', '30D', '90D']) AS win,
         pg_catalog.unnest(ARRAY['mono', 'multi', 'unk', 'old', 'guard', 'drv']) AS platform
  UNION ALL
  SELECT p_label, win || '/rest',
         arena.publication_score_rows_segment_json(win, 1000, 48, NULL, ARRAY['mono', 'multi'], NULL, NULL)::text
    FROM pg_catalog.unnest(ARRAY['7D', '30D', '90D']) AS win
  UNION ALL
  SELECT p_label, win || '/mono/ranks' || COALESCE(after::text, 'top') || '-' || COALESCE(upto::text, 'end'),
         arena.publication_score_rows_segment_json(win, 5, 48, ARRAY['mono'], NULL, after, upto)::text
    FROM pg_catalog.unnest(ARRAY['7D', '30D', '90D']) AS win,
         (VALUES (NULL::int, 3), (3, NULL::int)) AS ranks(after, upto);
END
$$;
-- Reads whose output differs from the 'carry' capture (or exist on one side only).
CREATE FUNCTION fixture.differing(p_label text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(pg_catalog.string_agg(COALESCE(mine.read, base.read), ',' ORDER BY 1), 'none')
    FROM (SELECT * FROM fixture.reads WHERE label = p_label) AS mine
    FULL JOIN (SELECT * FROM fixture.reads WHERE label = 'carry') AS base USING (read)
   WHERE mine.output IS DISTINCT FROM base.output
$$;
CREATE FUNCTION fixture.copiers(p_label text, p_win text, p_trader text) RETURNS text
LANGUAGE sql AS $$
  SELECT COALESCE(item->>'copiers', 'null') || '|' || (item->'unevidenced_metrics' ? 'copiers')::text
    FROM fixture.reads,
         LATERAL pg_catalog.jsonb_array_elements(output::jsonb) AS item
   WHERE label = p_label AND read = p_win || '/all' AND item->>'trader_key' = p_trader
$$;
SQL

# --- the function as production has it: 20261214205040 (b17295bb) ------------
{
  statement_of "$RELEASED" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;'
  echo "ALTER FUNCTION $SIGNATURE OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION $SIGNATURE FROM PUBLIC, anon, authenticated, service_role;"
} | psql_as postgres -q
assert_equal 'the fixture runs the reviewed 20261214205040 body' "$REVIEWED_SHA" "$(prosrc_sha)"

# The meta cases (unused by the reviewed body).
psql_as postgres -q <<'SQL'
UPDATE arena.traders SET meta = CASE id
  WHEN 101 THEN jsonb_build_object(
    'style_categories', '{"holding":"short_term","risk":"aggressive"}'::jsonb,
    'style_categories_at', (now() - interval '1 hour')::text, 'other', 1)
  WHEN 102 THEN jsonb_build_object(
    'style_categories', '{"holding":"intraday"}'::jsonb,
    'style_categories_at', (now() - interval '80 hours')::text)
  WHEN 103 THEN jsonb_build_object(
    'style_categories', '{"holding":"long","foo":"bar","leverage":"low_leverage","risk":["x"]}'::jsonb,
    'style_categories_at', (now() - interval '2 hours')::text)
  WHEN 104 THEN jsonb_build_object(
    'style_categories', '{}'::jsonb, 'style_categories_at', now()::text)
  WHEN 105 THEN jsonb_build_object(
    'style_categories', '{"risk":"conservative"}'::jsonb, 'style_categories_at', 'not a time')
  WHEN 106 THEN jsonb_build_object(
    'style_categories', '"swing"'::jsonb, 'style_categories_at', now()::text)
  WHEN 107 THEN jsonb_build_object(
    'style_categories', '{"risk":"conservative"}'::jsonb,
    'style_categories_at', (now() + interval '1 hour')::text)
  WHEN 201 THEN jsonb_build_object(
    'style_categories', '{"frequency":"high_frequency"}'::jsonb, 'style_categories_at', 1)
  END
WHERE id IN (101, 102, 103, 104, 105, 106, 107, 201);

CREATE FUNCTION fixture.stripped(p_output text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(item - 'style_categories' ORDER BY position), '[]'::jsonb)
    FROM jsonb_array_elements(p_output::jsonb) WITH ORDINALITY AS listed(item, position)
$$;
-- Reads whose output, without 'style_categories', differs from the 'base' capture.
CREATE FUNCTION fixture.differing_stripped(p_label text) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(COALESCE(mine.read, base.read), ',' ORDER BY 1), 'none')
    FROM (SELECT * FROM fixture.reads WHERE label = p_label) AS mine
    FULL JOIN (SELECT * FROM fixture.reads WHERE label = 'base') AS base USING (read)
   WHERE mine.output IS NULL OR base.output IS NULL
      OR fixture.stripped(mine.output) <> base.output::jsonb
$$;
-- The style_categories of one trader in one full window read ('missing' without the key).
CREATE FUNCTION fixture.style(p_label text, p_win text, p_trader text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN item ? 'style_categories' THEN (item->'style_categories')::text ELSE 'missing' END
    FROM fixture.reads, LATERAL jsonb_array_elements(output::jsonb) AS item
   WHERE label = p_label AND read = p_win || '/all' AND item->>'trader_key' = p_trader
$$;
SQL

scalar "SELECT fixture.capture('base')" >/dev/null
assert_equal '30 reads captured' 30 "$(scalar "SELECT count(*) FROM fixture.reads WHERE label = 'base'")"
assert_equal 'the reviewed body emits no style_categories' 0 "$(scalar "
  SELECT count(*) FROM fixture.reads, LATERAL jsonb_array_elements(output::jsonb) AS item
   WHERE label = 'base' AND item ? 'style_categories'")"

# --- the migration --------------------------------------------------------------
psql_as postgres -q -f "$MIGRATION"
assert_equal 'the migration installs its reviewed body' "$NEW_SHA" "$(prosrc_sha)"
scalar "SELECT fixture.capture('styled')" >/dev/null
assert_equal 'every read, without style_categories, is the b17295bb read' 'none' "$(scalar "SELECT fixture.differing_stripped('styled')")"
assert_equal 'every row of every read has the key' 0 "$(scalar "
  SELECT count(*) FROM fixture.reads, LATERAL jsonb_array_elements(output::jsonb) AS item
   WHERE label = 'styled' AND NOT item ? 'style_categories'")"
assert_equal 'the reads are not empty' 'true' "$(scalar "
  SELECT (count(*) > 20)::text FROM fixture.reads, LATERAL jsonb_array_elements(output::jsonb) AS item
   WHERE label = 'styled' AND read LIKE '%/all'")"

# --- values -----------------------------------------------------------------------
for win in 7D 30D 90D; do
  assert_equal "101 fresh: both categories ($win)" '{"risk": "aggressive", "holding": "short_term"}' "$(scalar "SELECT fixture.style('styled', '$win', 'T101')")"
done
assert_equal '102 stale: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T102')")"
assert_equal '103 only the known pair' '{"leverage": "low_leverage"}' "$(scalar "SELECT fixture.style('styled', '7D', 'T103')")"
assert_equal '104 empty: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T104')")"
assert_equal '105 unparseable time: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T105')")"
assert_equal '106 not an object: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T106')")"
assert_equal '107 future time: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T107')")"
assert_equal '201 time not a string: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T201')")"
assert_equal 'a trader without meta: NULL' 'null' "$(scalar "SELECT fixture.style('styled', '7D', 'T202')")"
assert_equal 'only trader 101 and 103 carry categories' '6' "$(scalar "
  SELECT count(*) FROM fixture.reads, LATERAL jsonb_array_elements(output::jsonb) AS item
   WHERE label = 'styled' AND read LIKE '%/all' AND item->'style_categories' <> 'null'::jsonb")"

# --- catalog ------------------------------------------------------------------
assert_equal 'owner, SECURITY DEFINER, STABLE, search_path' 'postgres|true|s|{"search_path=pg_catalog, pg_temp"}' "$(scalar "
  SELECT proowner::regrole::text || '|' || prosecdef::text || '|' || provolatile::text || '|' || proconfig::text
    FROM pg_proc WHERE oid = to_regprocedure('$SIGNATURE')")"
assert_equal 'no API role executes it' 'false|false|false' "$(scalar "
  SELECT has_function_privilege('anon', '$SIGNATURE', 'EXECUTE')::text || '|'
      || has_function_privilege('authenticated', '$SIGNATURE', 'EXECUTE')::text || '|'
      || has_function_privilege('service_role', '$SIGNATURE', 'EXECUTE')::text")"

# --- replay, rollback, drift -----------------------------------------------------
psql_as postgres -q -f "$MIGRATION"
assert_equal 'replay is a no-op' "$NEW_SHA" "$(prosrc_sha)"

psql_as postgres -q -f "$ROLLBACK"
assert_equal 'rollback restores the reviewed b17295bb body' "$REVIEWED_SHA" "$(prosrc_sha)"
scalar "SELECT fixture.capture('rolled-back')" >/dev/null
assert_equal 'rollback returns the b17295bb output exactly' 'none' "$(scalar "
  SELECT COALESCE(string_agg(read, ','), 'none')
    FROM fixture.reads AS mine JOIN fixture.reads AS base USING (read)
   WHERE mine.label = 'rolled-back' AND base.label = 'base' AND mine.output <> base.output")"
psql_as postgres -q -f "$ROLLBACK"
assert_equal 'a second rollback is a no-op' "$REVIEWED_SHA" "$(prosrc_sha)"

# A drifted body is refused by both files and left in place.
statement_of "$RELEASED" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;' \
  | sed 's/-- score-bundle-segment@1:/-- drifted score-bundle-segment@1:/' \
  | psql_as postgres -q
DRIFTED_SHA="$(prosrc_sha)"
[[ "$DRIFTED_SHA" != "$REVIEWED_SHA" && "$DRIFTED_SHA" != "$NEW_SHA" ]] \
  || { echo 'the drift fixture did not change the body' >&2; exit 1; }
for file in "$MIGRATION" "$ROLLBACK"; do
  if output="$(psql_as postgres -q -f "$file" 2>&1)"; then
    echo "a drifted body was accepted by $file" >&2
    exit 1
  fi
  grep -q "$DRIFTED_SHA" <<<"$output" || { echo "unexpected refusal: $output" >&2; exit 1; }
done
assert_equal 'a drifted body is refused and left in place' "$DRIFTED_SHA" "$(prosrc_sha)"

statement_of "$RELEASED" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(' '$function$;' \
  | psql_as postgres -q
assert_equal 'the reviewed body is back' "$REVIEWED_SHA" "$(prosrc_sha)"
psql_as postgres -q -f "$MIGRATION"
assert_equal 'the migration applies again after the rollback' "$NEW_SHA" "$(prosrc_sha)"
scalar "SELECT fixture.capture('reapplied')" >/dev/null
assert_equal 're-applied: the same output again' 'none' "$(scalar "
  SELECT COALESCE(string_agg(read, ','), 'none')
    FROM fixture.reads AS mine JOIN fixture.reads AS base USING (read)
   WHERE mine.label = 'reapplied' AND base.label = 'styled' AND mine.output <> base.output")"

echo "publication-score-rows-style-categories.pg17: ok"
