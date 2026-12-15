#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261215015225_public_ranked_leaderboard_data_as_of
# (#1199, step 2a) and its rollback file.
#
#   base     - the 41-column view this migration accepts is built the way
#              production got it: 20261129122802, a stand-in for 20261130114329
#              (rank_board appended), the real 20261130224628 and the real
#              20261204221302 (roi_basis). A materialized view and a plain view
#              are then built on top of it, as production has
#              (search_published_identities, 20261214214314).
#   refuse   - a view without roi_basis and a view someone changed are refused
#              and left exactly as they were.
#   view     - data_as_of is appended as column 42 (timestamptz); the first 41
#              columns keep name, type and order; owner/options/ACL/comment are
#              unchanged; every served row keeps its values; no table changes.
#   values   - a valid ISO time (with milliseconds, microseconds, no fraction)
#              is served as that instant whatever the session time zone; no
#              key, a non-string, garbage, a well-shaped impossible date
#              (Feb 30, month 13, year 0000), 'infinity', a non-Z offset and a
#              NULL score_factors are served as NULL, and no query fails.
#   replay   - the migration replays as a no-op.
#   dependents - the materialized view and the plain view keep their OIDs,
#              stay queryable and refresh after the migration and the rollback.
#   rollback - with dependents: column 42 stays as a constant NULL, nothing is
#              dropped; without dependents: the 41-column view is recreated
#              with the same definition, owner, options, ACL and comment. A
#              second run is a no-op and the migration re-applies from both.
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
ROI_BASIS_MIGRATION="$MIGRATIONS/20261204221302_leaderboard_ranks_roi_basis.sql"
MIGRATION="$MIGRATIONS/20261215015225_public_ranked_leaderboard_data_as_of.sql"
ROLLBACK="$ROLLBACKS/20261215015225_public_ranked_leaderboard_data_as_of.rollback.sql"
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

TMP_ROOT="$(mktemp -d /tmp/public-view-data-as-of-pg17.XXXXXX)"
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
# Every column of leaderboard_ranks and its partitions (the migration adds none).
table_catalog() {
  scalar "SELECT md5(string_agg(a.attrelid::regclass || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ','
                                ORDER BY a.attrelid::regclass::text, a.attnum))
            FROM pg_attribute a
           WHERE a.attnum > 0 AND NOT a.attisdropped
             AND a.attrelid IN (SELECT 'public.leaderboard_ranks'::regclass
                                UNION ALL SELECT inhrelid FROM pg_inherits
                                 WHERE inhparent = 'public.leaderboard_ranks'::regclass)"
}
# name:type of the first 41 view columns, in order.
first_41_columns() {
  scalar "SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
            FROM pg_attribute
           WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum BETWEEN 1 AND 41"
}
# The dependents' identity: OIDs of the materialized view, the plain view and
# the public view itself.
dependent_oids() {
  scalar "SELECT 'fixture.dependent_identities'::regclass::oid || ',' ||
                 'fixture.dependent_rows'::regclass::oid || ',' ||
                 'fixture.dependent_identities_key'::regclass::oid"
}
# Refreshes the materialized view and reads both dependents (as the owner).
dependents_work() {
  psql_as postgres -q -c "REFRESH MATERIALIZED VIEW CONCURRENTLY fixture.dependent_identities" >/dev/null
  scalar "SELECT (SELECT count(*) FROM fixture.dependent_identities) || '|' ||
                 (SELECT count(*) FROM fixture.dependent_rows)"
}
# Runs the rollback file and prints its NOTICE line.
rollback_notice() {
  PGOPTIONS="-c client_min_messages=notice" "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 \
    -h "$SOCKET_DIR" -p "$PORT" -U postgres -d postgres -f "$ROLLBACK" 2>&1 |
    sed -n 's/^.*NOTICE:  //p'
}
# data_as_of of the fixture rows, read by anon in a non-UTC session:
# trader=UTC instant, or trader=null.
served_data_as_of() {
  PGTZ="$1" psql_as anon -Atqc "
    SELECT string_agg(source_trader_id || '=' || coalesce(
             to_char(data_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), 'null'),
             ' ' ORDER BY rank)
      FROM public.public_ranked_leaderboard
     WHERE season_id = '90D' AND source = 's01' AND rank <= 20"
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
# Every served row equals the snapshot (both without data_as_of), and none
# carries a data time.
served_unchanged() {
  psql_as anon -Atqc "
    SELECT ((SELECT jsonb_agg(to_jsonb(v) - 'data_as_of' ORDER BY v.season_id, v.rank)
               FROM public.public_ranked_leaderboard AS v)
             = (SELECT jsonb_agg(r - 'data_as_of' ORDER BY i)
                  FROM fixture.served_before, jsonb_array_elements(rows) WITH ORDINALITY AS e(r, i)))
           || '|' || (SELECT count(*) FROM public.public_ranked_leaderboard WHERE data_as_of IS NOT NULL)" |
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

# --- the 40-column view (20261130224628) ------------------------------------------------
# The other table the ingest worker startup gate pins, as the score-rows
# fixtures declare it: its catalog must not change.
psql_as postgres -q -c "CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint)"
psql_as postgres -q -f "$BASIS_MIGRATION" >/dev/null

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

# --- refusal: before roi_basis exists ---------------------------------------------------
VIEW_DEF_40="$(view_def)"
expect_failure "20261215015225 refuses a table without roi_basis (the 40-column view)" \
  'requires leaderboard_ranks.score_factors (jsonb) and roi_basis' "$MIGRATION"
assert_equal "the refused 40-column view is untouched" "40|$VIEW_DEF_40" "$(column_count)|$(view_def)"

# --- the 41-column view production holds, with dependents -------------------------------
psql_as postgres -q -f "$ROI_BASIS_MIGRATION" >/dev/null
assert_equal "the 41-column 20261204221302 view is installed" \
  "41|rank_board:text,pnl_currency:text,roi_basis:text" "$(column_count)|$(last_columns)"
psql_as postgres -q <<'SQL'
COMMENT ON VIEW public.public_ranked_leaderboard IS 'fixture comment';
-- Dependents, as production has (search_published_identities, 20261214214314).
CREATE MATERIALIZED VIEW fixture.dependent_identities AS
  SELECT DISTINCT ranked.source, ranked.source_trader_id
    FROM public.public_ranked_leaderboard AS ranked;
CREATE UNIQUE INDEX dependent_identities_key
  ON fixture.dependent_identities (source, source_trader_id);
CREATE VIEW fixture.dependent_rows AS
  SELECT * FROM public.public_ranked_leaderboard;
SQL
snapshot_served
assert_equal "the base view serves the sealed fixture seasons (3 x 65 minus 15 without ROI)" "180" \
  "$(psql_as anon -Atqc "SELECT jsonb_array_length(rows) FROM fixture.served_before")"
VIEW_SHAPE_BEFORE="$(view_shape)"
VIEW_DEF_BASE="$(view_def)"
FIRST_41_BEFORE="$(first_41_columns)"
GATE_BEFORE="$(gate_catalog)"
TABLE_BEFORE="$(table_catalog)"
DEPENDENTS_BEFORE="$(dependent_oids)"
assert_equal "the dependents read the base view (60 identities, 180 rows)" "60|180" "$(dependents_work)"

# --- refusal: a view someone changed ----------------------------------------------------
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
VIEW_DEF_DRIFTED="$(view_def)"
expect_failure "20261215015225 refuses a 41-column view someone else changed" \
  'is not the accepted 41-column view' "$MIGRATION"
assert_equal "the refused drifted view is untouched" "41|$VIEW_DEF_DRIFTED" "$(column_count)|$(view_def)"
psql_as postgres -q -c "CREATE OR REPLACE VIEW public.public_ranked_leaderboard
  WITH (security_barrier = true, security_invoker = false) AS $VIEW_DEF_BASE"
assert_equal "the base view is back" "$VIEW_DEF_BASE|$VIEW_SHAPE_BEFORE" "$(view_def)|$(view_shape)"

psql_as postgres -q -c "ALTER VIEW public.public_ranked_leaderboard SET (security_barrier = false)"
expect_failure "20261215015225 refuses a view whose options changed" 'options changed' "$MIGRATION"
# CREATE OR REPLACE writes both options back in their original order.
psql_as postgres -q -c "CREATE OR REPLACE VIEW public.public_ranked_leaderboard
  WITH (security_barrier = true, security_invoker = false) AS $VIEW_DEF_BASE"
assert_equal "the options are back" "$VIEW_SHAPE_BEFORE" "$(view_shape)"

# --- 20261215015225 ---------------------------------------------------------------------
psql_as postgres -q -f "$MIGRATION" >/dev/null
echo "ok: 20261215015225 applies as a non-superuser owner"
assert_equal "the view appends data_as_of as column 42, timestamptz" \
  "42|pnl_currency:text,roi_basis:text,data_as_of:timestamp with time zone" "$(column_count)|$(last_columns)"
assert_equal "the first 41 columns keep their names, types and order" "$FIRST_41_BEFORE" "$(first_41_columns)"
assert_equal "view owner, options, ACL and comment are unchanged" "$VIEW_SHAPE_BEFORE" "$(view_shape)"
assert_equal "every served row keeps its 41 columns and values; data_as_of is NULL without the key" \
  "t|0" "$(served_unchanged)"
assert_equal "leaderboard_ranks and its partitions gained no column" "$TABLE_BEFORE" "$(table_catalog)"
assert_equal "the row policy still runs inline on the row type" \
  "$(psql_as anon -Atqc "SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '90D'")" \
  "$(scalar "SELECT count(*) FROM public.leaderboard_ranks AS r
              WHERE r.season_id = '90D' AND r.rank IS NOT NULL
                AND arena.leaderboard_rank_row_is_public_eligible(r, now())")"
assert_equal "the dependents keep their OIDs" "$DEPENDENTS_BEFORE" "$(dependent_oids)"
assert_equal "the materialized view refreshes and the plain view reads (41 columns, as created)" \
  "60|180|41" "$(dependents_work)|$(scalar "SELECT count(*) FROM pg_attribute
     WHERE attrelid = 'fixture.dependent_rows'::regclass AND attnum > 0")"
VIEW_DEF_MIGRATED="$(view_def)"
psql_as postgres -q -f "$MIGRATION" >/dev/null
assert_equal "a replay of 20261215015225 changes nothing" \
  "$VIEW_SHAPE_BEFORE|42|$VIEW_DEF_MIGRATED|$DEPENDENTS_BEFORE" \
  "$(view_shape)|$(column_count)|$(view_def)|$(dependent_oids)"
assert_equal "no trigger added; the startup-gate tables are unchanged" "$GATE_BEFORE" "$(gate_catalog)"

# --- every kind of score_factors content --------------------------------------------------
# The naive cast does raise on a well-shaped impossible date: the guard is needed.
if psql_as postgres -Atqc "SELECT '2026-02-30T07:03:21.549Z'::timestamptz" >/dev/null 2>&1; then
  echo "the unguarded cast was expected to raise on 2026-02-30" >&2
  exit 1
fi
echo "ok: an unguarded ::timestamptz raises on 2026-02-30T07:03:21.549Z"
psql_as postgres -q <<'SQL'
CREATE TABLE fixture.cases (n integer PRIMARY KEY, score_factors jsonb);
INSERT INTO fixture.cases VALUES
  (1,  '{"data_as_of": "2026-12-15T07:03:21.549Z"}'),             -- the writer's toISOString()
  (2,  '{"data_as_of": "2026-12-15T07:03:21.549123Z"}'),          -- microseconds
  (3,  '{"data_as_of": "2026-12-15T07:03:21Z", "idle_window": true}'), -- no fraction
  (4,  '{"idle_window": true}'),                                  -- no key
  (5,  '{"data_as_of": 1765782201549}'),                          -- a number
  (6,  '{"data_as_of": "not a time"}'),                           -- garbage
  (7,  '{"data_as_of": "2026-02-30T07:03:21.549Z"}'),             -- shape ok, no such day
  (8,  NULL),                                                     -- NULL score_factors
  (9,  '{"data_as_of": "infinity"}'),                             -- valid timestamptz input, wrong shape
  (10, '{"data_as_of": "2026-13-45T07:03:21Z"}'),                 -- shape ok, month 13
  (12, '{"data_as_of": "2026-12-15T07:03:21+08:00"}'),            -- not UTC "Z"
  (13, '{"data_as_of": {"at": "2026-12-15T07:03:21Z"}}'),         -- an object
  (14, '{"data_as_of": "0000-01-01T00:00:00Z"}'),                 -- shape ok, year zero
  (15, '{"data_as_of": "2026-12-15 07:03:21Z"}'),                 -- space instead of T
  (16, '{"data_as_of": null}'),                                   -- JSON null
  (17, '{"data_as_of": "2026-12-15T07:03:21.549Z\n"}'),           -- trailing newline
  (18, '{"data_as_of": "2026-12-15T07:03:21.5491234Z"}'),         -- 7 fractional digits
  (19, '{"data_as_of": true}'),                                   -- a boolean
  (20, '[]');                                                     -- score_factors is an array
UPDATE public.leaderboard_ranks AS r
   SET score_factors = c.score_factors
  FROM fixture.cases AS c
 WHERE r.source_trader_id = 's01-' || c.n;
SQL
EXPECTED_VALUES="s01-1=2026-12-15T07:03:21.549000Z s01-2=2026-12-15T07:03:21.549123Z s01-3=2026-12-15T07:03:21.000000Z s01-4=null s01-5=null s01-6=null s01-7=null s01-8=null s01-9=null s01-10=null s01-12=null s01-13=null s01-14=null s01-15=null s01-16=null s01-17=null s01-18=null s01-19=null s01-20=null"
assert_equal "valid ISO times are served as that instant; everything else is NULL (UTC session)" \
  "$EXPECTED_VALUES" "$(served_data_as_of UTC)"
assert_equal "the same values in an Asia/Tokyo session" "$EXPECTED_VALUES" "$(served_data_as_of Asia/Tokyo)"
assert_equal "a whole-view read, a filter and a sort on data_as_of all succeed (3 seasons x 3 valid rows)" \
  "180|9|9|s01-3" "$(psql_as anon -Atqc "
     SELECT (SELECT count(*) FROM public.public_ranked_leaderboard) || '|' ||
            (SELECT count(data_as_of) FROM public.public_ranked_leaderboard) || '|' ||
            (SELECT count(*) FROM public.public_ranked_leaderboard
              WHERE data_as_of < '2027-01-01T00:00:00Z'::timestamptz) || '|' ||
            (SELECT source_trader_id FROM public.public_ranked_leaderboard
              WHERE season_id = '7D' ORDER BY data_as_of ASC NULLS LAST, rank LIMIT 1)")"
assert_equal "idle_window is still read from the same score_factors (row 3 true, row 4 true, row 1 false)" \
  "false,true,true" "$(psql_as anon -Atqc "
     SELECT string_agg(idle_window::text, ',' ORDER BY rank) FROM public.public_ranked_leaderboard
      WHERE season_id = '90D' AND source_trader_id IN ('s01-1', 's01-3', 's01-4')")"
assert_equal "the dependents still refresh and read with every kind of content in place" \
  "60|180" "$(dependents_work)"

# --- rollback with dependents: neutralized in place, nothing dropped ---------------------
assert_equal "with dependents the rollback keeps column 42 and says so" \
  "public.public_ranked_leaderboard has dependents: neutralized in place (42 columns kept, data_as_of constant NULL)" \
  "$(rollback_notice)"
assert_equal "after it: 42 columns, same first 41, same owner/options/ACL/comment, same dependents" \
  "42|$FIRST_41_BEFORE|$VIEW_SHAPE_BEFORE|$DEPENDENTS_BEFORE" \
  "$(column_count)|$(first_41_columns)|$(view_shape)|$(dependent_oids)"
assert_equal "data_as_of is NULL on every row, rows otherwise as served (180)" "180|0" \
  "$(psql_as anon -Atqc "SELECT count(*) || '|' || count(data_as_of) FROM public.public_ranked_leaderboard")"
assert_equal "the dependents refresh and read after the rollback" "60|180" "$(dependents_work)"
assert_equal "a second run of the rollback is a no-op" \
  "public.public_ranked_leaderboard is already neutralized (data_as_of constant NULL) and has dependents; nothing to do" \
  "$(rollback_notice)"
psql_as postgres -q -f "$MIGRATION" >/dev/null
assert_equal "the migration re-applies from the neutralized view" \
  "$VIEW_DEF_MIGRATED|$VIEW_SHAPE_BEFORE|$DEPENDENTS_BEFORE|$EXPECTED_VALUES" \
  "$(view_def)|$(view_shape)|$(dependent_oids)|$(served_data_as_of UTC)"

# --- rollback without dependents: the 41-column view is recreated ------------------------
psql_as postgres -q -c "UPDATE public.leaderboard_ranks AS r
   SET score_factors = CASE WHEN r.rank % 3 = 0 THEN '{\"idle_window\": true}'::jsonb ELSE '{}'::jsonb END"
psql_as postgres -q -c "DROP MATERIALIZED VIEW fixture.dependent_identities; DROP VIEW fixture.dependent_rows"
assert_equal "without dependents the rollback recreates the 41-column view and says so" \
  "public.public_ranked_leaderboard had no dependents: restored the 41-column view" "$(rollback_notice)"
assert_equal "the 41-column view, its owner, options, ACL, comment and rows are back" \
  "$VIEW_DEF_BASE|$VIEW_SHAPE_BEFORE|41|t" "$(view_def)|$(view_shape)|$(column_count)|$(served_equal)"
assert_equal "a second run is a no-op" \
  "public.public_ranked_leaderboard is already the 41-column view; nothing to do" "$(rollback_notice)"
psql_as postgres -q -f "$MIGRATION" >/dev/null
assert_equal "the migration applies again after the full rollback" "42|t|0" \
  "$(column_count)|$(served_unchanged)"
assert_equal "no trigger added; tables unchanged at the end" "$GATE_BEFORE|$TABLE_BEFORE" \
  "$(gate_catalog)|$(table_catalog)"

echo "PASS: data_as_of view migration 20261215015225 and its rollback"
