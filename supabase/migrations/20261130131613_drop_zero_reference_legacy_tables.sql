-- Migration: 20261130131613_drop_zero_reference_legacy_tables.sql
-- Description: storage slimming (#735, owner decision D5: export first, then
--   drop). Drops eight legacy public relations nothing reads any more, and the
--   routines that only served them.
--
-- DO NOT APPLY before scripts/maintenance/archive-legacy-tables.mjs has
-- exported every relation below, `verify` passed, and `upload` +
-- `verify-remote` proved the sha256 of every object in arena-backups-private.
-- There is no other copy of this data.
--
-- Dropped (production 2026-11-30, read-only evidence in the PR body):
--   public.trader_position_history  partitioned, tph_2026_05 + tph_2026_06,
--                                   31.6M rows / ~8 GB, frozen by triggers
--   public.mv_token_trader_daily_90d  materialized view over it (6 rows)
--   public.mv_popular_tokens_90d      materialized view over that one; its
--                                     refresh RPC already raises "retired"
--   public.rank_history             43k rows; only writer was the snapshot-ranks
--                                   cron, retired in the same PR
--   public.leaderboard_snapshots    33k rows (NOT arena.leaderboard_snapshots)
--   public.leaderboard_history, public.refresh_jobs,
--   public.score_backtest_snapshots   small
--   routines whose bodies use them: claim_refresh_job, cleanup_old_refresh_jobs,
--   release_stale_locks, snapshot_score_backtest, evaluate_score_backtest
--   (the score-backtest cron that called the last two is retired in the PR).
--
-- Kept on purpose:
--   * public.trader_daily_snapshots and public.trader_positions_live. The
--     ddl_command_end event trigger legacy_raw_metric_partition_child_convergence
--     (20261111132450) casts both with ::regclass on EVERY CREATE TABLE /
--     ALTER TABLE; dropping either would make every later CREATE/ALTER TABLE
--     in the database fail (the worker's monthly partitions included).
--     Rewriting that body needs procedural EXECUTE, which the migration safety
--     gate does not accept as a reviewed exception, so these two wait until
--     the convergence trigger itself is retired.
--   * score_backtest_runs; the stubs create_next_tph_partition,
--     refresh_popular_tokens_mv (the inactive pg_cron job
--     refresh-mv-popular-tokens calls it) and
--     reject_legacy_position_history_mutation, which only raise "retired".
--
-- Fail-closed preflight: refuses unless each relation that still exists has
-- the expected kind, trader_position_history has exactly the two archived
-- partitions, no target is a root of the partition-convergence trigger, and
-- nothing outside this set depends on them (views, foreign keys, sql-standard
-- routine bodies, routine source text, active pg_cron jobs). Replay is a
-- no-op (every DROP is IF EXISTS; no CASCADE anywhere).
-- Rollback: pg_restore of each archive (after `archive-legacy-tables.mjs
-- verify`), or PITR.
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_targets text[] := ARRAY[
    'public.trader_position_history', 'public.mv_token_trader_daily_90d',
    'public.mv_popular_tokens_90d', 'public.rank_history',
    'public.leaderboard_snapshots', 'public.leaderboard_history',
    'public.refresh_jobs', 'public.score_backtest_snapshots'
  ];
  v_kinds "char"[] := ARRAY['p', 'm', 'm', 'r', 'r', 'r', 'r', 'r']::"char"[];
  v_reviewed_routines text[] := ARRAY[
    -- dropped below
    'claim_refresh_job(text,text[],text[])', 'cleanup_old_refresh_jobs()',
    'release_stale_locks()', 'snapshot_score_backtest()',
    'evaluate_score_backtest(integer)',
    -- kept stubs that only raise
    'create_next_tph_partition()', 'refresh_popular_tokens_mv()',
    'reject_legacy_position_history_mutation()'
  ];
  v_oids oid[];
  v_index integer;
  v_relation oid;
  v_offender text;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 170000 THEN
    RAISE EXCEPTION 'legacy table drop requires PostgreSQL 17';
  END IF;

  FOR v_index IN 1 .. pg_catalog.array_length(v_targets, 1) LOOP
    v_relation := pg_catalog.to_regclass(v_targets[v_index]);
    CONTINUE WHEN v_relation IS NULL; -- replay
    IF (SELECT relation.relkind FROM pg_catalog.pg_class AS relation
         WHERE relation.oid = v_relation) <> v_kinds[v_index] THEN
      RAISE EXCEPTION 'legacy table drop: % is not of kind %', v_targets[v_index], v_kinds[v_index];
    END IF;
  END LOOP;

  -- Exactly the two archived partitions; an unknown one was never exported.
  IF pg_catalog.to_regclass('public.trader_position_history') IS NOT NULL THEN
    SELECT pg_catalog.string_agg(child.oid::pg_catalog.regclass::text, ', ')
      INTO v_offender
      FROM pg_catalog.pg_inherits AS inheritance
      JOIN pg_catalog.pg_class AS child ON child.oid = inheritance.inhrelid
     WHERE inheritance.inhparent = 'public.trader_position_history'::pg_catalog.regclass
       AND (child.relnamespace <> 'public'::pg_catalog.regnamespace
            OR child.relname NOT IN ('tph_2026_05', 'tph_2026_06'));
    IF v_offender IS NOT NULL THEN
      RAISE EXCEPTION 'legacy table drop: unarchived trader_position_history partition(s): %', v_offender;
    END IF;
  END IF;

  -- Every relation dropped: the targets and the partitions.
  SELECT pg_catalog.array_agg(relation_oid)
    INTO v_oids
    FROM (
      SELECT pg_catalog.to_regclass(target)::oid AS relation_oid
        FROM pg_catalog.unnest(v_targets) AS target
      UNION
      SELECT inheritance.inhrelid
        FROM pg_catalog.pg_inherits AS inheritance
       WHERE inheritance.inhparent = pg_catalog.to_regclass('public.trader_position_history')
    ) AS relations
   WHERE relation_oid IS NOT NULL;
  v_oids := COALESCE(v_oids, '{}');

  -- Views / materialized views outside the set.
  SELECT pg_catalog.string_agg(DISTINCT dependent.oid::pg_catalog.regclass::text, ', ')
    INTO v_offender
    FROM pg_catalog.pg_depend AS dependency
    JOIN pg_catalog.pg_rewrite AS rewrite ON rewrite.oid = dependency.objid
    JOIN pg_catalog.pg_class AS dependent ON dependent.oid = rewrite.ev_class
   WHERE dependency.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass
     AND dependency.refobjid = ANY (v_oids)
     AND NOT dependent.oid = ANY (v_oids);
  IF v_offender IS NOT NULL THEN
    RAISE EXCEPTION 'legacy table drop: unreviewed dependent view(s): %', v_offender;
  END IF;

  -- Foreign keys from outside the set.
  SELECT pg_catalog.string_agg(
           constraint_row.conrelid::pg_catalog.regclass::text || '.' || constraint_row.conname, ', ')
    INTO v_offender
    FROM pg_catalog.pg_constraint AS constraint_row
   WHERE constraint_row.contype = 'f'
     AND constraint_row.confrelid = ANY (v_oids)
     AND NOT constraint_row.conrelid = ANY (v_oids);
  IF v_offender IS NOT NULL THEN
    RAISE EXCEPTION 'legacy table drop: unreviewed foreign key(s): %', v_offender;
  END IF;

  -- Routines that depend on the set (sql-standard bodies) or name it in their
  -- source, other than the reviewed ones. This also refuses if a target ever
  -- became a root of the partition-convergence event trigger.
  SELECT pg_catalog.string_agg(DISTINCT routine.oid::pg_catalog.regprocedure::text, ', ')
    INTO v_offender
    FROM pg_catalog.pg_proc AS routine
    JOIN pg_catalog.pg_namespace AS namespace_row ON namespace_row.oid = routine.pronamespace
   WHERE namespace_row.nspname NOT IN ('pg_catalog', 'information_schema')
     AND NOT (
           namespace_row.nspname = 'public'
           AND pg_catalog.regexp_replace(routine.oid::pg_catalog.regprocedure::text, '^public\.', '')
               = ANY (v_reviewed_routines)
         )
     AND (
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_depend AS dependency
              WHERE dependency.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
                AND dependency.objid = routine.oid
                AND dependency.refobjid = ANY (v_oids)
           )
           OR routine.prosrc ~* '\m(trader_position_history|tph_2026_0[56]|mv_token_trader_daily_90d|mv_popular_tokens_90d|rank_history|leaderboard_history|refresh_jobs|score_backtest_snapshots)\M'
           OR routine.prosrc ~* 'public\.leaderboard_snapshots\M'
           OR (namespace_row.nspname = 'public'
               AND routine.prosrc ~* '(^|[^.[:alnum:]_])leaderboard_snapshots\M')
         );
  IF v_offender IS NOT NULL THEN
    RAISE EXCEPTION 'legacy table drop: unreviewed routine(s) use the dropped relations: %', v_offender;
  END IF;

  -- Active pg_cron jobs that would call into the set.
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $sql$
      SELECT pg_catalog.string_agg(job.jobname, ', ')
        FROM cron.job AS job
       WHERE job.active
         AND job.command ~* '\m(trader_position_history|tph_2026_0[56]|mv_token_trader_daily_90d|mv_popular_tokens_90d|refresh_popular_tokens_mv|rank_history|leaderboard_history|refresh_jobs|score_backtest_snapshots|claim_refresh_job|cleanup_old_refresh_jobs|release_stale_locks|snapshot_score_backtest|evaluate_score_backtest)\M|public\.leaderboard_snapshots\M'
    $sql$ INTO v_offender;
    IF v_offender IS NOT NULL THEN
      RAISE EXCEPTION 'legacy table drop: active pg_cron job(s) still call into the set: %', v_offender;
    END IF;
  END IF;
END
$preflight$;

-- 1. Routines that only served the dropped relations.
DROP FUNCTION IF EXISTS public.claim_refresh_job(text, text[], text[]);
DROP FUNCTION IF EXISTS public.cleanup_old_refresh_jobs();
DROP FUNCTION IF EXISTS public.release_stale_locks();
DROP FUNCTION IF EXISTS public.snapshot_score_backtest();
DROP FUNCTION IF EXISTS public.evaluate_score_backtest(integer);

-- 2. The materialized-view chain, then the relations (no CASCADE: anything
--    unexpected still depending on them aborts the whole transaction).
DROP MATERIALIZED VIEW IF EXISTS public.mv_popular_tokens_90d;
DROP MATERIALIZED VIEW IF EXISTS public.mv_token_trader_daily_90d;
DROP TABLE IF EXISTS public.trader_position_history;
DROP TABLE IF EXISTS public.rank_history;
DROP TABLE IF EXISTS public.leaderboard_snapshots;
DROP TABLE IF EXISTS public.leaderboard_history;
DROP TABLE IF EXISTS public.refresh_jobs;
DROP TABLE IF EXISTS public.score_backtest_snapshots;

DO $postflight$
BEGIN
  IF pg_catalog.to_regclass('public.trader_position_history') IS NOT NULL
     OR pg_catalog.to_regclass('public.tph_2026_05') IS NOT NULL
     OR pg_catalog.to_regclass('public.tph_2026_06') IS NOT NULL
     OR pg_catalog.to_regclass('public.mv_token_trader_daily_90d') IS NOT NULL
     OR pg_catalog.to_regclass('public.mv_popular_tokens_90d') IS NOT NULL
     OR pg_catalog.to_regclass('public.rank_history') IS NOT NULL
     OR pg_catalog.to_regclass('public.leaderboard_snapshots') IS NOT NULL
     OR pg_catalog.to_regclass('public.leaderboard_history') IS NOT NULL
     OR pg_catalog.to_regclass('public.refresh_jobs') IS NOT NULL
     OR pg_catalog.to_regclass('public.score_backtest_snapshots') IS NOT NULL THEN
    RAISE EXCEPTION 'legacy table drop did not converge';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'arena')
     AND pg_catalog.to_regclass('arena.leaderboard_snapshots') IS NULL THEN
    RAISE EXCEPTION 'legacy table drop: arena.leaderboard_snapshots must be untouched';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
