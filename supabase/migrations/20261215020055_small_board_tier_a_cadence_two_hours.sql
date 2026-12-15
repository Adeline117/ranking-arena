-- Migration: 20261215020055_small_board_tier_a_cadence_two_hours.sql
-- Description: The boards of ten small sources are captured every 2 hours
--   instead of every 5 (#1230).
--
-- Why: every source's board is captured every 5 hours (the column default)
--   whatever its size, and scoring publishes every 2 hours, so a public row is
--   0-5 hours behind the exchange plus up to 2. On small, volatile boards that
--   lag is most of the disagreement the accuracy check finds (2026-12-15,
--   plain public requests): kucoin 30D, 5.8 h after our capture, 44 of the 95
--   traders still on the board had a PnL more than 2% away; htx_futures 90D,
--   2.5 h after our capture, 64 of 148 differed and 29 had changed sign, while
--   the other 84 equalled the exchange to the cent.
--
-- What: arena.sources.cadence_tier_a becomes '2 hours' for
--   kucoin_futures, okx_futures, okx_spot, lbank_futures, phemex_futures,
--   bitget_cfd, blofin_futures, blofin_spot, htx_futures, gate_cfd
--   (100-530 rows per board; a capture is a few requests and a few hundred
--   rows). Two hours, not one: scoring publishes on the even hour, so a faster
--   capture would only write more without showing sooner. Large boards
--   (bybit_mt5 33k rows, binance_futures 14k, ...) are not touched, and
--   neither is cadence_tier_b (profile crawls) or cadence_tier_d.
--   Estimated cost (deploy owner, #1230): about 20k more leaderboard entry
--   rows a day against monthly partitions of about 15M rows.
--
-- Guards: each listed source must exist and be at '5 hours' (the reviewed
--   state) or already at '2 hours' (replay); anything else refuses the whole
--   migration, so a cadence someone set on purpose is never overwritten. No
--   other column and no other source changes. The worker's hourly scheduler
--   reconcile picks the new interval up; no restart is needed. The AFTER
--   UPDATE trigger on arena.sources only rejects status / fetch_region changes
--   inside a guarded Tier-A write, which this is not.
--
-- Expect at apply time (review of #1251), neither is a fault:
--   * The freshness sentinel alerts at 2 x cadence_tier_a and reads this
--     column directly every 30 minutes, so the threshold drops from 10 hours
--     to 4 the moment this commits, while the scheduler follows at its next
--     hourly reconcile. A listed source whose last passed board is already
--     older than 4 hours is reported stale until its first capture on the new
--     interval (bitget_cfd pages in real time). Apply shortly after these
--     sources' boards were captured, or expect those alerts for up to an hour.
--   * On an interval change the scheduler re-seeds the repeat job, so the ten
--     captures are enqueued together at the first reconcile and then fall due
--     at the same moment every 2 hours. The fast lane runs 3 at a time and the
--     pace gate is per source: okx_futures / okx_spot and blofin_futures /
--     blofin_spot can hit the same host in the same round.
--
-- After applying (#1230): for 24 hours watch the worker restart count and the
--   growth of the current leaderboard_entries partition; roll back on anything
--   unusual. A replay accepts a row already at '2 hours', so the rollback also
--   moves a source that was at 2 hours before this migration back to 5.
-- Rollback: scripts/maintenance/rollbacks/20261215020055_small_board_tier_a_cadence_two_hours.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $cadence$
DECLARE
  v_slugs constant text[] := ARRAY[
    'kucoin_futures', 'okx_futures', 'okx_spot', 'lbank_futures', 'phemex_futures',
    'bitget_cfd', 'blofin_futures', 'blofin_spot', 'htx_futures', 'gate_cfd'
  ];
  v_missing text[];
  v_unexpected text;
  v_updated bigint;
  v_at_target bigint;
BEGIN
  SELECT pg_catalog.array_agg(wanted.slug ORDER BY wanted.slug)
  INTO v_missing
  FROM pg_catalog.unnest(v_slugs) AS wanted(slug)
  WHERE NOT EXISTS (SELECT 1 FROM arena.sources AS source WHERE source.slug = wanted.slug);

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'refusing small-board cadence change: missing sources %', v_missing;
  END IF;

  SELECT pg_catalog.string_agg(
           source.slug || '=' || source.cadence_tier_a::text, ', ' ORDER BY source.slug)
  INTO v_unexpected
  FROM arena.sources AS source
  WHERE source.slug = ANY (v_slugs)
    AND source.cadence_tier_a NOT IN (interval '5 hours', interval '2 hours');

  IF v_unexpected IS NOT NULL THEN
    RAISE EXCEPTION
      'refusing small-board cadence change: unexpected cadence_tier_a (%)', v_unexpected;
  END IF;

  UPDATE arena.sources AS source
     SET cadence_tier_a = interval '2 hours'
   WHERE source.slug = ANY (v_slugs)
     AND source.cadence_tier_a = interval '5 hours';
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  SELECT pg_catalog.count(*) INTO v_at_target
  FROM arena.sources AS source
  WHERE source.slug = ANY (v_slugs)
    AND source.cadence_tier_a = interval '2 hours';

  IF v_at_target <> pg_catalog.cardinality(v_slugs) THEN
    RAISE EXCEPTION
      'small-board cadence change incomplete: % of % sources at 2 hours',
      v_at_target, pg_catalog.cardinality(v_slugs);
  END IF;

  RAISE NOTICE 'small-board tier-a cadence: % sources moved to 2 hours, % already there',
    v_updated, v_at_target - v_updated;
END
$cadence$;

COMMIT;
