#!/usr/bin/env bash

# PostgreSQL 17 proof for 20261130131613_drop_zero_reference_legacy_tables and
# scripts/maintenance/archive-legacy-tables.mjs (#735), on a fixture that
# reproduces the production shape (2026-11-30): the partitioned, trigger-frozen
# trader_position_history with tph_2026_05/06, the two-level materialized view
# chain, the small legacy tables with their trigger functions and RPCs, and the
# 20261111132450 partition-convergence event trigger, whose body casts
# trader_daily_snapshots and trader_positions_live with ::regclass.
#
#  1. hazard (why those two tables are kept): dropping trader_daily_snapshots
#     breaks every later CREATE TABLE (shown, rolled back);
#  2. archive export: one encrypted custom dump per relation, verify passes, a
#     tampered file fails, and a dump restores into an empty database;
#  3. preflight refuses an unreviewed dependent view, an unarchived partition,
#     and an unreviewed routine, leaving everything in place;
#  4. apply: every target and dropped routine is gone, everything kept is
#     intact (arena.leaderboard_snapshots, score_backtest_runs, the stubs),
#     CREATE TABLE / ALTER TABLE still work and still converge legacy children;
#  5. replay is a no-op.

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIGRATION="$ROOT_DIR/supabase/migrations/20261130131613_drop_zero_reference_legacy_tables.sql"
OLD_CONVERGENCE="$ROOT_DIR/supabase/migrations/20261111132450_legacy_raw_metric_publication_isolation_hosted_role_graph.sql"
ARCHIVE="$ROOT_DIR/scripts/maintenance/archive-legacy-tables.mjs"
PG_BIN="${PG17_BIN:-/opt/homebrew/opt/postgresql@17/bin}"

for executable in initdb pg_ctl psql pg_dump pg_restore; do
  [[ -x "$PG_BIN/$executable" ]] || { echo "PostgreSQL 17 executable not found: $PG_BIN/$executable" >&2; exit 1; }
done
[[ "$("$PG_BIN/psql" --version)" == psql\ \(PostgreSQL\)\ 17.* ]] || { echo "requires PostgreSQL 17" >&2; exit 1; }

TMP_ROOT="$(mktemp -d /tmp/legacy-tables-drop-pg17.XXXXXX)"
DATA_DIR="$TMP_ROOT/data"
SOCKET_DIR="$TMP_ROOT/socket"
OUT_DIR="$TMP_ROOT/archive"
PORT="${PGPORT_OVERRIDE:-$((50000 + ($$ % 3000)))}"
mkdir -p "$SOCKET_DIR"
cleanup() {
  local code=$?
  [[ -s "$DATA_DIR/postmaster.pid" ]] && "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$TMP_ROOT"
  exit "$code"
}
trap cleanup EXIT

psql_db() { "$PG_BIN/psql" -X -v ON_ERROR_STOP=1 -h "$SOCKET_DIR" -p "$PORT" -U postgres -d "${DB:-postgres}" "$@"; }
assert_equal() { [[ "$2" == "$3" ]] || { echo "$1: expected '$2', got '$3'" >&2; exit 1; }; }
apply_migration() { PGOPTIONS="-c client_min_messages=warning" psql_db -q -f "$MIGRATION" >/dev/null; }
expect_refusal() {
  local label="$1" pattern="$2" output
  if output="$(psql_db -q -f "$MIGRATION" 2>&1)"; then echo "$label: migration was accepted" >&2; exit 1; fi
  grep -q "$pattern" <<<"$output" || { echo "$label: unexpected error: $output" >&2; exit 1; }
}
count_targets() {
  psql_db -Atqc "SELECT count(*) FROM unnest(ARRAY['public.trader_position_history','public.tph_2026_05',
    'public.tph_2026_06','public.mv_token_trader_daily_90d','public.mv_popular_tokens_90d',
    'public.rank_history','public.leaderboard_snapshots','public.leaderboard_history',
    'public.refresh_jobs','public.score_backtest_snapshots']) AS name WHERE to_regclass(name) IS NOT NULL"
}

"$PG_BIN/initdb" -D "$DATA_DIR" -A trust -U postgres --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-k $SOCKET_DIR -p $PORT -F -c listen_addresses=127.0.0.1" \
  -l "$TMP_ROOT/postgres.log" -w start >/dev/null

psql_db -q <<'SQL'
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA arena;
CREATE TABLE arena.leaderboard_snapshots (id bigint PRIMARY KEY, scraped_at timestamptz NOT NULL);
INSERT INTO arena.leaderboard_snapshots VALUES (1, now());

-- Convergence roots that stay (the old body casts every root with ::regclass).
CREATE TABLE public.trader_equity_curve (id bigint) PARTITION BY RANGE (id);
CREATE TABLE public.trader_timeseries (id bigint);
CREATE TABLE public.trader_portfolio (id bigint);
CREATE TABLE public.trader_asset_breakdown (id bigint);
CREATE TABLE public.trader_stats_detail (id bigint);
CREATE TABLE public.trader_roi_history (id bigint);
CREATE TABLE public.trader_positions_history (id bigint);
CREATE TABLE public.trader_position_summary (
  platform text, trader_key text, total_positions bigint, long_positions bigint,
  short_positions bigint, total_margin_usd numeric, total_unrealized_pnl numeric,
  updated_at timestamptz, PRIMARY KEY (platform, trader_key)
);

-- trader_position_history, frozen like production.
CREATE TABLE public.trader_position_history (
  id bigint, source text NOT NULL, source_trader_id text NOT NULL, symbol text NOT NULL,
  open_time timestamptz, close_time timestamptz, created_at timestamptz NOT NULL,
  pnl numeric, PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE TABLE public.tph_2026_05 PARTITION OF public.trader_position_history
  FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE public.tph_2026_06 PARTITION OF public.trader_position_history
  FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
INSERT INTO public.trader_position_history
SELECT g, 'bybit', 't' || (g % 7), CASE WHEN g % 2 = 0 THEN 'BTC' ELSE 'ETH' END,
       '2026-05-20'::timestamptz + g * interval '1 hour', '2026-05-21'::timestamptz + g * interval '1 hour',
       '2026-05-15'::timestamptz + g * interval '3 hours', g
  FROM generate_series(1, 200) AS g;
CREATE FUNCTION public.reject_legacy_position_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'legacy trader position history is frozen; parser-conservation projection required' USING ERRCODE = '55000'; END $$;
CREATE TRIGGER reject_legacy_position_history_before_write BEFORE INSERT OR UPDATE OR DELETE
  ON public.trader_position_history FOR EACH ROW EXECUTE FUNCTION public.reject_legacy_position_history_mutation();
CREATE TRIGGER reject_legacy_position_history_before_truncate BEFORE TRUNCATE
  ON public.trader_position_history FOR EACH STATEMENT EXECUTE FUNCTION public.reject_legacy_position_history_mutation();
CREATE FUNCTION public.create_next_tph_partition() RETURNS void LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'legacy trader position-history partition creator is retired' USING ERRCODE = '55000'; END $$;
CREATE MATERIALIZED VIEW public.mv_token_trader_daily_90d AS
  SELECT symbol, source_trader_id, date_trunc('day', close_time) AS day, sum(pnl) AS pnl
    FROM public.trader_position_history GROUP BY 1, 2, 3;
CREATE MATERIALIZED VIEW public.mv_popular_tokens_90d AS
  SELECT symbol, count(*) AS traders FROM public.mv_token_trader_daily_90d GROUP BY 1;
CREATE FUNCTION public.refresh_popular_tokens_mv() RETURNS void LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'legacy token ranking refresh is retired; authority snapshot publisher required' USING ERRCODE = '55000'; END $$;

-- Small legacy tables, their triggers and RPCs.
CREATE TABLE public.trader_daily_snapshots (platform text, trader_key text, date date, roi numeric, pnl numeric);
INSERT INTO public.trader_daily_snapshots VALUES ('bybit', 't1', '2026-07-01', 1.5, 10);
CREATE FUNCTION public.sanitize_daily_snapshot_on_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.roi IS NOT NULL AND (NEW.roi < -10000 OR NEW.roi > 10000) THEN NEW.roi := NULL; END IF; RETURN NEW; END $$;
CREATE TRIGGER trg_sanitize_daily_snapshot BEFORE INSERT OR UPDATE ON public.trader_daily_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.sanitize_daily_snapshot_on_write();
CREATE FUNCTION public.get_latest_prev_snapshots(target_platforms text[], before_date date)
RETURNS TABLE (platform text, trader_key text) LANGUAGE plpgsql AS $$
BEGIN RETURN QUERY SELECT tds.platform, tds.trader_key FROM trader_daily_snapshots tds
  WHERE tds.platform = ANY(target_platforms) AND tds.date < before_date; END $$;
CREATE FUNCTION public.cleanup_all_data_violations(p integer) RETURNS bigint LANGUAGE plpgsql AS $$
BEGIN DELETE FROM trader_daily_snapshots WHERE roi > 10000; RETURN 0; END $$;
CREATE TABLE public.trader_positions_live (platform text, trader_key text, side text);
CREATE FUNCTION public.update_position_summary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO trader_position_summary (platform, trader_key, total_positions)
  VALUES (NEW.platform, NEW.trader_key, 1) ON CONFLICT DO NOTHING; RETURN NEW; END $$;
CREATE TRIGGER trigger_update_position_summary AFTER INSERT ON public.trader_positions_live
  FOR EACH ROW EXECUTE FUNCTION public.update_position_summary();
INSERT INTO public.trader_positions_live VALUES ('bybit', 't1', 'long');
CREATE TABLE public.rank_history (source text, source_trader_id text, rank int, snapshot_date date);
INSERT INTO public.rank_history SELECT 'bybit', 't' || g, g, '2026-08-01' FROM generate_series(1, 25) g;
CREATE TABLE public.leaderboard_snapshots (id bigserial PRIMARY KEY, payload jsonb);
INSERT INTO public.leaderboard_snapshots (payload) VALUES ('{}'), ('{}');
CREATE TABLE public.leaderboard_history (id bigserial PRIMARY KEY, rank int);
CREATE TABLE public.refresh_jobs (id bigserial PRIMARY KEY, status text, locked_at timestamptz);
CREATE FUNCTION public.claim_refresh_job(p_worker_id text, p_platforms text[], p_job_types text[])
RETURNS SETOF public.refresh_jobs LANGUAGE sql AS $$ UPDATE refresh_jobs SET status = 'running' RETURNING * $$;
CREATE FUNCTION public.cleanup_old_refresh_jobs() RETURNS integer LANGUAGE plpgsql AS $$
BEGIN DELETE FROM refresh_jobs WHERE status = 'completed'; RETURN 0; END $$;
CREATE FUNCTION public.release_stale_locks() RETURNS integer LANGUAGE sql AS $$
  WITH released AS (UPDATE refresh_jobs SET status = 'pending' WHERE status = 'running' RETURNING id)
  SELECT count(*)::integer FROM released $$;
CREATE TABLE public.score_backtest_snapshots (run_date date, season text, trader_id bigint, score numeric);
CREATE TABLE public.score_backtest_runs (snapshot_date date, season text, n int);
INSERT INTO public.score_backtest_runs VALUES ('2026-08-01', '90D', 120);
CREATE FUNCTION public.snapshot_score_backtest() RETURNS integer LANGUAGE sql AS $$
  WITH ins AS (INSERT INTO public.score_backtest_snapshots VALUES (current_date, '90D', 1, 1) RETURNING 1)
  SELECT count(*)::integer FROM ins $$;
CREATE FUNCTION public.evaluate_score_backtest(p_horizon_days integer) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM min(run_date) FROM public.score_backtest_snapshots; RETURN '{}'; END $$;
SQL

# The production event trigger with its 20261111132450 body.
awk '/^CREATE OR REPLACE FUNCTION public.converge_legacy_raw_metric_partition_children\(\)/,/^\$function\$;/' \
  "$OLD_CONVERGENCE" >"$TMP_ROOT/old-convergence.sql"
psql_db -q -f "$TMP_ROOT/old-convergence.sql"
psql_db -q -c "CREATE EVENT TRIGGER legacy_raw_metric_partition_child_convergence ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE')
  EXECUTE FUNCTION public.converge_legacy_raw_metric_partition_children();"

# 1. Hazard: the old body breaks every CREATE TABLE once a root is dropped.
if psql_db -q >/dev/null 2>&1 <<'SQL'
BEGIN;
DROP TABLE public.trader_daily_snapshots;
CREATE TABLE public.hazard_probe (id int);
ROLLBACK;
SQL
then
  echo "fixture does not reproduce the event-trigger hazard" >&2; exit 1
fi
assert_equal "hazard probe rolled back" "10" "$(count_targets)"

# 2. Archive export, verify, tamper, restore.
export BACKUP_PASSPHRASE="fixture-passphrase-for-legacy-archive-0123456789"
DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/postgres" PG_BIN="$PG_BIN" \
  node "$ARCHIVE" export --out "$OUT_DIR" >"$TMP_ROOT/export.log"
assert_equal "one encrypted dump per relation" "8" "$(ls "$OUT_DIR"/*.dump.enc | wc -l | tr -d ' ')"
PG_BIN="$PG_BIN" node "$ARCHIVE" verify --manifest "$OUT_DIR/manifest.json" >/dev/null
cp "$OUT_DIR/public__rank_history.dump.enc" "$TMP_ROOT/rank_history.backup"
printf 'x' | dd of="$OUT_DIR/public__rank_history.dump.enc" bs=1 seek=100 conv=notrunc 2>/dev/null
if PG_BIN="$PG_BIN" node "$ARCHIVE" verify --manifest "$OUT_DIR/manifest.json" >/dev/null 2>&1; then
  echo "a tampered archive verified" >&2; exit 1
fi
cp "$TMP_ROOT/rank_history.backup" "$OUT_DIR/public__rank_history.dump.enc"
PG_BIN="$PG_BIN" node "$ARCHIVE" verify --manifest "$OUT_DIR/manifest.json" >/dev/null
psql_db -q -c "CREATE DATABASE restore_probe"
for relation in public__rank_history public__trader_position_history; do
  node --input-type=module -e "
    import { decryptFileToStream } from '$ROOT_DIR/scripts/maintenance/backup-critical-tier.mjs'
    import { createWriteStream } from 'node:fs'
    await decryptFileToStream('$OUT_DIR/$relation.dump.enc', createWriteStream('$TMP_ROOT/$relation.dump'), process.env.BACKUP_PASSPHRASE)
  "
  # The freeze triggers reference a routine that is not part of a table dump;
  # their creation fails in the empty probe database, the rows are what count.
  "$PG_BIN/pg_restore" -h "$SOCKET_DIR" -p "$PORT" -U postgres -d restore_probe --no-owner \
    "$TMP_ROOT/$relation.dump" 2>>"$TMP_ROOT/restore.err" || true
done
assert_equal "rank_history restores from the archive" "25" "$(DB=restore_probe psql_db -Atqc "SELECT count(*) FROM public.rank_history")"
assert_equal "trader_position_history restores with both partitions" "200" \
  "$(DB=restore_probe psql_db -Atqc "SELECT count(*) FROM public.trader_position_history")"

# 3. Preflight refusals; nothing changes.
psql_db -q -c "CREATE VIEW public.unreviewed_rank_view AS SELECT * FROM public.rank_history"
expect_refusal "dependent view" "unreviewed dependent view"
psql_db -q -c "DROP VIEW public.unreviewed_rank_view"
psql_db -q -c "CREATE TABLE public.tph_2026_07 PARTITION OF public.trader_position_history FOR VALUES FROM ('2026-07-01') TO ('2026-08-01')"
expect_refusal "unarchived partition" "unarchived trader_position_history partition"
psql_db -q -c "DROP TABLE public.tph_2026_07"
psql_db -q -c "CREATE FUNCTION public.unreviewed_reader() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM public.refresh_jobs'"
expect_refusal "unreviewed routine" "unreviewed routine"
psql_db -q -c "DROP FUNCTION public.unreviewed_reader()"
assert_equal "refusals changed nothing" "10" "$(count_targets)"

# 4. Apply.
apply_migration
assert_equal "every target is gone" "0" "$(count_targets)"
assert_equal "dropped routines are gone" "0" "$(psql_db -Atqc "SELECT count(*) FROM pg_proc WHERE proname IN
  ('claim_refresh_job','cleanup_old_refresh_jobs','release_stale_locks',
   'snapshot_score_backtest','evaluate_score_backtest')")"
assert_equal "kept objects are intact" "1|1|1|1|7" "$(psql_db -Atqc "SELECT
  (SELECT count(*) FROM arena.leaderboard_snapshots) || '|' ||
  (SELECT count(*) FROM public.score_backtest_runs) || '|' ||
  (SELECT count(*) FROM public.trader_daily_snapshots) || '|' ||
  (SELECT count(*) FROM public.trader_positions_live) || '|' ||
  (SELECT count(*) FROM pg_proc WHERE proname IN ('create_next_tph_partition','refresh_popular_tokens_mv',
     'reject_legacy_position_history_mutation','get_latest_prev_snapshots','cleanup_all_data_violations',
     'update_position_summary','sanitize_daily_snapshot_on_write'))")"
# DDL still works, and the trigger still converges a new legacy child.
psql_db -q -c "CREATE TABLE public.ddl_probe (id int)"
psql_db -q -c "ALTER TABLE public.ddl_probe ADD COLUMN note text"
psql_db -q -c "CREATE TABLE public.trader_equity_curve_p1 PARTITION OF public.trader_equity_curve FOR VALUES FROM (0) TO (10)"
assert_equal "new legacy child converged to RLS" "t" \
  "$(psql_db -Atqc "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.trader_equity_curve_p1'::regclass")"

# 5. Replay.
apply_migration
assert_equal "replay keeps everything dropped" "0" "$(count_targets)"

echo "drop zero-reference legacy tables PG17 proof passed"
