-- Migration: 20261216221541_drop_dead_market_tables_and_functions.sql
-- Created: 2026-12-17
-- Description: Drop four market tables that nothing writes or reads any more
--   and three functions with no caller (issue #1544, ledger #955 round 4).
--
--   Tables: public.funding_rates, public.open_interest,
--   public.market_benchmarks, public.market_conditions. Their writer crons
--   were deleted in #1490; app/, lib/, worker/ and scripts/ have no reader.
--   Last production write 2026-11-17. Verified 2026-12-17 (read-only): no
--   view, foreign key, trigger, publication or sequence depends on them; the
--   only dependents are their own constraints, indexes, policies and the two
--   SQL functions below.
--
--   Functions: public.get_latest_funding_rates() and
--   public.get_latest_open_interest() (SQL bodies over the tables above, no
--   caller) and public.get_data_gap_summary(integer) (its only caller,
--   data-reconciliation, was deleted in #1538). Bodies are pinned by md5 of
--   prosrc as read from production.
--
--   Data: a full pg_dump of the four tables (schema + data, 32,986 / 49,212 /
--   550 / 544 rows) was taken before this migration was written and is kept
--   in the operator's private backup (sha256 98f9cbf0...a40a). Row counts may
--   not grow before apply: a larger count means a writer still exists and the
--   migration refuses.
--
--   Every DROP is RESTRICT, so an unexpected dependent fails the transaction
--   instead of cascading. posts.hot_score is NOT part of this migration: two
--   live feed RPCs still read it.
--
-- Rollback: scripts/maintenance/rollbacks/20261216221541_drop_dead_market_tables_and_functions.rollback.sql
--   (recreates structure, policies, grants and functions; data comes back from
--   the backup with pg_restore --data-only).
--
-- Generated only; not applied to any environment.

BEGIN;

SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  v_count bigint;
  v_function record;
  v_oid pg_catalog.regprocedure;
BEGIN
  IF pg_catalog.to_regclass('public.funding_rates') IS NULL
     OR pg_catalog.to_regclass('public.open_interest') IS NULL
     OR pg_catalog.to_regclass('public.market_benchmarks') IS NULL
     OR pg_catalog.to_regclass('public.market_conditions') IS NULL THEN
    RAISE EXCEPTION 'one of the four market tables is missing';
  END IF;

  -- A count above the 2026-12-17 value means a writer still exists.
  SELECT count(*) INTO v_count FROM public.funding_rates;
  IF v_count > 32986 THEN
    RAISE EXCEPTION 'public.funding_rates has % rows, more than 32986; a writer still exists', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM public.open_interest;
  IF v_count > 49212 THEN
    RAISE EXCEPTION 'public.open_interest has % rows, more than 49212; a writer still exists', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM public.market_benchmarks;
  IF v_count > 550 THEN
    RAISE EXCEPTION 'public.market_benchmarks has % rows, more than 550; a writer still exists', v_count;
  END IF;
  SELECT count(*) INTO v_count FROM public.market_conditions;
  IF v_count > 544 THEN
    RAISE EXCEPTION 'public.market_conditions has % rows, more than 544; a writer still exists', v_count;
  END IF;

  -- Nothing outside the four tables' own constraints, indexes, policies,
  -- rewrite rules and the two pinned SQL functions may depend on them.
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend AS dep
      LEFT JOIN pg_catalog.pg_rewrite AS rule
        ON dep.classid = 'pg_catalog.pg_rewrite'::regclass AND rule.oid = dep.objid
      LEFT JOIN pg_catalog.pg_proc AS fn
        ON dep.classid = 'pg_catalog.pg_proc'::regclass AND fn.oid = dep.objid
      LEFT JOIN pg_catalog.pg_class AS rel
        ON dep.classid = 'pg_catalog.pg_class'::regclass AND rel.oid = dep.objid
     WHERE dep.refclassid = 'pg_catalog.pg_class'::regclass
       AND dep.refobjid IN (
         'public.funding_rates'::regclass,
         'public.open_interest'::regclass,
         'public.market_benchmarks'::regclass,
         'public.market_conditions'::regclass
       )
       AND dep.deptype = 'n'
       AND dep.classid NOT IN (
         'pg_catalog.pg_constraint'::regclass,
         'pg_catalog.pg_policy'::regclass
       )
       AND NOT (fn.oid IS NOT NULL AND fn.oid IN (
         pg_catalog.to_regprocedure('public.get_latest_funding_rates()'),
         pg_catalog.to_regprocedure('public.get_latest_open_interest()')
       ))
       AND NOT (rel.oid IS NOT NULL AND rel.relkind IN ('i', 'S'))
       AND NOT (rule.oid IS NOT NULL AND rule.ev_class = dep.refobjid)
  ) THEN
    RAISE EXCEPTION 'an unexpected object depends on one of the four market tables';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
     WHERE NOT tgisinternal
       AND tgrelid IN (
         'public.funding_rates'::regclass,
         'public.open_interest'::regclass,
         'public.market_benchmarks'::regclass,
         'public.market_conditions'::regclass
       )
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_publication_tables
     WHERE schemaname = 'public'
       AND tablename IN ('funding_rates', 'open_interest', 'market_benchmarks', 'market_conditions')
  ) THEN
    RAISE EXCEPTION 'a market table gained a trigger or publication since 2026-12-17';
  END IF;

  FOR v_function IN
    SELECT * FROM (VALUES
      ('public.get_latest_funding_rates()', 'a47be8c0db4af99284b366840a92f162'),
      ('public.get_latest_open_interest()', '511d3b83e4d5096bc7d4e8501bda7786'),
      ('public.get_data_gap_summary(integer)', 'c043d51ed4ee24e17b110cee7306d248')
    ) AS expected(signature, body_md5)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_function.signature);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '% is missing', v_function.signature;
    END IF;
    IF (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = v_oid)
       IS DISTINCT FROM v_function.body_md5 THEN
      RAISE EXCEPTION '% body changed since 2026-12-17', v_function.signature;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('get_latest_funding_rates', 'get_latest_open_interest', 'get_data_gap_summary')
       AND oid NOT IN (
         pg_catalog.to_regprocedure('public.get_latest_funding_rates()'),
         pg_catalog.to_regprocedure('public.get_latest_open_interest()'),
         pg_catalog.to_regprocedure('public.get_data_gap_summary(integer)')
       )
  ) THEN
    RAISE EXCEPTION 'an unexpected overload of a dropped function exists';
  END IF;
END
$preflight$;

DROP FUNCTION public.get_latest_funding_rates() RESTRICT;
DROP FUNCTION public.get_latest_open_interest() RESTRICT;
DROP FUNCTION public.get_data_gap_summary(integer) RESTRICT;

DROP TABLE public.funding_rates RESTRICT;
DROP TABLE public.open_interest RESTRICT;
DROP TABLE public.market_benchmarks RESTRICT;
DROP TABLE public.market_conditions RESTRICT;

DO $postflight$
BEGIN
  IF pg_catalog.to_regclass('public.funding_rates') IS NOT NULL
     OR pg_catalog.to_regclass('public.open_interest') IS NOT NULL
     OR pg_catalog.to_regclass('public.market_benchmarks') IS NOT NULL
     OR pg_catalog.to_regclass('public.market_conditions') IS NOT NULL THEN
    RAISE EXCEPTION 'a market table still exists after drop';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('get_latest_funding_rates', 'get_latest_open_interest', 'get_data_gap_summary')
  ) THEN
    RAISE EXCEPTION 'a dropped function still exists';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
