#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261129122802_leaderboard_ranks_win_rate_basis and
# 20261129122803_publication_score_rows_win_rate_basis (#630), and for both
# rollback files.
#
#   rows   - publication score rows @6 carry win_rate_basis from
#            trader_stats.extras only for a published win rate and a lower-case
#            identifier string; NULL for a row without a basis, without a
#            published win rate (unattested trader_stats value, derived board
#            headline without evidence), or with a malformed basis (mixed case,
#            a number). @6 minus the new key equals @5, row for row.
#   view   - leaderboard_ranks gains a nullable text column; the public view
#            appends it as column 38. The 37 existing columns of every served
#            row are unchanged, owner/options/ACL are unchanged, every
#            existing row serves NULL, and anon can read the column.
#   write  - the scoring worker's exact upsert (WRITE_SQL in
#            lib/rankings/publication/publish-season.ts) writes score rows @6
#            into the migrated table; the cohort is ranked and sealed; anon
#            reads 'profitable_days' on the OKX rows that carry it and NULL on
#            the others.
#   gate   - no trigger is added and the catalog of the tables the ingest
#            worker startup gate pins (arena.sources, arena.leaderboard_snapshots)
#            is unchanged.
#   replay - both migrations replay as no-ops; a drifted score-rows body or a
#            win_rate_basis column of another type is refused.
#   rollback - 122803's rollback restores @5 byte for byte (sha) and the score
#            rows; 122802's rollback recreates the 104836 view with the same
#            definition, owner, options and ACL and removes the column; both
#            are no-ops on a second run; both migrations apply again after.
# The migrations run as a non-superuser owner. Isolated cluster on a private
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
ROWS5_MIGRATION="$MIGRATIONS/20261128214042_derived_board_publication_read_side.sql"
COLUMN_MIGRATION="$MIGRATIONS/20261129122802_leaderboard_ranks_win_rate_basis.sql"
ROWS6_MIGRATION="$MIGRATIONS/20261129122803_publication_score_rows_win_rate_basis.sql"
COLUMN_ROLLBACK="$ROLLBACKS/20261129122802_leaderboard_ranks_win_rate_basis.rollback.sql"
ROWS6_ROLLBACK="$ROLLBACKS/20261129122803_publication_score_rows_win_rate_basis.rollback.sql"
PUBLISHER="$ROOT_DIR/lib/rankings/publication/publish-season.ts"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
ROWS5_SHA=9ea377853a00fb68b3fefee1be492fe54f90f1566ce4513c4a566e39aeaa7917
ROWS6_SHA=f1194b36fe766af70f819231784e10e4e704ba09b72b6fc8c3dcd8538c5f27a1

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

TMP_ROOT="$(mktemp -d /tmp/win-rate-basis-pg17.XXXXXX)"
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

# --- publication score rows @5 on the tables it reads --------------------------
psql_as postgres -q <<'SQL'
CREATE TABLE arena.traders (
  id bigint PRIMARY KEY, source_id int NOT NULL, exchange_trader_id text NOT NULL,
  trader_kind text, nickname text, avatar_url_mirror text, avatar_url_origin text
);
CREATE TABLE arena.trader_stats (
  trader_id bigint NOT NULL, timeframe smallint NOT NULL,
  roi numeric, pnl numeric, win_rate numeric, mdd numeric, sharpe numeric,
  copier_count int, total_positions int, extras jsonb NOT NULL DEFAULT '{}',
  evidence_raw_object_id bigint, evidence_source_run_id text,
  evidence_metrics text[] NOT NULL DEFAULT '{}', profile_evidence_metrics text[],
  profile_evidence_attempt_seq bigint,
  PRIMARY KEY (trader_id, timeframe)
);
CREATE TABLE arena.leaderboard_snapshots (
  id bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL,
  scraped_at timestamptz NOT NULL, count_check_passed boolean NOT NULL,
  is_derived boolean NOT NULL DEFAULT false, raw_object_id bigint
);
CREATE TABLE arena.leaderboard_entries (
  scraped_at timestamptz NOT NULL, snapshot_id bigint NOT NULL, trader_id bigint NOT NULL,
  rank int, headline_roi numeric, headline_pnl numeric, headline_win_rate numeric,
  PRIMARY KEY (scraped_at, snapshot_id, trader_id)
);
CREATE TABLE arena.leaderboard_acquisition_attempts (
  attempt_seq bigint PRIMARY KEY, source_id int NOT NULL, timeframe smallint NOT NULL
);
CREATE TABLE arena.leaderboard_acquisition_outcomes (
  attempt_seq bigint PRIMARY KEY, source_run_id text, source_payload_raw_object_id bigint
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
SQL
{
  echo "SET search_path = pg_catalog, pg_temp;"
  statement_of "$ROWS5_MIGRATION" 'CREATE OR REPLACE FUNCTION arena.publication_score_rows_json(' '$function$;'
  echo "ALTER FUNCTION arena.publication_score_rows_json(text, int, int) OWNER TO postgres;"
  echo "REVOKE ALL ON FUNCTION arena.publication_score_rows_json(text, int, int) FROM PUBLIC, anon, authenticated, service_role;"
} >"$TMP_ROOT/rows5.sql"
psql_as postgres -q -f "$TMP_ROOT/rows5.sql" >/dev/null
assert_equal "the fixture holds the reviewed publication score rows @5" "$ROWS5_SHA" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')"

# okx_futures (id 901): a native 90D board bound to run-90, and a derived 7D
# board without entry evidence.
#   OKX-1 headline 61, basis profitable_days                 -> profitable_days
#   OKX-2 no headline, board-attested stats 40, basis         -> profitable_days
#   OKX-3 headline 55, no basis                               -> NULL
#   OKX-4 no headline, unattested stats 30, basis             -> NULL (no win rate)
#   OKX-5 headline 50, basis 'Profitable Days'                -> NULL (malformed)
#   OKX-6 headline 50, basis the number 1                     -> NULL (malformed)
#   OKX-7 headline 50, no trader_stats row                    -> NULL
#   OKX-8 headline 50, basis income_events                    -> income_events
#   7D derived: OKX-1 headline 70 unproven, basis             -> NULL (no win rate)
psql_as postgres -q <<'SQL'
INSERT INTO arena.sources (id, slug, exchange_id, adapter_slug, product_type, status, serving_mode)
VALUES (901, 'okx_futures', 1, 'okx', 'futures', 'active', 'serving');
INSERT INTO arena.traders (id, source_id, exchange_trader_id, trader_kind, nickname)
SELECT n, 901, 'OKX-' || n, 'human', 'okx ' || n FROM generate_series(1, 8) AS n;
INSERT INTO arena.leaderboard_snapshots VALUES
  (1001, 901, 90, now() - interval '1 hour', true, false, 5001),
  (2001, 901, 7, now() - interval '30 minutes', true, true, NULL);
INSERT INTO arena.leaderboard_entries
SELECT snapshot.scraped_at, snapshot.id, entry.trader_id, entry.rank, entry.roi, entry.pnl, entry.win_rate
FROM arena.leaderboard_snapshots AS snapshot
JOIN (VALUES
  (1001, 1, 1, 300::numeric, 9000::numeric, 61::numeric),
  (1001, 2, 2, 250, 8000, NULL),
  (1001, 3, 3, 200, 7000, 55),
  (1001, 4, 4, 150, 6000, NULL),
  (1001, 5, 5, 100, 5000, 50),
  (1001, 6, 6, 90, 4000, 50),
  (1001, 7, 7, 80, 3000, 50),
  (1001, 8, 8, 70, 2000, 50),
  (2001, 1, 1, 30, 900, 70)
) AS entry(snapshot_id, trader_id, rank, roi, pnl, win_rate) ON entry.snapshot_id = snapshot.id;
INSERT INTO arena.leaderboard_acquisition_attempts VALUES (1, 901, 90);
INSERT INTO arena.leaderboard_acquisition_outcomes VALUES (1, 'run-90', 5001);
INSERT INTO arena.trader_stats
  (trader_id, timeframe, win_rate, extras, evidence_raw_object_id, evidence_source_run_id, evidence_metrics)
VALUES
  (1, 90, 61, '{"win_rate_basis": "profitable_days"}', 5001, 'run-90', '{win_rate}'),
  (2, 90, 40, '{"win_rate_basis": "profitable_days"}', 5001, 'run-90', '{win_rate}'),
  (3, 90, 55, '{}', 5001, 'run-90', '{win_rate}'),
  (4, 90, 30, '{"win_rate_basis": "profitable_days"}', NULL, NULL, '{}'),
  (5, 90, 50, '{"win_rate_basis": "Profitable Days"}', 5001, 'run-90', '{win_rate}'),
  (6, 90, 50, '{"win_rate_basis": 1}', 5001, 'run-90', '{win_rate}'),
  (8, 90, 50, '{"win_rate_basis": "income_events", "sortino": 1.5}', 5001, 'run-90', '{win_rate}'),
  (1, 7, 70, '{"win_rate_basis": "profitable_days"}', NULL, NULL, '{}');
CREATE TABLE fixture.rows5 AS
SELECT '90D'::text AS season, arena.publication_score_rows_json('90D', 1000, 48) AS rows
UNION ALL
SELECT '7D', arena.publication_score_rows_json('7D', 1000, 48);
SQL
assert_equal "score rows @5: 8 rows for 90D, 1 for 7D, none carries win_rate_basis" "8|1|0" \
  "$(scalar "SELECT (SELECT jsonb_array_length(rows) FROM fixture.rows5 WHERE season = '90D') || '|' ||
                    (SELECT jsonb_array_length(rows) FROM fixture.rows5 WHERE season = '7D') || '|' ||
                    (SELECT count(*) FROM fixture.rows5, jsonb_array_elements(rows) AS r WHERE r ? 'win_rate_basis')")"

# --- served rows before ----------------------------------------------------------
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
SQL
served_json() {
  psql_as anon -Atqc "
    SELECT COALESCE(jsonb_agg(to_jsonb(v) $1 ORDER BY v.season_id, v.rank), '[]')
      FROM public.public_ranked_leaderboard AS v"
}
psql_as postgres -q -c "CREATE TABLE fixture.served_before (rows jsonb)"
psql_as postgres -q -c "GRANT INSERT, SELECT ON fixture.served_before TO anon"
psql_as anon -q -c "INSERT INTO fixture.served_before
  SELECT jsonb_agg(to_jsonb(v) ORDER BY v.season_id, v.rank) FROM public.public_ranked_leaderboard AS v"
assert_equal "the 104836 view serves the sealed fixture seasons (3 x 65 minus 15 without ROI)" "180" \
  "$(psql_as anon -Atqc "SELECT jsonb_array_length(rows) FROM fixture.served_before")"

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
VIEW_SHAPE_BEFORE="$(view_shape)"
VIEW_DEF_104836="$(scalar "SELECT pg_get_viewdef('public.public_ranked_leaderboard'::regclass)")"
GATE_BEFORE="$(gate_catalog)"

# --- 20261129122802: the column and the view -------------------------------------
psql_as postgres -q -f "$COLUMN_MIGRATION" >/dev/null
echo "ok: 20261129122802 applies as a non-superuser owner"
assert_equal "leaderboard_ranks.win_rate_basis is a nullable text column without default, on every partition" \
  "text|f|f|5" \
  "$(scalar "SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || a.atthasdef || '|' ||
                    (SELECT count(*) FROM pg_attribute p
                      WHERE p.attname = 'win_rate_basis' AND NOT p.attisdropped
                        AND p.attrelid IN (SELECT 'public.leaderboard_ranks'::regclass
                                           UNION ALL SELECT inhrelid FROM pg_inherits
                                            WHERE inhparent = 'public.leaderboard_ranks'::regclass))
               FROM pg_attribute a
              WHERE a.attrelid = 'public.leaderboard_ranks'::regclass AND a.attname = 'win_rate_basis'" | sed 's/false/f/g')"
assert_equal "the view appends win_rate_basis as column 38" "38|win_rate_basis|text" \
  "$(scalar "SELECT count(*) || '|' || (array_agg(attname ORDER BY attnum DESC))[1] || '|' ||
                    (array_agg(format_type(atttypid, atttypmod) ORDER BY attnum DESC))[1]
               FROM pg_attribute WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0")"
assert_equal "view owner, options, ACL and comment are unchanged" "$VIEW_SHAPE_BEFORE" "$(view_shape)"
assert_equal "every served row keeps its 37 columns and values; win_rate_basis is NULL on all of them" \
  "t|0" \
  "$(psql_as anon -Atqc "
     SELECT ((SELECT jsonb_agg(to_jsonb(v) - 'win_rate_basis' ORDER BY v.season_id, v.rank)
                FROM public.public_ranked_leaderboard AS v) = (SELECT rows FROM fixture.served_before))
            || '|' || (SELECT count(*) FROM public.public_ranked_leaderboard WHERE win_rate_basis IS NOT NULL)" | sed 's/true/t/')"
assert_equal "the row policy still runs inline on the migrated row type" \
  "$(psql_as anon -Atqc "SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '90D'")" \
  "$(scalar "SELECT count(*) FROM public.leaderboard_ranks AS r
              WHERE r.season_id = '90D' AND r.rank IS NOT NULL
                AND arena.leaderboard_rank_row_is_public_eligible(r, now())")"
psql_as postgres -q -f "$COLUMN_MIGRATION" >/dev/null
assert_equal "a replay of 20261129122802 changes nothing" \
  "$VIEW_SHAPE_BEFORE|38" \
  "$(view_shape)|$(scalar "SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0")"

# --- 20261129122803: score rows @6 ----------------------------------------------
psql_as postgres -q -f "$ROWS6_MIGRATION" >/dev/null
echo "ok: 20261129122803 applies as a non-superuser owner"
assert_equal "the score rows body is @6, owned by postgres, executable by no API role" \
  "$ROWS6_SHA|postgres|f|f|f" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')|$(scalar "
     SELECT pg_get_userbyid(proowner) || '|' ||
            has_function_privilege('anon', oid, 'EXECUTE') || '|' ||
            has_function_privilege('authenticated', oid, 'EXECUTE') || '|' ||
            has_function_privilege('service_role', oid, 'EXECUTE')
       FROM pg_proc WHERE oid = 'arena.publication_score_rows_json(text,integer,integer)'::regprocedure" | sed 's/false/f/g')"
rows_match_5() {
  scalar "
    SELECT bool_and(
             (SELECT jsonb_agg(element - 'win_rate_basis' ORDER BY position)
                FROM jsonb_array_elements(arena.publication_score_rows_json(before.season, 1000, 48))
                     WITH ORDINALITY AS row_value(element, position)) = before.rows)
      FROM fixture.rows5 AS before" | sed 's/true/t/; s/false/f/'
}
assert_equal "@6 minus win_rate_basis equals @5, row for row (90D and 7D)" "t" "$(rows_match_5)"
assert_equal "every @6 row has the key (the columnar bundle needs one key set)" "9" \
  "$(scalar "SELECT count(*) FROM fixture.rows5 AS before,
                    jsonb_array_elements(arena.publication_score_rows_json(before.season, 1000, 48)) AS r
              WHERE r ? 'win_rate_basis'")"
assert_equal "win_rate_basis per row" \
  "90D:OKX-1:61:profitable_days,90D:OKX-2:40:profitable_days,90D:OKX-3:55:null,90D:OKX-4:-:null,90D:OKX-5:50:null,90D:OKX-6:50:null,90D:OKX-7:50:null,90D:OKX-8:50:income_events,7D:OKX-1:-:null" \
  "$(scalar "
     SELECT string_agg(before.season || ':' || (r->>'trader_key') || ':' || COALESCE(r->>'win_rate', '-') || ':' ||
                       COALESCE(r->>'win_rate_basis', 'null'), ',' ORDER BY before.season DESC, r->>'trader_key')
       FROM fixture.rows5 AS before,
            jsonb_array_elements(arena.publication_score_rows_json(before.season, 1000, 48)) AS r")"
psql_as postgres -q -f "$ROWS6_MIGRATION" >/dev/null
assert_equal "a replay of 20261129122803 changes nothing" "$ROWS6_SHA" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')"
assert_equal "no trigger added; the startup-gate tables are unchanged" "$GATE_BEFORE" "$(gate_catalog)"

# --- the scoring worker's upsert writes @6 rows; the cohort is sealed -------------
WRITE_SQL="$(PUBLISHER="$PUBLISHER" python3 -c "
import os, re
text = open(os.environ['PUBLISHER']).read()
match = re.search(r'const WRITE_SQL = \x60(.*?)\x60', text, re.S)
print(match.group(1))")"
grep -q 'win_rate_basis' <<<"$WRITE_SQL"
# The publisher also writes the column 20261130224628 adds (#802); this proof
# stops before that migration, so only the table column is added here.
psql_as postgres -q -c 'ALTER TABLE public.leaderboard_ranks ADD COLUMN pnl_currency text' >/dev/null
# The publisher's upsert also names roi_basis (20261204221302, #1033).
psql_as postgres -q -c 'ALTER TABLE public.leaderboard_ranks ADD COLUMN roi_basis text' >/dev/null
psql_as postgres -q <<SQL
CREATE FUNCTION fixture.seal_written(p_season text, p_cohort uuid)
RETURNS void LANGUAGE plpgsql AS \$\$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sealed_at timestamptz := pg_catalog.clock_timestamp() - interval '10 minutes';
BEGIN
  -- rerank: the cohort by score; rows of earlier cohorts leave the season.
  DELETE FROM public.leaderboard_ranks
   WHERE season_id = p_season AND rank_publication_id IS DISTINCT FROM p_cohort;
  UPDATE public.leaderboard_ranks AS r SET rank = ranked.n
    FROM (SELECT id, (row_number() OVER (ORDER BY arena_score DESC, id))::integer AS n
            FROM public.leaderboard_ranks WHERE season_id = p_season) AS ranked
   WHERE r.id = ranked.id AND r.season_id = p_season;
  DELETE FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.leaderboard_rank_season_mutation_fences WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_sources WHERE season_id = p_season;
  DELETE FROM arena.public_ranked_leaderboard_serving_heads WHERE season_id = p_season;
  DELETE FROM fixture.expected WHERE season_id = p_season;
  INSERT INTO fixture.expected
  SELECT DISTINCT p_season, source FROM public.leaderboard_ranks WHERE season_id = p_season;
  INSERT INTO arena.leaderboard_rank_season_mutation_fences VALUES (p_season, 1);
  INSERT INTO arena.leaderboard_rank_mutation_fences
  SELECT DISTINCT p_season, source, 1 FROM public.leaderboard_ranks WHERE season_id = p_season;
  INSERT INTO public.leaderboard_source_freshness
  SELECT p_season, source, v_now - interval '1 hour', v_sealed_at, p_cohort, 1, count(*),
         pg_catalog.md5(source) || pg_catalog.md5(p_season)
    FROM public.leaderboard_ranks WHERE season_id = p_season GROUP BY source;
  INSERT INTO arena.leaderboard_rank_publications
  SELECT p_cohort, p_season, count(*)::integer,
         jsonb_agg(jsonb_build_object(
           'source', source,
           'source_as_of', to_char(source_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'recorded_at', to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
           'score_cohort_id', score_cohort_id,
           'rank_mutation_seq', rank_mutation_seq,
           'published_rank_count', published_rank_count,
           'published_identity_sha256', published_identity_sha256)),
         v_sealed_at
    FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  INSERT INTO arena.public_ranked_leaderboard_serving_heads
  SELECT p_season, p_cohort, 1, v_now + interval '40 hours',
         array_agg(source ORDER BY source COLLATE "C"), v_sealed_at
    FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  INSERT INTO arena.public_ranked_leaderboard_serving_sources
  SELECT season_id, source, score_cohort_id, source_as_of, recorded_at, rank_mutation_seq,
         published_rank_count, published_identity_sha256
    FROM public.leaderboard_source_freshness WHERE season_id = p_season;
  INSERT INTO arena.leaderboard_rank_publication_source_evidence
  SELECT p_cohort, p_season, source, 'attempt_bound'
    FROM public.leaderboard_source_freshness WHERE season_id = p_season;
END
\$\$;
-- The score rows @6 as the publisher writes them (score_completeness follows
-- the written win rate and drawdown, as the row policy requires).
CREATE TABLE fixture.written AS
SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
         'source', r->>'platform', 'source_type', 'futures', 'source_trader_id', r->>'trader_key',
         'arena_score', 90 - (r->>'board_rank')::numeric, 'roi', (r->>'roi_pct')::numeric,
         'pnl', (r->>'pnl_usd')::numeric, 'win_rate', (r->>'win_rate')::numeric,
         'win_rate_basis', r->>'win_rate_basis', 'max_drawdown', NULL,
         'score_completeness', CASE WHEN r->>'win_rate' IS NULL THEN 'minimal' ELSE 'partial' END,
         'is_outlier', false, 'metrics_estimated', false)) AS rows
FROM pg_catalog.jsonb_array_elements(arena.publication_score_rows_json('90D', 1000, 48)) AS r;
SELECT rows AS written FROM fixture.written \gset
PREPARE write_ranks(jsonb, text, timestamptz, uuid) AS
$WRITE_SQL;
EXECUTE write_ranks(:'written'::jsonb, '90D', pg_catalog.now(),
                    '00000000-0000-4000-8000-000000000630');
-- The upsert path (ON CONFLICT DO UPDATE) carries the column too.
EXECUTE write_ranks(:'written'::jsonb, '90D', pg_catalog.now(),
                    '00000000-0000-4000-8000-000000000630');
SELECT fixture.seal_written('90D', '00000000-0000-4000-8000-000000000630') \gset
SQL
assert_equal "anon reads the sealed OKX rows with their basis" \
  "OKX-1:profitable_days,OKX-2:profitable_days,OKX-3:null,OKX-4:null,OKX-5:null,OKX-6:null,OKX-7:null,OKX-8:income_events" \
  "$(psql_as anon -Atqc "
     SELECT string_agg(source_trader_id || ':' || COALESCE(win_rate_basis, 'null'), ',' ORDER BY source_trader_id)
       FROM public.public_ranked_leaderboard WHERE season_id = '90D'")"
assert_equal "the other seasons are still served unchanged" "t" \
  "$(psql_as anon -Atqc "
     SELECT (SELECT jsonb_agg(to_jsonb(v) - 'win_rate_basis' ORDER BY v.season_id, v.rank)
               FROM public.public_ranked_leaderboard AS v WHERE v.season_id <> '90D')
          = (SELECT jsonb_agg(r ORDER BY r->>'season_id', (r->>'rank')::int)
               FROM fixture.served_before, jsonb_array_elements(rows) AS r
              WHERE r->>'season_id' <> '90D')" | sed 's/true/t/')"

# --- drift refusals ---------------------------------------------------------------
sed 's/-- publication-score-rows@6 (board/-- publication-score-rows@6 (edited board/' \
  "$ROWS6_MIGRATION" | awk '/^CREATE OR REPLACE FUNCTION arena.publication_score_rows_json\(/,/^\$function\$;/' \
  >"$TMP_ROOT/drifted.sql"
psql_as postgres -q -f "$TMP_ROOT/drifted.sql" >/dev/null
expect_failure "20261129122803 refuses a drifted score-rows body" \
  'publication_score_rows_json is not the reviewed @5 body' "$ROWS6_MIGRATION"
expect_failure "its rollback refuses a drifted score-rows body too" \
  'is neither the 20261129122803 body' "$ROWS6_ROLLBACK"
awk '/^CREATE OR REPLACE FUNCTION arena.publication_score_rows_json\(/,/^\$function\$;/' \
  "$ROWS6_MIGRATION" >"$TMP_ROOT/rows6-body.sql"
psql_as postgres -q -f "$TMP_ROOT/rows6-body.sql" >/dev/null
assert_equal "the reviewed @6 body is back" "$ROWS6_SHA" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')"

# --- rollbacks ---------------------------------------------------------------------
psql_as postgres -q -f "$ROWS6_ROLLBACK" >/dev/null
assert_equal "122803's rollback restores @5 byte for byte" "$ROWS5_SHA" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')"
assert_equal "after it the score rows are exactly @5 again" "t" \
  "$(scalar "SELECT bool_and(arena.publication_score_rows_json(season, 1000, 48) = rows) FROM fixture.rows5" | sed 's/true/t/')"
psql_as postgres -q -f "$ROWS6_ROLLBACK" >/dev/null
echo "ok: a second run of 122803's rollback is a no-op"

psql_as postgres -q -f "$COLUMN_ROLLBACK" >/dev/null
assert_equal "122802's rollback restores the 104836 view, its owner, options and ACL, and removes the column" \
  "$VIEW_DEF_104836|$VIEW_SHAPE_BEFORE|37|0" \
  "$(scalar "SELECT pg_get_viewdef('public.public_ranked_leaderboard'::regclass)")|$(view_shape)|$(scalar "
     SELECT (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0)
            || '|' || (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.leaderboard_ranks'::regclass
                         AND attname = 'win_rate_basis' AND NOT attisdropped)")"
assert_equal "after it anon is served the same sealed rows without the column" \
  "8|t" \
  "$(psql_as anon -Atqc "
     SELECT (SELECT count(*) FROM public.public_ranked_leaderboard WHERE season_id = '90D') || '|' ||
            ((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.season_id, v.rank)
                FROM public.public_ranked_leaderboard AS v WHERE v.season_id <> '90D')
             = (SELECT jsonb_agg(r ORDER BY r->>'season_id', (r->>'rank')::int)
                  FROM fixture.served_before, jsonb_array_elements(rows) AS r
                 WHERE r->>'season_id' <> '90D'))" | sed 's/true/t/')"
psql_as postgres -q -f "$COLUMN_ROLLBACK" >/dev/null
echo "ok: a second run of 122802's rollback is a no-op"
assert_equal "no trigger added; the startup-gate tables are unchanged after the rollbacks" \
  "$GATE_BEFORE" "$(gate_catalog)"

psql_as postgres -q -c "ALTER TABLE public.leaderboard_ranks ADD COLUMN win_rate_basis integer"
expect_failure "20261129122802 refuses a win_rate_basis column of another type" \
  'win_rate_basis exists with an unexpected shape' "$COLUMN_MIGRATION"
psql_as postgres -q -c "ALTER TABLE public.leaderboard_ranks DROP COLUMN win_rate_basis"

psql_as postgres -q -f "$COLUMN_MIGRATION" >/dev/null
psql_as postgres -q -f "$ROWS6_MIGRATION" >/dev/null
assert_equal "both migrations apply again after the rollbacks" "$ROWS6_SHA|38|t" \
  "$(prosrc_sha 'arena.publication_score_rows_json(text,integer,integer)')|$(scalar "
     SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.public_ranked_leaderboard'::regclass AND attnum > 0")|$(rows_match_5)"

echo "PASS: win_rate_basis migrations 20261129122802 / 20261129122803 and their rollbacks"
