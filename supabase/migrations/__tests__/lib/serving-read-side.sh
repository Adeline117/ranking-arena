# shellcheck shell=bash
#
# Serving read side for capture-contract registration proofs (2026-11-29 P0).
#
# Registering a capture contract puts an active+serving source into the
# expected set at once; public_ranked_leaderboard_serving_seasons requires the
# expected set to equal each sealed serving head's expected_sources, so a
# registration between two publications emptied the public leaderboard. A
# registration proof sources this file to check that its migration keeps
# every season serving.
#
# The caller defines psql_db DB ARGS... (superuser connection) and MIGRATIONS,
# and has already created arena.sources (with slug, adapter_slug, status,
# serving_mode, meta, timeframes_native, timeframes_derived) and
# arena.leaderboard_capture_contracts. serving_read_side_install then adds:
#   * the tables a sealed publication writes, in their production shape for
#     every column the readers use (created only when absent);
#   * the real readers, taken verbatim from their migrations:
#     20261118113759 (capture-gated expected set) and 20261124114140 (serving
#     seasons, served sources, isolation bound, public view). The view's
#     per-row eligibility predicate is a stand-in returning true: row policy is
#     not under test, only which seasons and sources are served.

# Prints the statements of a migration from the first line that is exactly $2
# or starts with it, through the next line that equals $3.
serving_statement_of() {
  FIRST_LINE="$2" LAST_LINE="$3" awk '
    !printing && index($0, ENVIRON["FIRST_LINE"]) == 1 { printing = 1 }
    printing { print }
    printing && $0 == ENVIRON["LAST_LINE"] { exit }
  ' "$1"
}

serving_read_side_install() {
  local db="$1"
  local expected_migration="$MIGRATIONS/20261118113759_expected_sources_require_capture_contract.sql"
  local serving_migration="$MIGRATIONS/20261124114140_stale_source_hides_only_its_own_rows.sql"
  local readers
  readers="$(mktemp "${TMPDIR:-/tmp}/serving-readers.XXXXXX")"

  psql_db "$db" -q <<'SQL'
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
END
$roles$;
CREATE SCHEMA IF NOT EXISTS serving_fixture;

CREATE TABLE IF NOT EXISTS arena.exchanges (
  id int PRIMARY KEY, slug text NOT NULL, name text NOT NULL
);
INSERT INTO arena.exchanges VALUES (1, 'fixture', 'Fixture') ON CONFLICT DO NOTHING;
ALTER TABLE arena.sources ADD COLUMN IF NOT EXISTS exchange_id int NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.leaderboard_ranks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  season_id text NOT NULL, source text NOT NULL, source_type text, source_trader_id text NOT NULL,
  rank integer, arena_score numeric, arena_score_v3 numeric, arena_score_v4 numeric,
  roi numeric, pnl numeric, win_rate numeric, max_drawdown numeric, followers integer,
  copiers integer, trades_count integer, handle text, avatar_url text,
  computed_at timestamptz NOT NULL, profitability_score numeric, risk_control_score numeric,
  execution_score numeric, score_completeness text, trading_style text,
  avg_holding_hours numeric, style_confidence numeric, sharpe_ratio numeric,
  sortino_ratio numeric, profit_factor numeric, calmar_ratio numeric, trader_type text,
  is_outlier boolean, metrics_estimated boolean, rank_change integer, is_new boolean,
  rank_publication_id uuid, score_factors jsonb
);
CREATE OR REPLACE FUNCTION arena.public_ranked_leaderboard_row_is_eligible(
  p_rank public.leaderboard_ranks, p_observed_at timestamptz
) RETURNS boolean LANGUAGE sql STABLE STRICT AS $$ SELECT true $$;

CREATE TABLE IF NOT EXISTS public.leaderboard_source_freshness (
  season_id text NOT NULL, source text NOT NULL, source_as_of timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL, score_cohort_id uuid, rank_mutation_seq bigint,
  published_rank_count integer, published_identity_sha256 text,
  PRIMARY KEY (season_id, source)
);
CREATE TABLE IF NOT EXISTS arena.leaderboard_rank_mutation_fences (
  season_id text NOT NULL, source text NOT NULL, mutation_seq bigint NOT NULL,
  PRIMARY KEY (season_id, source)
);
CREATE TABLE IF NOT EXISTS arena.leaderboard_rank_season_mutation_fences (
  season_id text PRIMARY KEY, mutation_seq bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS arena.leaderboard_rank_publications (
  id uuid PRIMARY KEY, season_id text NOT NULL, proofs jsonb NOT NULL
);
ALTER TABLE arena.leaderboard_rank_publications
  ADD COLUMN IF NOT EXISTS source_count integer,
  ADD COLUMN IF NOT EXISTS published_at timestamptz;
CREATE TABLE IF NOT EXISTS arena.public_ranked_leaderboard_serving_heads (
  season_id text PRIMARY KEY, score_cohort_id uuid NOT NULL,
  rank_mutation_epoch bigint NOT NULL, rank_valid_until timestamptz NOT NULL,
  expected_sources text[] NOT NULL, sealed_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS arena.public_ranked_leaderboard_serving_sources (
  season_id text NOT NULL, source text NOT NULL, score_cohort_id uuid NOT NULL,
  source_as_of timestamptz NOT NULL, recorded_at timestamptz NOT NULL,
  rank_mutation_seq bigint NOT NULL, published_rank_count integer NOT NULL,
  published_identity_sha256 text NOT NULL, PRIMARY KEY (season_id, source)
);
-- 20261113011058 shapes.
CREATE TABLE IF NOT EXISTS arena.leaderboard_publication_source_isolations (
  season_id text NOT NULL CHECK (season_id IN ('7D', '30D', '90D')),
  filter_source text NOT NULL CHECK (filter_source ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  reasons text[] NOT NULL CHECK (pg_catalog.cardinality(reasons) BETWEEN 1 AND 32),
  first_isolated_at timestamptz NOT NULL,
  isolated_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  score_cohort_id uuid NOT NULL,
  PRIMARY KEY (season_id, filter_source),
  CHECK (pg_catalog.isfinite(first_isolated_at) AND pg_catalog.isfinite(isolated_at)),
  CHECK (first_isolated_at <= isolated_at)
);
CREATE TABLE IF NOT EXISTS arena.leaderboard_publication_source_isolation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  season_id text NOT NULL CHECK (season_id IN ('7D', '30D', '90D')),
  filter_source text NOT NULL,
  action text NOT NULL CHECK (action IN ('isolated', 'restored')),
  reasons text[] NOT NULL DEFAULT '{}'::text[],
  score_cohort_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp()
);
-- A seal commits only with attempt-bound evidence for every proof source
-- (20261114193017's deferred trigger, when the caller has installed it).
CREATE TABLE IF NOT EXISTS arena.leaderboard_rank_publication_source_evidence (
  score_cohort_id uuid NOT NULL, season_id text NOT NULL, source text NOT NULL,
  evidence_grade text NOT NULL
);
CREATE TABLE IF NOT EXISTS arena.leaderboard_publication_unsupported_sources (
  season_id text NOT NULL, score_cohort_id uuid NOT NULL, filter_sources text[] NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (season_id, score_cohort_id)
);

-- One complete sealed publication of a season, as the seal transaction
-- leaves it: the season's current expected set (registry-derived, isolated
-- sources excluded) each with p_rows ranks; p_isolate lists sources to isolate
-- in this cohort instead (the publisher's not-fresh path).
CREATE FUNCTION serving_fixture.seal(p_season text, p_rows integer, p_isolate text[])
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_cohort uuid := pg_catalog.gen_random_uuid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sealed_at timestamptz := pg_catalog.clock_timestamp() - interval '10 minutes';
  v_sources text[];
BEGIN
  DELETE FROM public.leaderboard_ranks WHERE season_id = p_season;
  DELETE FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_season_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_sources WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_publication_source_isolations WHERE season_id = p_season;

  SELECT pg_catalog.array_agg(DISTINCT expected.filter_source ORDER BY expected.filter_source)
    INTO v_sources
    FROM public.arena_freshness_expected_sources() AS expected
   WHERE expected.season_id = p_season
     AND NOT (expected.filter_source = ANY (p_isolate));
  IF v_sources IS NULL THEN
    RAISE EXCEPTION 'fixture: season % has no expected source', p_season;
  END IF;

  INSERT INTO arena.leaderboard_publication_source_isolations
  SELECT p_season, isolated.source, ARRAY['stale'], v_sealed_at, v_sealed_at, v_cohort
  FROM pg_catalog.unnest(p_isolate) AS isolated(source);

  INSERT INTO public.leaderboard_ranks
    (season_id, source, source_trader_id, rank, computed_at, rank_publication_id)
  SELECT p_season, source.slug, source.slug || '-' || trader.n,
         (pg_catalog.row_number() OVER ())::integer, v_sealed_at, v_cohort
  FROM pg_catalog.unnest(v_sources) AS source(slug)
  CROSS JOIN LATERAL pg_catalog.generate_series(1, p_rows) AS trader(n);

  INSERT INTO arena.leaderboard_rank_season_mutation_fences VALUES (p_season, 1);
  INSERT INTO arena.leaderboard_rank_mutation_fences
  SELECT p_season, source.slug, 1 FROM pg_catalog.unnest(v_sources) AS source(slug);

  INSERT INTO public.leaderboard_source_freshness
  SELECT p_season, source.slug, v_now - interval '1 hour', v_sealed_at, v_cohort, 1, p_rows,
         pg_catalog.md5(source.slug) || pg_catalog.md5(p_season)
  FROM pg_catalog.unnest(v_sources) AS source(slug);

  INSERT INTO arena.leaderboard_rank_publication_source_evidence
    (score_cohort_id, season_id, source, evidence_grade)
  SELECT v_cohort, p_season, source.slug, 'attempt_bound'
  FROM pg_catalog.unnest(v_sources) AS source(slug);

  INSERT INTO arena.leaderboard_rank_publications (id, season_id, source_count, proofs, published_at)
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
  VALUES (p_season, v_cohort, 1, v_now + interval '40 hours', v_sources, v_sealed_at);

  INSERT INTO arena.public_ranked_leaderboard_serving_sources
  SELECT freshness.season_id, freshness.source, freshness.score_cohort_id,
         freshness.source_as_of, freshness.recorded_at, freshness.rank_mutation_seq,
         freshness.published_rank_count, freshness.published_identity_sha256
  FROM public.leaderboard_source_freshness AS freshness
  WHERE freshness.season_id = p_season;
END
$$;
SQL

  {
    echo 'SET search_path = pg_catalog, pg_temp;'
    serving_statement_of "$expected_migration" \
      'CREATE OR REPLACE FUNCTION arena.leaderboard_capture_contract_registered(' \
      'ALTER FUNCTION arena.leaderboard_capture_contract_registered(integer, text)'
    echo '  OWNER TO postgres;'
    serving_statement_of "$expected_migration" \
      'CREATE OR REPLACE FUNCTION arena.freshness_expected_sources_internal(' \
      'ALTER FUNCTION arena.freshness_expected_sources_internal(boolean) OWNER TO postgres;'
    serving_statement_of "$expected_migration" \
      'CREATE OR REPLACE FUNCTION public.arena_freshness_expected_sources()' \
      'ALTER FUNCTION public.arena_freshness_expected_sources() OWNER TO postgres;'
    serving_statement_of "$serving_migration" \
      'CREATE FUNCTION arena.rank_publication_core_sources()' \
      'ALTER FUNCTION arena.public_ranked_leaderboard_witness_is_current(timestamptz, timestamptz)'
    echo '  OWNER TO postgres;'
    serving_statement_of "$serving_migration" \
      'CREATE OR REPLACE FUNCTION arena.public_ranked_leaderboard_serving_seasons(' \
      '$function$;'
    serving_statement_of "$serving_migration" \
      'CREATE FUNCTION arena.public_ranked_leaderboard_served_sources(' \
      'ALTER FUNCTION arena.public_ranked_leaderboard_served_sources(timestamptz)'
    echo '  OWNER TO postgres;'
    serving_statement_of "$serving_migration" \
      'CREATE OR REPLACE VIEW public.public_ranked_leaderboard' \
      'ALTER VIEW public.public_ranked_leaderboard OWNER TO postgres;'
  } >"$readers"
  psql_db "$db" -q -f "$readers" >/dev/null
  rm -f "$readers"
}

# Seals season $2 in database $1 with $3 ranks per expected source; $4 is an
# optional {a,b} list of expected sources to isolate in that cohort instead.
serving_seal() {
  local empty='{}'
  local isolate="${4:-$empty}"
  psql_db "$1" -q -c \
    "SELECT serving_fixture.seal('$2', $3, '$isolate'::text[])" >/dev/null
}

# Which seasons serve and how many public rows each serves, e.g.
# "30D:12|7D:12|90D:none".
serving_state() {
  psql_db "$1" -Atqc "
    SELECT string_agg(season.season_id || ':' || COALESCE(rows.n::text, 'none'), '|'
                      ORDER BY season.season_id COLLATE \"C\")
      FROM (VALUES ('7D'), ('30D'), ('90D')) AS season(season_id)
      LEFT JOIN (
        SELECT view_row.season_id, pg_catalog.count(*) AS n
          FROM public.public_ranked_leaderboard AS view_row
         WHERE view_row.season_id IN (
           SELECT serving.season_id
             FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
               AS serving
         )
         GROUP BY view_row.season_id
      ) AS rows ON rows.season_id = season.season_id"
}
