#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261204221302_leaderboard_ranks_roi_basis (#1033) and its
# rollback file.
#
#   base    - the 40-column view this migration accepts is built the way
#             production got it: 20261129122802 (win_rate_basis), a stand-in for
#             20261130114329 (rank_board appended), then the real
#             20261130224628 (pnl_currency).
#   view    - leaderboard_ranks gains a nullable text column on every
#             partition; the public view appends it as column 41. The existing
#             columns of every served row are unchanged, owner/options/ACL are
#             unchanged, every existing row serves NULL, and anon reads the
#             column on exactly the rows that carry a value.
#   gate    - no trigger is added and the catalog of the tables the ingest
#             worker startup gate pins is unchanged.
#   replay  - the migration replays as a no-op; a roi_basis column of another
#             type, a drifted view, and a table without rank_board/pnl_currency
#             are refused.
#   rollback - recreates the 40-column view with the same definition, owner,
#             options and ACL and removes the column; a no-op on a second run;
#             the migration applies again after.
# The migration runs as a non-superuser owner. Isolated cluster on a private
# socket; never touches application data.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATIONS="$ROOT_DIR/supabase/migrations"
ROLLBACKS="$ROOT_DIR/scripts/maintenance/rollbacks"
GATE_MIGRATION="$MIGRATIONS/20260816184500_public_ranked_leaderboard_source_freshness_gate.sql"
SEALED_READERS_MIGRATION="$MIGRATIONS/20261113012028_public_snapshot_readers_sealed_freshness.sql"
EVIDENCE_MIGRATION="$MIGRATIONS/20261113110430_rank_publication_source_evidence_binding.sql"
WINDOW_FLAGS_MIGRATION="$MIGRATIONS/20261123021904_public_ranked_leaderboard_window_flags.sql"
VISIBLE_MIGRATION="$MIGRATIONS/20261121201553_visible_sources_from_served_ranks.sql"
STALE_MIGRATION="$MIGRATIONS/20261124114140_stale_source_hides_only_its_own_rows.sql"
INLINE_MIGRATION="$MIGRATIONS/20261127104836_public_ranked_leaderboard_inline_row_policy.sql"
BASIS_MIGRATION="$MIGRATIONS/20261129122802_leaderboard_ranks_win_rate_basis.sql"
PNL_CURRENCY_MIGRATION="$MIGRATIONS/20261130224628_leaderboard_ranks_pnl_currency.sql"
MIGRATION="$MIGRATIONS/20261204221302_leaderboard_ranks_roi_basis.sql"
ROLLBACK="$ROLLBACKS/20261204221302_leaderboard_ranks_roi_basis.rollback.sql"
PUBLISHER="$ROOT_DIR/lib/rankings/publication/publish-season.ts"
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

TMP_ROOT="$(mktemp -d /tmp/roi-basis-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((46000 + ($$ % 4000)))}"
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
  PGOPTIONS="-c client_min_messages=warning" "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U "$role" -d postgres "$@"
}

assert_equal() {
  if [[ "$2" != "$3" ]]; then
    echo "$1: expected '$2', got '$3'" >&2
    exit 1
  fi
  echo "ok: $1"
}

# Prints the statements of an applied migration from the first line that is
# exactly $2 or starts with it, through the next line that equals $3.
statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

# Seals season $1 from spec $2 ([{"source","age_hours","rows"}]) with the
# isolated sources $3 and the cohort's unsupported sources $4.
seal() {
  local empty='{}'
  local isolated="${3:-$empty}"
  local unsupported="${4:-$empty}"
  psql_as postgres -q -c \
    "SELECT fixture.seal('$1', '$2'::jsonb, '$isolated'::text[], '$unsupported'::text[])" >/dev/null
}

# Rows the public view serves for season $1, as source:count pairs (anon).
served_rows() {
  psql_as anon -Atqc "
    SELECT COALESCE(string_agg(source || ':' || n, ',' ORDER BY source), 'none')
      FROM (SELECT source, count(*) AS n FROM public.public_ranked_leaderboard
             WHERE season_id = '$1' GROUP BY source) AS per_source"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U bootstrap --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" \
  -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=''" \
  -l "$LOG_FILE" -w start >/dev/null

psql_as bootstrap -q <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE;
CREATE ROLE anon LOGIN NOSUPERUSER;
CREATE ROLE authenticated NOSUPERUSER;
CREATE ROLE service_role NOSUPERUSER;
GRANT CREATE ON DATABASE postgres TO postgres;
ALTER SCHEMA public OWNER TO postgres;
SQL

psql_as postgres -q <<'SQL'
CREATE SCHEMA arena;
CREATE SCHEMA fixture;
GRANT USAGE ON SCHEMA arena TO anon, authenticated, service_role;

CREATE TABLE arena.exchanges (id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL);
CREATE TABLE arena.sources (
  id int GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, slug text NOT NULL UNIQUE,
  exchange_id int NOT NULL REFERENCES arena.exchanges, product_type text NOT NULL,
  status text NOT NULL, serving_mode text NOT NULL, meta jsonb NOT NULL DEFAULT '{}',
  -- The columns publication score rows read (20261128214042).
  adapter_slug text NOT NULL DEFAULT 'fixture', currency text NOT NULL DEFAULT 'USDT'
);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture');

CREATE TABLE public.leaderboard_ranks (
  id bigint GENERATED ALWAYS AS IDENTITY,
  season_id text NOT NULL, source text NOT NULL, source_type text, source_trader_id text NOT NULL,
  rank integer, arena_score numeric, arena_score_v3 numeric, arena_score_v4 numeric,
  roi numeric, pnl numeric, win_rate numeric, max_drawdown numeric, followers integer,
  copiers integer, trades_count integer, handle text, avatar_url text,
  computed_at timestamptz NOT NULL, profitability_score numeric, risk_control_score numeric,
  execution_score numeric, score_completeness text, trading_style text,
  avg_holding_hours numeric, style_confidence numeric, sharpe_ratio numeric,
  sortino_ratio numeric, profit_factor numeric, calmar_ratio numeric, trader_type text,
  is_outlier boolean, metrics_estimated boolean, rank_change integer, is_new boolean,
  rank_publication_id uuid, score_factors jsonb,
  PRIMARY KEY (id, season_id), UNIQUE (season_id, source, source_trader_id)
) PARTITION BY LIST (season_id);
CREATE TABLE public.lr_7d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('7D');
CREATE TABLE public.lr_30d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('30D');
CREATE TABLE public.lr_90d PARTITION OF public.leaderboard_ranks FOR VALUES IN ('90D');
CREATE TABLE public.lr_default PARTITION OF public.leaderboard_ranks DEFAULT;
CREATE INDEX idx_lr_part_season_rank ON public.leaderboard_ranks USING btree (season_id, rank);
CREATE INDEX idx_lr_part_season_score ON public.leaderboard_ranks USING btree (season_id, arena_score DESC);

CREATE TABLE public.leaderboard_source_freshness (
  season_id text NOT NULL, source text NOT NULL, source_as_of timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL, score_cohort_id uuid, rank_mutation_seq bigint,
  published_rank_count integer, published_identity_sha256 text,
  PRIMARY KEY (season_id, source)
);
CREATE TABLE arena.leaderboard_rank_mutation_fences (
  season_id text NOT NULL, source text NOT NULL, mutation_seq bigint NOT NULL,
  PRIMARY KEY (season_id, source)
);
CREATE TABLE arena.leaderboard_rank_season_mutation_fences (
  season_id text PRIMARY KEY, mutation_seq bigint NOT NULL
);
CREATE TABLE arena.leaderboard_rank_publications (
  id uuid PRIMARY KEY, season_id text NOT NULL, source_count integer NOT NULL,
  proofs jsonb NOT NULL, published_at timestamptz NOT NULL, UNIQUE (id, season_id)
);
CREATE TABLE arena.public_ranked_leaderboard_serving_heads (
  season_id text PRIMARY KEY, score_cohort_id uuid NOT NULL,
  rank_mutation_epoch bigint NOT NULL, rank_valid_until timestamptz NOT NULL,
  expected_sources text[] NOT NULL, sealed_at timestamptz NOT NULL
);
CREATE TABLE arena.public_ranked_leaderboard_serving_sources (
  season_id text NOT NULL, source text NOT NULL, score_cohort_id uuid NOT NULL,
  source_as_of timestamptz NOT NULL, recorded_at timestamptz NOT NULL,
  rank_mutation_seq bigint NOT NULL, published_rank_count integer NOT NULL,
  published_identity_sha256 text NOT NULL, PRIMARY KEY (season_id, source)
);
CREATE TABLE arena.leaderboard_publication_source_isolations (
  season_id text NOT NULL, filter_source text NOT NULL, reasons text[] NOT NULL,
  first_isolated_at timestamptz NOT NULL, isolated_at timestamptz NOT NULL,
  score_cohort_id uuid NOT NULL, PRIMARY KEY (season_id, filter_source)
);
CREATE TABLE arena.leaderboard_publication_unsupported_sources (
  season_id text NOT NULL, score_cohort_id uuid NOT NULL, filter_sources text[] NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (season_id, score_cohort_id)
);
CREATE TABLE arena.leaderboard_rank_publication_source_evidence (
  score_cohort_id uuid NOT NULL, season_id text NOT NULL, source text NOT NULL,
  evidence_grade text NOT NULL, PRIMARY KEY (score_cohort_id, source)
);

-- Stand-in for the registry-derived expected set.
CREATE TABLE fixture.expected (season_id text NOT NULL, filter_source text NOT NULL);
CREATE FUNCTION public.arena_freshness_expected_sources()
RETURNS TABLE (registry_slug text, filter_source text, exchange_name text, season_id text)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT expected.filter_source, expected.filter_source, 'Fixture'::text, expected.season_id
  FROM fixture.expected AS expected
$$;

-- One complete sealed publication of a season, as the seal transaction
-- leaves it: ranks, both fences, freshness proofs, receipt, head, witnesses.
CREATE FUNCTION fixture.seal(
  p_season text, p_spec jsonb, p_isolated text[], p_unsupported text[]
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_cohort uuid := pg_catalog.gen_random_uuid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sealed_at timestamptz := pg_catalog.clock_timestamp() - interval '10 minutes';
BEGIN
  DELETE FROM public.leaderboard_ranks WHERE season_id = p_season;
  DELETE FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_season_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_sources WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_publication_source_isolations WHERE season_id = p_season;
  DELETE FROM fixture.expected WHERE season_id = p_season;

  INSERT INTO arena.sources (slug, exchange_id, product_type, status, serving_mode)
  SELECT spec.source, 1, 'futures', 'active', 'serving'
  FROM pg_catalog.jsonb_to_recordset(p_spec) AS spec(source text)
  ON CONFLICT (slug) DO NOTHING;

  INSERT INTO fixture.expected
  SELECT p_season, spec.source
  FROM pg_catalog.jsonb_to_recordset(p_spec) AS spec(source text);

  INSERT INTO arena.leaderboard_publication_source_isolations
  SELECT p_season, isolated.source, ARRAY['stale'], v_sealed_at, v_sealed_at, v_cohort
  FROM pg_catalog.unnest(p_isolated) AS isolated(source);

  IF pg_catalog.cardinality(p_unsupported) > 0 THEN
    INSERT INTO arena.leaderboard_publication_unsupported_sources
      (season_id, score_cohort_id, filter_sources)
    VALUES (p_season, v_cohort, p_unsupported);
  END IF;

  INSERT INTO public.leaderboard_ranks
    (season_id, source, source_trader_id, rank, computed_at, rank_publication_id)
  SELECT p_season, spec.source, spec.source || '-' || trader.n,
         (pg_catalog.row_number() OVER ())::integer, v_sealed_at, v_cohort
  FROM pg_catalog.jsonb_to_recordset(p_spec) AS spec(source text, rows integer)
  CROSS JOIN LATERAL pg_catalog.generate_series(1, spec.rows) AS trader(n);

  INSERT INTO arena.leaderboard_rank_season_mutation_fences VALUES (p_season, 1);
  INSERT INTO arena.leaderboard_rank_mutation_fences
  SELECT p_season, spec.source, 1
  FROM pg_catalog.jsonb_to_recordset(p_spec) AS spec(source text);

  INSERT INTO public.leaderboard_source_freshness
  SELECT p_season, spec.source,
         v_now - pg_catalog.make_interval(secs => spec.age_hours * 3600),
         v_sealed_at, v_cohort, 1, spec.rows,
         pg_catalog.md5(spec.source) || pg_catalog.md5(p_season)
  FROM pg_catalog.jsonb_to_recordset(p_spec)
    AS spec(source text, age_hours double precision, rows integer);

  INSERT INTO arena.leaderboard_rank_publications
  SELECT v_cohort, p_season, pg_catalog.count(*)::integer,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'source', freshness.source,
           'source_as_of', pg_catalog.to_char(
             freshness.source_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'recorded_at', pg_catalog.to_char(
             freshness.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'score_cohort_id', freshness.score_cohort_id,
           'rank_mutation_seq', freshness.rank_mutation_seq,
           'published_rank_count', freshness.published_rank_count,
           'published_identity_sha256', freshness.published_identity_sha256
         )),
         v_sealed_at
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season;

  INSERT INTO arena.public_ranked_leaderboard_serving_heads
  SELECT p_season, v_cohort, 1, v_now + interval '40 hours',
         pg_catalog.array_agg(freshness.source ORDER BY freshness.source COLLATE "C"),
         v_sealed_at
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season;

  INSERT INTO arena.public_ranked_leaderboard_serving_sources
  SELECT freshness.season_id, freshness.source, freshness.score_cohort_id,
         freshness.source_as_of, freshness.recorded_at, freshness.rank_mutation_seq,
         freshness.published_rank_count, freshness.published_identity_sha256
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season;

  INSERT INTO arena.leaderboard_rank_publication_source_evidence
  SELECT v_cohort, p_season, freshness.source, 'attempt_bound'
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season;
END
$$;
SQL

{
  statement_of "$MIGRATIONS/20261122201611_row_eligibility_roi_pnl_only.sql" \
    'CREATE OR REPLACE FUNCTION arena.leaderboard_rank_row_is_public_eligible(' '$function$;'
  echo 'ALTER FUNCTION arena.leaderboard_rank_row_is_public_eligible(public.leaderboard_ranks, timestamptz) OWNER TO postgres;'
  echo 'REVOKE ALL ON FUNCTION arena.leaderboard_rank_row_is_public_eligible(public.leaderboard_ranks, timestamptz) FROM PUBLIC;'
  statement_of "$MIGRATIONS/20260816151614_public_ranked_leaderboard.sql" \
    'CREATE FUNCTION arena.public_ranked_leaderboard_row_is_eligible(' ') TO anon, authenticated, service_role;'
} >"$TMP_ROOT/eligibility.sql"
psql_as postgres -q -f "$TMP_ROOT/eligibility.sql" >/dev/null

# The definitions in force before this migration, taken from their migrations.
{
  statement_of "$GATE_MIGRATION" \
    'CREATE FUNCTION arena.public_ranked_leaderboard_serving_seasons(' \
    '  TO anon, authenticated, service_role;'
  statement_of "$WINDOW_FLAGS_MIGRATION" \
    'CREATE OR REPLACE VIEW public.public_ranked_leaderboard' \
    '  );'
  echo "ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;"
  echo "GRANT SELECT ON public.public_ranked_leaderboard TO anon, authenticated, service_role;"
  statement_of "$SEALED_READERS_MIGRATION" \
    'CREATE OR REPLACE FUNCTION arena.public_sealed_rank_sources()' \
    'GRANT EXECUTE ON FUNCTION arena.public_sealed_rank_sources() TO service_role;'
  statement_of "$EVIDENCE_MIGRATION" \
    'CREATE OR REPLACE VIEW public.public_ranked_leaderboard_source_evidence' \
    '  TO anon, authenticated, service_role;'
} >"$TMP_ROOT/before.sql"
psql_as postgres -q -f "$TMP_ROOT/before.sql" >/dev/null
psql_as postgres -q -f "$VISIBLE_MIGRATION" >/dev/null



psql_as postgres -q -f "$STALE_MIGRATION" >/dev/null
psql_as postgres -q -f "$INLINE_MIGRATION" >/dev/null
echo "ok: the 20261127104836 view and policy are installed"

scalar() { psql_as postgres -Atqc "$1"; }
prosrc_sha() {
  scalar "SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex')
            FROM pg_proc WHERE oid = to_regprocedure('$1')"
}
expect_failure() {
  local label="$1" pattern="$2" file="$3" output
  if output="$(psql_as postgres -q -f "$file" 2>&1)"; then
    echo "$label: expected failure, succeeded" >&2
    exit 1
  fi
  if ! grep -q -- "$pattern" <<<"$output"; then
    echo "$label: expected '$pattern', got: $output" >&2
    exit 1
  fi
  echo "ok: $label"
}

column_count() {
  scalar "SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0"
}
last_columns() {
  scalar "SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
            FROM (SELECT attname, atttypid, atttypmod, attnum FROM pg_attribute
                   WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0
                   ORDER BY attnum DESC LIMIT 3) AS tail"
}
column_shape() {
  scalar "SELECT coalesce(min(format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || a.atthasdef), 'absent')
                 || '|' || count(*)
            FROM pg_attribute a
           WHERE a.attname = 'roi_basis' AND NOT a.attisdropped
             AND a.attrelid IN (SELECT 'public.leaderboard_ranks'::regclass
                                UNION ALL SELECT inhrelid FROM pg_inherits
                                 WHERE inhparent = 'public.leaderboard_ranks'::regclass)"
}
view_def() { scalar "SELECT pg_get_viewdef('public.public_ranked_leaderboard'::regclass)"; }
view_shape() {
  scalar "
    SELECT pg_get_userbyid(c.relowner) || '|' || array_to_string(c.reloptions, ',') || '|' ||
           coalesce(array_to_string(c.relacl, ','), '') || '|' ||
           coalesce(obj_description(c.oid, 'pg_class'), '')
      FROM pg_class c WHERE c.oid = 'public.public_ranked_leaderboard'::regclass"
}
gate_catalog() {
  scalar "
    SELECT (SELECT count(*) FROM pg_trigger) || '|' ||
           (SELECT string_agg(a.attrelid::regclass || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ','
                              ORDER BY a.attrelid::regclass::text, a.attnum)
              FROM pg_attribute a
             WHERE a.attrelid IN ('arena.sources'::regclass, 'arena.leaderboard_snapshots'::regclass)
               AND a.attnum > 0 AND NOT a.attisdropped)"
}
# Every served row equals the snapshot (both without roi_basis), and none
# carries a basis.
served_unchanged() {
  psql_as anon -Atqc "
    SELECT ((SELECT jsonb_agg(to_jsonb(v) - 'roi_basis' ORDER BY v.season_id, v.rank)
               FROM public.public_ranked_leaderboard AS v)
             = (SELECT jsonb_agg(r - 'roi_basis' ORDER BY i)
                  FROM fixture.served_before, jsonb_array_elements(rows) WITH ORDINALITY AS e(r, i)))
           || '|' || (SELECT count(*) FROM public.public_ranked_leaderboard WHERE roi_basis IS NOT NULL)" |
    sed 's/true/t/;s/false/f/'
}
served_equal() {
  psql_as anon -Atqc "
    SELECT (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.season_id, v.rank)
              FROM public.public_ranked_leaderboard AS v) = (SELECT rows FROM fixture.served_before)" |
    sed 's/true/t/;s/false/f/'
}
snapshot_served() {
  psql_as postgres -q -c "TRUNCATE fixture.served_before"
  psql_as anon -q -c "INSERT INTO fixture.served_before
    SELECT jsonb_agg(to_jsonb(v) ORDER BY v.season_id, v.rank) FROM public.public_ranked_leaderboard AS v"
}

# --- the 20261129122802 view (main today) ------------------------------------------
# The other table the ingest worker startup gate pins, as the score-rows
# fixtures declare it: its catalog must not change.
psql_as postgres -q -c "CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint)"
psql_as postgres -q -f "$BASIS_MIGRATION" >/dev/null
assert_equal "the 38-column 20261129122802 view is installed" "38" "$(column_count)"

SPEC='[{"source":"s01","age_hours":3,"rows":40},{"source":"s02","age_hours":5,"rows":25}]'
for season in 7D 30D 90D; do seal "$season" "$SPEC"; done
psql_as postgres -q <<'SQL'
UPDATE public.leaderboard_ranks
   SET arena_score = 100 - rank::numeric / 10, roi = 10, pnl = 100,
       score_completeness = 'minimal', metrics_estimated = false, is_outlier = false,
       score_factors = CASE WHEN rank % 3 = 0 THEN '{"idle_window": true}'::jsonb ELSE '{}'::jsonb END;
UPDATE public.leaderboard_ranks SET win_rate = 50, score_completeness = 'partial' WHERE rank % 4 = 0;
UPDATE public.leaderboard_ranks SET roi = NULL WHERE rank % 11 = 0;
GRANT USAGE ON SCHEMA fixture TO anon;
CREATE TABLE fixture.served_before (rows jsonb);
GRANT INSERT, SELECT ON fixture.served_before TO anon;
SQL
snapshot_served
assert_equal "the base view serves the sealed fixture seasons (3 x 65 minus 15 without ROI)" "180" \
  "$(psql_as anon -Atqc "SELECT jsonb_array_length(rows) FROM fixture.served_before")"

VIEW_SHAPE_BEFORE="$(view_shape)"
VIEW_DEF_BASE="$(view_def)"
GATE_BEFORE="$(gate_catalog)"

# --- refusal: before rank_board and pnl_currency exist ---------------------------------
expect_failure "20261204221302 refuses a table without rank_board and pnl_currency" \
  'roi_basis requires rank_board' "$MIGRATION"

# --- the 40-column view production holds ------------------------------------------------
{
  echo "SET search_path = pg_catalog, pg_temp;"
  echo "ALTER TABLE public.leaderboard_ranks ADD COLUMN rank_board text;"
  statement_of "$BASIS_MIGRATION" 'CREATE OR REPLACE VIEW public.public_ranked_leaderboard' '  );' |
    sed 's/^  rank_row\.win_rate_basis$/  rank_row.win_rate_basis,\n  rank_row.rank_board/'
} >"$TMP_ROOT/rank-board.sql"
psql_as postgres -q -f "$TMP_ROOT/rank-board.sql" >/dev/null
psql_as postgres -q -f "$PNL_CURRENCY_MIGRATION" >/dev/null
assert_equal "the 40-column 20261130224628 view is installed" \
  "40|win_rate_basis:text,rank_board:text,pnl_currency:text" "$(column_count)|$(last_columns)"
snapshot_served
VIEW_SHAPE_BEFORE="$(view_shape)"
VIEW_DEF_BASE="$(view_def)"
GATE_BEFORE="$(gate_catalog)"

# --- 20261204221302 ---------------------------------------------------------------------
psql_as postgres -q -f "$MIGRATION" >/dev/null
echo "ok: 20261204221302 applies as a non-superuser owner"
assert_equal "leaderboard_ranks.roi_basis is a nullable text column without default, on every partition" \
  "text|false|false|5" "$(column_shape)"
assert_equal "the view appends roi_basis as column 41" \
  "41|rank_board:text,pnl_currency:text,roi_basis:text" "$(column_count)|$(last_columns)"
assert_equal "view owner, options, ACL and comment are unchanged" "$VIEW_SHAPE_BEFORE" "$(view_shape)"
assert_equal "every served row keeps its 40 columns and values; roi_basis is NULL on all of them" \
  "t|0" "$(served_unchanged)"
assert_equal "the row policy still runs inline on the migrated row type" \
  "$(psql_as anon -Atqc "SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '90D'")" \
  "$(scalar "SELECT count(*) FROM public.leaderboard_ranks AS r
              WHERE r.season_id = '90D' AND r.rank IS NOT NULL
                AND arena.leaderboard_rank_row_is_public_eligible(r, now())")"
VIEW_DEF_MIGRATED="$(view_def)"
psql_as postgres -q -f "$MIGRATION" >/dev/null
assert_equal "a replay of 20261204221302 changes nothing" \
  "$VIEW_SHAPE_BEFORE|41|$VIEW_DEF_MIGRATED" "$(view_shape)|$(column_count)|$(view_def)"
assert_equal "no trigger added; the startup-gate tables are unchanged" "$GATE_BEFORE" "$(gate_catalog)"

# --- a written basis reaches anon, on exactly the rows that carry it ---------------------
psql_as postgres -q -c "UPDATE public.leaderboard_ranks SET roi_basis = 'peak_open_collateral_usd'
  WHERE source = 's02' AND roi IS NOT NULL"
assert_equal "anon reads the basis on the labelled source's rows and NULL on every other row" \
  "t|0|0" "$(psql_as anon -Atqc "
     SELECT (count(*) FILTER (WHERE source = 's02' AND roi_basis = 'peak_open_collateral_usd') > 0)
            || '|' || count(*) FILTER (WHERE source = 's02' AND roi_basis IS DISTINCT FROM 'peak_open_collateral_usd')
            || '|' || count(*) FILTER (WHERE source <> 's02' AND roi_basis IS NOT NULL)
       FROM public.public_ranked_leaderboard" | sed 's/true/t/')"
psql_as postgres -q -c "UPDATE public.leaderboard_ranks SET roi_basis = NULL"

# --- rollback -------------------------------------------------------------------------
psql_as postgres -q -f "$ROLLBACK" >/dev/null
assert_equal "the rollback restores the 40-column view, its owner, options and ACL, and removes the column" \
  "$VIEW_DEF_BASE|$VIEW_SHAPE_BEFORE|40|absent|0|t" \
  "$(view_def)|$(view_shape)|$(column_count)|$(column_shape)|$(served_equal)"
psql_as postgres -q -f "$ROLLBACK" >/dev/null
echo "ok: a second run of the rollback is a no-op"
assert_equal "no trigger added; the startup-gate tables are unchanged after the rollback" \
  "$GATE_BEFORE" "$(gate_catalog)"

# --- drift refusals --------------------------------------------------------------------
psql_as postgres -q -c "ALTER TABLE public.leaderboard_ranks ADD COLUMN roi_basis integer"
expect_failure "20261204221302 refuses a roi_basis column of another type" \
  'roi_basis exists with an unexpected shape' "$MIGRATION"
psql_as postgres -q -c "ALTER TABLE public.leaderboard_ranks DROP COLUMN roi_basis"

psql_as postgres -q <<'SQL'
DO $$
BEGIN
  EXECUTE 'CREATE OR REPLACE VIEW public.public_ranked_leaderboard '
    || 'WITH (security_barrier = true, security_invoker = false) AS '
    || replace(pg_get_viewdef('public.public_ranked_leaderboard'::regclass),
               'rank_row.rank IS NOT NULL', 'rank_row.rank > 0');
END
$$;
SQL
expect_failure "20261204221302 refuses a view someone else changed" \
  'is not the accepted 40-column view' "$MIGRATION"
psql_as postgres -q -c "CREATE OR REPLACE VIEW public.public_ranked_leaderboard
  WITH (security_barrier = true, security_invoker = false) AS $VIEW_DEF_BASE"
assert_equal "the base view is back" "$VIEW_DEF_BASE|$VIEW_SHAPE_BEFORE" "$(view_def)|$(view_shape)"

psql_as postgres -q -f "$MIGRATION" >/dev/null
assert_equal "the migration applies again after the rollback" "41|t|0" \
  "$(column_count)|$(served_unchanged)"
assert_equal "no trigger added; the startup-gate tables are unchanged at the end" \
  "$GATE_BEFORE" "$(gate_catalog)"

echo "PASS: roi_basis migration 20261204221302 and its rollback"
