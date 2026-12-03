#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261130122719_publication_source_idle_counts (#727)
# and its rollback, on the real public view chain of 20261127104836 (the
# fixture of win-rate-basis.pg17.sh: sealed seasons, freshness proofs, serving
# heads and witnesses).
#   before  - while the serving cohort has no record the reader returns the
#             sealed published count with idle/active NULL.
#   record  - after the recorder runs for each season's serving cohort, every
#             served source's published / idle / active counts equal what anon
#             counts in public.public_ranked_leaderboard (all rows /
#             idle_window / not idle_window), for 7D/30D/90D; a source whose
#             watermark is older than 48 hours is absent from both; a source
#             without idle rows records 0.
#   cohort  - a newly sealed cohort reads NULL idle counts until it is
#             recorded; recording it replaces the season's older cohort rows.
#   acl     - anon/authenticated execute the reader only; nobody but the owner
#             reads the table or runs the recorder; RLS is on.
#   gate    - no trigger; the catalog of the tables the worker startup gate
#             pins is unchanged.
#   replay / rollback - the migration replays; the rollback drops all three
#             objects, is a no-op the second time; the migration applies again.
# Isolated cluster on a private socket; never touches application data.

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

TMP_ROOT="$(mktemp -d /tmp/publication-idle-counts-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
LOG_FILE="$TMP_ROOT/postgres.log"
PORT="${PGPORT_OVERRIDE:-$((42000 + ($$ % 4000)))}"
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

NEW_MIGRATION="$MIGRATIONS/20261130122719_publication_source_idle_counts.sql"
NEW_ROLLBACK="$ROLLBACKS/20261130122719_publication_source_idle_counts.rollback.sql"
scalar() { psql_as postgres -Atqc "$1"; }

# Seasons: s03 is older than 48 hours (hidden by the view, absent from the
# reader); s04 has no idle row.
SPEC='[{"source":"s01","age_hours":3,"rows":40},{"source":"s02","age_hours":5,"rows":25},{"source":"s03","age_hours":60,"rows":12},{"source":"s04","age_hours":2,"rows":2}]'
for season in 7D 30D 90D; do seal "$season" "$SPEC"; done
psql_as postgres -q <<'SQL'
UPDATE public.leaderboard_ranks
   SET arena_score = 100 - rank::numeric / 10, roi = 10, pnl = 100,
       score_completeness = 'minimal', metrics_estimated = false, is_outlier = false,
       score_factors = CASE WHEN rank % 3 = 0 AND source <> 's04' THEN '{"idle_window": true}'::jsonb
                            WHEN rank % 7 = 0 THEN '{"idle_window": false}'::jsonb
                            ELSE '{}'::jsonb END;
SQL

GATE_CATALOG_SQL="SELECT (SELECT count(*) FROM pg_trigger) || '|' ||
       (SELECT string_agg(a.attrelid::regclass || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ','
                          ORDER BY a.attrelid::regclass::text, a.attnum)
          FROM pg_attribute a
         WHERE a.attrelid IN ('arena.sources'::regclass)
           AND a.attnum > 0 AND NOT a.attisdropped)"
GATE_BEFORE="$(scalar "$GATE_CATALOG_SQL")"
VIEW_DEF_BEFORE="$(scalar "SELECT md5(pg_get_viewdef('public.public_ranked_leaderboard'::regclass))")"

psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
echo "ok: 20261130122719 applies as a non-superuser owner"
assert_equal "gate: no trigger; the gate-pinned catalog and the view are unchanged" \
  "$GATE_BEFORE|$VIEW_DEF_BEFORE" \
  "$(scalar "$GATE_CATALOG_SQL")|$(scalar "SELECT md5(pg_get_viewdef('public.public_ranked_leaderboard'::regclass))")"

reader() {
  psql_as anon -Atqc "SELECT COALESCE(string_agg(source || ':' || published_rank_count || '/' ||
                                                 COALESCE(idle_rank_count::text, 'null') || '/' ||
                                                 COALESCE(active_rank_count::text, 'null'), ',' ORDER BY source), 'none')
                        FROM public.arena_published_source_rank_counts('$1')"
}
view_counts() {
  psql_as anon -Atqc "SELECT COALESCE(string_agg(source || ':' || n || '/' || idle || '/' || active, ',' ORDER BY source), 'none')
                        FROM (SELECT source, count(*) AS n,
                                     count(*) FILTER (WHERE idle_window) AS idle,
                                     count(*) FILTER (WHERE NOT idle_window) AS active
                                FROM public.public_ranked_leaderboard WHERE season_id = '$1'
                               GROUP BY source) AS per_source"
}
record() {
  scalar "SELECT arena.record_publication_source_idle_counts('$1',
            (SELECT score_cohort_id FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = '$1'))"
}

assert_equal "before: the reader serves the sealed published count, idle and active unknown" \
  "s01:40/null/null,s02:25/null/null,s04:2/null/null" "$(reader 90D)"
for season in 7D 30D 90D; do
  assert_equal "record $season: every source of the cohort's freshness proofs is recorded" "4" "$(record "$season")"
  assert_equal "record $season: published / idle / active equal the public view's counts" \
    "$(view_counts "$season")" "$(reader "$season")"
done
assert_equal "record: the counts are the expected ones (s03 stale is hidden, s04 has no idle row)" \
  "s01:40/13/27,s02:25/8/17,s04:2/0/2" "$(reader 30D)"

# A new cohort for 90D: unknown until recorded; recording replaces the old rows.
seal 90D "$SPEC"
psql_as postgres -q -c "UPDATE public.leaderboard_ranks SET arena_score = 100 - rank::numeric / 10, roi = 10, pnl = 100,
       score_completeness = 'minimal', metrics_estimated = false, is_outlier = false,
       score_factors = CASE WHEN rank % 2 = 0 THEN '{\"idle_window\": true}'::jsonb ELSE '{}'::jsonb END
 WHERE season_id = '90D'" >/dev/null
assert_equal "cohort: a newly sealed cohort reads NULL idle counts until it is recorded" \
  "s01:40/null/null,s02:25/null/null,s04:2/null/null" "$(reader 90D)"
record 90D >/dev/null
assert_equal "cohort: after recording it matches the view again" "$(view_counts 90D)" "$(reader 90D)"
assert_equal "cohort: only the season's latest cohort keeps rows (3 seasons x 4 sources)" "12|3" \
  "$(scalar "SELECT count(*) || '|' || count(DISTINCT score_cohort_id) FROM arena.leaderboard_publication_source_idle_counts")"
expect_sql_failure() {
  local label="$1" pattern="$2" role="$3" sql="$4" output
  if output="$(psql_as "$role" -Atq -c "$sql" 2>&1)"; then
    echo "$label: expected failure, succeeded" >&2
    exit 1
  fi
  if ! grep -q -- "$pattern" <<<"$output"; then
    echo "$label: expected '$pattern', got: $output" >&2
    exit 1
  fi
  echo "ok: $label"
}
expect_sql_failure "acl: anon cannot read the record table" "permission denied" anon \
  "SELECT count(*) FROM arena.leaderboard_publication_source_idle_counts"
expect_sql_failure "acl: anon cannot run the recorder" "permission denied" anon \
  "SELECT arena.record_publication_source_idle_counts('90D', gen_random_uuid())"
expect_sql_failure "record: an invalid season is refused" "invalid season or cohort" postgres \
  "SELECT arena.record_publication_source_idle_counts('1Y', gen_random_uuid())"
assert_equal "acl: reader for anon/authenticated/service_role, recorder for none; RLS on; owner postgres" \
  "ttt|fff|t|postgres|postgres" \
  "$(scalar "SELECT (has_function_privilege('anon', 'public.arena_published_source_rank_counts(text)', 'EXECUTE')::int::text
                    || has_function_privilege('authenticated', 'public.arena_published_source_rank_counts(text)', 'EXECUTE')::int::text
                    || has_function_privilege('service_role', 'public.arena_published_source_rank_counts(text)', 'EXECUTE')::int::text) || '|' ||
                   (has_function_privilege('anon', 'arena.record_publication_source_idle_counts(text,uuid)', 'EXECUTE')::int::text
                    || has_function_privilege('authenticated', 'arena.record_publication_source_idle_counts(text,uuid)', 'EXECUTE')::int::text
                    || has_function_privilege('service_role', 'arena.record_publication_source_idle_counts(text,uuid)', 'EXECUTE')::int::text) || '|' ||
                   (SELECT relrowsecurity::int::text FROM pg_class WHERE oid = 'arena.leaderboard_publication_source_idle_counts'::regclass) || '|' ||
                   pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid = 'public.arena_published_source_rank_counts(text)'::regprocedure)) || '|' ||
                   pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = 'arena.leaderboard_publication_source_idle_counts'::regclass))" \
     | sed 's/1/t/g; s/0/f/g')"

READER_90D="$(reader 90D)"
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
assert_equal "replay: the migration replays and keeps the records" "$READER_90D" "$(reader 90D)"

psql_as postgres -q -f "$NEW_ROLLBACK" >/dev/null
assert_equal "rollback: the reader, the recorder and the table are gone" "||" \
  "$(scalar "SELECT coalesce(to_regprocedure('public.arena_published_source_rank_counts(text)')::text, '') || '|' ||
                    coalesce(to_regprocedure('arena.record_publication_source_idle_counts(text,uuid)')::text, '') || '|' ||
                    coalesce(to_regclass('arena.leaderboard_publication_source_idle_counts')::text, '')")"
psql_as postgres -q -f "$NEW_ROLLBACK" >/dev/null
echo "ok: rollback: a second run is a no-op"
psql_as postgres -q -f "$NEW_MIGRATION" >/dev/null
record 90D >/dev/null
assert_equal "rollback: the migration applies again after it" "$(view_counts 90D)" "$(reader 90D)"

echo "publication-source-idle-counts PG17 proof passed"
