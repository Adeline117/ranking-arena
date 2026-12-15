-- Rollback of 20261214205040_promote_bitget_bots_window_rank_serving.sql (#1137).
--
-- Puts the source-level exclusion of bitget_bots_futures / bitget_bots_spot
-- back into the seven functions the promotion released (each restated with
-- the reviewed body it had before, byte for byte; refused unless every
-- function still has exactly the released body), removes the publication isolation rows the promotion wrote, and
-- restores the rank guard of 20261115013558 under its original name and
-- definition. Isolation events are append-only and stay.
--
-- Refuses once a sealed serving head lists a bot source, or once a public
-- rank, freshness or count-cache row carries one: taking a published source
-- out of the expected set makes every head that lists it disagree with the
-- live set, and that season stops serving until its next publication (the
-- 2026-11-29 P0). Removing a published bot source is a
-- publication-coordinated operation, not this file. The website-side kill
-- switch is to put both sources back into PUBLIC_RANKING_SOURCE_QUARANTINES
-- (lib/rankings/publication-policy.ts).
--
-- The postflight refuses unless every season that served before still serves.

BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL statement_timeout = '1min';
SET LOCAL lock_timeout = '3s';

LOCK TABLE arena.sources IN SHARE MODE;
LOCK TABLE arena.public_ranked_leaderboard_serving_heads IN SHARE MODE;
LOCK TABLE arena.leaderboard_publication_source_isolations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_ranks IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.leaderboard_source_freshness IN SHARE MODE;
LOCK TABLE public.leaderboard_count_cache IN SHARE MODE;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS constraint_row
     WHERE constraint_row.conrelid = 'public.leaderboard_ranks'::pg_catalog.regclass
       AND constraint_row.conname = 'leaderboard_ranks_block_bitget_bot_outside_windows'
       AND constraint_row.contype = 'c'
  ) THEN
    RAISE EXCEPTION 'bitget bot rollback: the rank guard 20261214205040 installs is not present';
  END IF;

  IF EXISTS (
    SELECT 1 FROM ONLY arena.public_ranked_leaderboard_serving_heads AS head
     WHERE head.expected_sources && ARRAY['bitget_bots_futures', 'bitget_bots_spot']::text[]
  ) THEN
    RAISE EXCEPTION 'bitget bot rollback refused: a sealed serving head already lists a bot source; removing it now would stop that season serving until its next publication';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.leaderboard_ranks AS rank_row
        WHERE rank_row.source IN ('bitget_bots_futures', 'bitget_bots_spot'))
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_source_freshness AS freshness
        WHERE freshness.source IN ('bitget_bots_futures', 'bitget_bots_spot'))
     OR EXISTS (
       SELECT 1 FROM public.leaderboard_count_cache AS count_row
        WHERE count_row.source IN ('bitget_bots_futures', 'bitget_bots_spot',
                                   'bitget_bots_futures_gt0', 'bitget_bots_spot_gt0')) THEN
    RAISE EXCEPTION 'bitget bot rollback refused: public rank, freshness or count-cache rows already carry a bot source';
  END IF;
END
$preflight$;

CREATE TEMPORARY TABLE bitget_bot_rollback_serving_before ON COMMIT DROP AS
SELECT serving.season_id
  FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
    AS serving;

-- The seven functions must be exactly the released bodies of 20261214205040.
DO $released_bodies$
DECLARE
  v_bad text;
BEGIN
  SELECT pg_catalog.string_agg(
           pinned.signature || ' (found ' || COALESCE(found.sha256, 'no function') || ')', ', '
           ORDER BY pinned.signature)
    INTO v_bad
    FROM (
      VALUES
      ('arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
       'b17295bb9306444183c97df0e08eedb6b60793b3772546370711b3645bdfaa56',
       '81c7a8c7ccb7542d3a993884309918150c4fcdaed33e8ec6a52db32ec5995114'),
      ('public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
       '06dc0b35a13ab5c7e922995b6c396ca1e89850894dd022c18b6fa0af7531e952',
       '488bf2f85f9e8c9958f80d677ce4d149f84a935e0cf258d76ea7ae56155013e9'),
      ('arena.freshness_expected_sources_internal(boolean)',
       '23654017ae0add2061a01b183b854c4d2f86d6623772c2baf4fc32a5cf8b8e86',
       'fe36a084cde8b688bb104f8f8a7d7b358342cf31a60bbe80a7e29c8ad621df0f'),
      ('public.arena_count_gate_pending_windows()',
       'b98c46ca9a6e4afab893469acf4fc33a47b1e928a8c1cf3d231bd7a689a7333d',
       '21378e4d9faea72c6acfcd1c6a54f37ee3f7174eb85161cecf33990accb37755'),
      ('public.arena_weekly_leaders(integer)',
       '092ab5bdfdf33606af8a3c2b7be485a7b9adb38bbf2c408934774719b51fcd1f',
       '72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8'),
      ('public.arena_first_screen(text,text)',
       'da0f2247eed149375157a2d7a0c05daaf83ed7c06869325b0da51ee2b6d7f10d',
       '33c8ceeceac1e2a13ac0493ea6a679a1f6c404728182f96a981c45a29e3e5fdd'),
      ('public.arena_exchange_rankings(integer)',
       '90888d37fe02ce7a2d579dc30d53834d47d9ea7dc7f069641094caf93eb83ea5',
       'cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1')
    ) AS pinned(signature, released_sha256, restored_sha256)
    LEFT JOIN LATERAL (
      SELECT pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex') AS sha256
        FROM pg_catalog.pg_proc AS function_row
       WHERE function_row.oid = pg_catalog.to_regprocedure(pinned.signature)
    ) AS found ON true
   WHERE found.sha256 IS DISTINCT FROM pinned.released_sha256;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget bot rollback: function body is not the one 20261214205040 leaves: %', v_bad;
  END IF;
END
$released_bodies$;

-- The reviewed bodies the promotion replaced, verbatim.
-- arena.publication_score_rows_segment_json: the 20261214033129 body with its bot exclusion restored (1 place).
CREATE OR REPLACE FUNCTION arena.publication_score_rows_segment_json(
  p_window text,
  p_per_platform_limit int,
  p_max_age_hours int,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after int,
  p_rank_upto int
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  -- publication-score-rows@6 (board headline + board- or profile-attested trader_stats;
  -- a board-attested value is as fresh as its board; a derived board's headline
  -- only when its entry evidence proves it; win_rate_basis labels a published
  -- win rate that is not per trade)
  -- score-bundle-segment@1: the rows of the requested platforms (NULL = all)
  -- that are not excluded, with board_rank in (p_rank_after, p_rank_upto]
  -- (NULL = unbounded; a row without a rank only when p_rank_upto is NULL).
  -- With every filter NULL this is exactly publication-score-rows@6.
  -- copier-count-window-carry@1 (#1057): the copier count is a current value,
  -- not a window value. A row whose own trader_stats row carries no attested
  -- copier count takes the one the latest PASSED native board of another
  -- timeframe of the same source attested for the same trader (see
  -- sibling_boards). Nothing else differs from @6.
  -- copier-count-window-carry@2 (#1082): that lookup is skipped for a row
  -- whose own copier count is attested; the output is the @1 output.
  WITH requested AS MATERIALIZED (
    SELECT
      CASE p_window
        WHEN '7D' THEN 7::pg_catalog.int2
        WHEN '30D' THEN 30::pg_catalog.int2
        WHEN '90D' THEN 90::pg_catalog.int2
        ELSE NULL::pg_catalog.int2
      END AS timeframe,
      pg_catalog.now()
        - pg_catalog.make_interval(hours => p_max_age_hours)
        AS requested_cutoff
  ),
  serving_source AS MATERIALIZED (
    SELECT
      source.id,
      source.product_type,
      source.currency,
      COALESCE(
        NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
        source.slug
      ) AS platform
    FROM arena.sources AS source
    WHERE source.status = 'active'
      AND source.serving_mode = 'serving'
      AND source.currency = ANY (
        ARRAY['USDT', 'USDx', 'USDC', 'USD']::pg_catalog.text[]
      )
      AND pg_catalog.btrim(
        COALESCE(source.meta->>'legacy_platform', '')
      ) <> 'null'
      AND NOT (
        source.slug = ANY (
          ARRAY['bitget_bots_futures', 'bitget_bots_spot']::pg_catalog.text[]
        )
        OR source.adapter_slug = 'bitget_bots'
      )
      AND (
        p_platforms IS NULL
        OR COALESCE(
          NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
          source.slug
        ) = ANY (p_platforms)
      )
      AND NOT (
        COALESCE(
          NULLIF(pg_catalog.btrim(source.meta->>'legacy_platform'), ''),
          source.slug
        )
          = ANY (COALESCE(p_excluded_platforms, ARRAY[]::pg_catalog.text[]))
      )
  ),
  latest_passed AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id AS snapshot_id,
      snapshot.source_id,
      snapshot.timeframe,
      snapshot.scraped_at,
      snapshot.raw_object_id,
      -- A derived board (20261128211446): its headline values are only as
      -- good as the entry evidence that proves them.
      (snapshot.is_derived AND snapshot.raw_object_id IS NULL) AS derived_board
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN serving_source AS source
      ON source.id = snapshot.source_id
    CROSS JOIN requested
    WHERE snapshot.count_check_passed
      AND snapshot.timeframe = requested.timeframe
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  -- Source runs of the attempt-bound acquisitions whose source payload is the
  -- selected board's RAW (same source and timeframe). A trader_stats value is
  -- evidence only when an attempt-bound board write of exactly this RAW and
  -- one of these runs attested it (20261116205144). Whether that acquisition
  -- is complete is the board's own trust gate
  -- (public.rank_publication_trust_evidence; an unbound board is isolated).
  board_runs AS MATERIALIZED (
    SELECT
      latest.snapshot_id,
      pg_catalog.array_agg(DISTINCT outcome.source_run_id) AS source_run_ids
    FROM latest_passed AS latest
    JOIN arena.leaderboard_acquisition_outcomes AS outcome
      ON outcome.source_payload_raw_object_id = latest.raw_object_id
    JOIN arena.leaderboard_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
     AND attempt.source_id = latest.source_id
     AND attempt.timeframe = latest.timeframe
    WHERE outcome.source_run_id IS NOT NULL
    GROUP BY latest.snapshot_id
  ),
  -- copier-count-window-carry@1: per served source, the latest PASSED board
  -- of each OTHER timeframe, kept only when it is a native board (it has a
  -- source payload RAW) inside the freshness window, with the source runs of
  -- the attempt-bound acquisitions of exactly that RAW, source and timeframe
  -- (the rule board_runs applies to the selected board). The newest PASSED board inside the window is the newest PASSED
  -- board whenever that one is inside the window, so only the window is read.
  sibling_boards AS MATERIALIZED (
    SELECT
      sibling.source_id,
      sibling.timeframe,
      sibling.scraped_at,
      sibling.raw_object_id,
      run.source_run_ids
    FROM (
      SELECT DISTINCT ON (snapshot.source_id, snapshot.timeframe)
        snapshot.source_id,
        snapshot.timeframe,
        snapshot.scraped_at,
        snapshot.raw_object_id,
        snapshot.is_derived
      FROM arena.leaderboard_snapshots AS snapshot
      JOIN serving_source AS source
        ON source.id = snapshot.source_id
      CROSS JOIN requested
      WHERE snapshot.count_check_passed
        AND snapshot.timeframe <> requested.timeframe
        AND snapshot.scraped_at > requested.requested_cutoff
      ORDER BY
        snapshot.source_id,
        snapshot.timeframe,
        snapshot.scraped_at DESC,
        snapshot.id DESC
    ) AS sibling
    CROSS JOIN LATERAL (
      SELECT pg_catalog.array_agg(DISTINCT outcome.source_run_id) AS source_run_ids
      FROM arena.leaderboard_acquisition_outcomes AS outcome
      JOIN arena.leaderboard_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
       AND attempt.source_id = sibling.source_id
       AND attempt.timeframe = sibling.timeframe
      WHERE outcome.source_payload_raw_object_id = sibling.raw_object_id
        AND outcome.source_run_id IS NOT NULL
    ) AS run
    WHERE sibling.raw_object_id IS NOT NULL
      AND NOT sibling.is_derived
      AND sibling.scraped_at <= pg_catalog.now()
      AND run.source_run_ids IS NOT NULL
  ),
  alias_board_watermarks AS MATERIALIZED (
    SELECT source.platform, pg_catalog.min(latest.scraped_at) AS board_as_of
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    GROUP BY source.platform
  ),
  attested_rows AS (
    SELECT
      latest.snapshot_id,
      latest.scraped_at AS board_scraped_at,
      source.platform,
      source.product_type,
      source.currency,
      entry.rank,
      entry.headline_roi,
      entry.headline_pnl,
      entry.headline_win_rate,
      trader.exchange_trader_id,
      trader.trader_kind,
      trader.nickname,
      trader.avatar_url_mirror,
      trader.avatar_url_origin,
      stats.trader_id AS stats_trader_id,
      stats.roi AS stats_roi,
      stats.pnl AS stats_pnl,
      stats.win_rate AS stats_win_rate,
      stats.mdd AS stats_mdd,
      stats.copier_count AS stats_copier_count,
      stats.total_positions AS stats_total_positions,
      stats.sharpe AS stats_sharpe,
      (stats.extras->>'sortino')::pg_catalog.numeric AS stats_sortino,
      (stats.extras->>'calmar')::pg_catalog.numeric AS stats_calmar,
      (stats.extras->>'volatility')::pg_catalog.numeric AS stats_volatility,
      -- The basis is a label of the source's definition of win rate (#630), not
      -- a measurement: it qualifies the published win rate and is never scored.
      -- Only a lower-case identifier string is carried; anything else is NULL.
      CASE
        WHEN pg_catalog.jsonb_typeof(stats.extras->'win_rate_basis') = 'string'
         AND (stats.extras->>'win_rate_basis') ~ '^[a-z][a-z0-9_]{0,63}$'
          THEN stats.extras->>'win_rate_basis'
      END AS stats_win_rate_basis,
      CASE
        WHEN stats.evidence_raw_object_id IS NOT NULL
         AND stats.evidence_raw_object_id = latest.raw_object_id
         AND stats.evidence_source_run_id = ANY (run.source_run_ids)
          THEN stats.evidence_metrics
        ELSE ARRAY[]::pg_catalog.text[]
      END AS board_attested,
      COALESCE(profile.metrics, ARRAY[]::pg_catalog.text[]) AS profile_attested,
      profile.captured_at AS profile_captured_at,
      latest.derived_board,
      COALESCE(derived_proof.roi_proven, false) AS derived_roi_proven,
      COALESCE(derived_proof.pnl_proven, false) AS derived_pnl_proven,
      COALESCE(derived_proof.win_rate_proven, false) AS derived_win_rate_proven,
      derived_proof.captured_at AS derived_captured_at,
      sibling_copier.copier_count AS sibling_copier_count,
      sibling_copier.scraped_at AS sibling_copier_scraped_at
    FROM latest_passed AS latest
    JOIN serving_source AS source
      ON source.id = latest.source_id
    JOIN arena.leaderboard_entries AS entry
      ON entry.snapshot_id = latest.snapshot_id
     AND entry.scraped_at = latest.scraped_at
    JOIN arena.traders AS trader
      ON trader.id = entry.trader_id
    CROSS JOIN requested
    LEFT JOIN board_runs AS run
      ON run.snapshot_id = latest.snapshot_id
    -- No trader_stats.as_of cutoff: as_of is the row's OLDEST surviving
    -- headline fact (a column an old profile crawl left behind freezes it for
    -- good), not the age of the values used here. A board-attested value was
    -- written by the selected board (same RAW and run, enforced below), so it
    -- is as fresh as that board; a profile-attested value is as fresh as its
    -- capture (checked in the lateral). Every other value stays unevidenced.
    LEFT JOIN arena.trader_stats AS stats
      ON stats.trader_id = trader.id
     AND stats.timeframe = latest.timeframe
    -- A profile attestation (20261116215328) counts only when it is a
    -- COMPLETE capture of this very source, trader and timeframe whose
    -- capture time is inside the board's freshness window. Capture time is
    -- the database-owned attempt start (before the fetch): never newer than
    -- the data it attests. The table trigger
    -- already guarantees the stored values equal the captured ones and strips
    -- any value a later write changed.
    LEFT JOIN LATERAL (
      SELECT stats.profile_evidence_metrics AS metrics, attempt.recorded_started_at AS captured_at
      FROM arena.profile_acquisition_outcomes AS outcome
      JOIN arena.profile_acquisition_attempts AS attempt
        ON attempt.attempt_seq = outcome.attempt_seq
      WHERE outcome.attempt_seq = stats.profile_evidence_attempt_seq
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = trader.id
        AND attempt.timeframe = latest.timeframe
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS profile ON true
    -- A derived board entry's headline value is proven only by its entry
    -- evidence (20261128211446): the metric is listed, and the cited COMPLETE
    -- capture of this source, trader and timeframe, inside the freshness
    -- window, attested it with exactly this value. Native boards never match
    -- (derived_board is false).
    LEFT JOIN LATERAL (
      SELECT
        attempt.recorded_started_at AS captured_at,
        'roi' = ANY (proof.metrics)
          AND 'roi' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,roi,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,roi,value}')::pg_catalog.numeric
              END = entry.headline_roi
          AS roi_proven,
        'pnl' = ANY (proof.metrics)
          AND 'pnl' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,pnl,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,pnl,value}')::pg_catalog.numeric
              END = entry.headline_pnl
          AS pnl_proven,
        'win_rate' = ANY (proof.metrics)
          AND 'win_rate' = ANY (outcome.attested_metrics)
          AND CASE
                WHEN pg_catalog.jsonb_typeof(outcome.manifest #> '{metrics,win_rate,value}') = 'number'
                  THEN (outcome.manifest #>> '{metrics,win_rate,value}')::pg_catalog.numeric
              END = entry.headline_win_rate
          AS win_rate_proven
      -- derived-proof-native-gate@1 (#1120): the evidence row, by its primary
      -- key (snapshot_id, trader_id), only for a derived board (a one-time
      -- filter; OFFSET 0 keeps the subquery from being flattened).
      FROM (
        SELECT gated_proof.*
        FROM arena.derived_leaderboard_entry_evidence AS gated_proof
        WHERE latest.derived_board
          AND gated_proof.snapshot_id = latest.snapshot_id
          AND gated_proof.trader_id = entry.trader_id
        OFFSET 0
      ) AS proof
      JOIN arena.derived_leaderboard_evidence AS header
        ON header.snapshot_id = proof.snapshot_id
      -- derived-proof-native-gate@2 (#1120): the capture is read through the
      -- evidence row it is cited by (LATERAL on proof, then on outcome), so
      -- the planner cannot drive this lookup from the trader's profile
      -- attempts: for a native board nothing below the gated evidence row is
      -- read, for a derived board each is one primary-key probe.
      CROSS JOIN LATERAL (
        SELECT cited_outcome.*
        FROM arena.profile_acquisition_outcomes AS cited_outcome
        WHERE cited_outcome.attempt_seq = proof.profile_attempt_seq
        OFFSET 0
      ) AS outcome
      CROSS JOIN LATERAL (
        SELECT cited_attempt.*
        FROM arena.profile_acquisition_attempts AS cited_attempt
        WHERE cited_attempt.attempt_seq = outcome.attempt_seq
        OFFSET 0
      ) AS attempt
      WHERE latest.derived_board
        AND proof.snapshot_id = latest.snapshot_id
        AND proof.trader_id = entry.trader_id
        AND outcome.terminal_state = 'complete'
        AND attempt.source_id = latest.source_id
        AND attempt.trader_id = entry.trader_id
        AND attempt.timeframe = latest.timeframe
        -- Inside the freshness window, like a profile attestation: a stale
        -- capture proves nothing, and the row is kept (with NULLs) rather
        -- than dropped by the as_of cutoff below, so the score rows still
        -- match the board's rank-limited entries.
        AND attempt.recorded_started_at > requested.requested_cutoff
        AND attempt.recorded_started_at <= pg_catalog.now()
    ) AS derived_proof ON true
    -- copier-count-window-carry@1: the same trader's trader_stats row of
    -- another timeframe whose board pointer is exactly a sibling board's RAW
    -- and one of its runs, and lists copier_count: that board's
    -- headline write stored the value from that RAW (20261116205144), and the
    -- table trigger strips the listing as soon as any write changes the
    -- value. The freshest such board wins. LIMIT keeps this a per-row probe
    -- of the trader_stats primary key.
    LEFT JOIN LATERAL (
      SELECT sibling_stats.copier_count, sibling.scraped_at
      FROM sibling_boards AS sibling
      JOIN arena.trader_stats AS sibling_stats
        ON sibling_stats.trader_id = trader.id
       AND sibling_stats.timeframe = sibling.timeframe
      WHERE sibling.source_id = latest.source_id
        AND sibling_stats.evidence_raw_object_id = sibling.raw_object_id
        AND sibling_stats.evidence_source_run_id = ANY (sibling.source_run_ids)
        AND 'copier_count' = ANY (sibling_stats.evidence_metrics)
        AND sibling_stats.copier_count IS NOT NULL
        -- copier-count-window-carry@2 (#1082): only for a row without an
        -- attested copier count of its own (the board_attested and
        -- profile_attested lists of this row, as selected above). No
        -- consumer reads the sibling value otherwise. The predicate reads
        -- the outer row only, so it gates the whole lookup once per row.
        AND ('copier_count' = ANY (
              CASE
                WHEN stats.evidence_raw_object_id IS NOT NULL
                 AND stats.evidence_raw_object_id = latest.raw_object_id
                 AND stats.evidence_source_run_id = ANY (run.source_run_ids)
                  THEN stats.evidence_metrics
                ELSE ARRAY[]::pg_catalog.text[]
              END
              || COALESCE(profile.metrics, ARRAY[]::pg_catalog.text[])
            )) IS NOT TRUE
      ORDER BY sibling.scraped_at DESC, sibling.timeframe
      LIMIT 1
    ) AS sibling_copier ON true
    WHERE CASE
            WHEN entry.rank IS NULL THEN p_rank_upto IS NULL
            ELSE entry.rank <= p_per_platform_limit
             AND (p_rank_after IS NULL OR entry.rank > p_rank_after)
             AND (p_rank_upto IS NULL OR entry.rank <= p_rank_upto)
          END
      AND latest.scraped_at > requested.requested_cutoff
  ),
  merged_rows AS (
    SELECT
      attested_row.*,
      attested_row.board_attested || attested_row.profile_attested AS attested
    FROM attested_rows AS attested_row
  ),
  score_rows AS (
    SELECT
      attested_row.platform,
      CASE
        WHEN attested_row.product_type = 'spot' THEN 'spot'
        ELSE 'futures'
      END AS market_type,
      attested_row.exchange_trader_id AS trader_key,
      attested_row.rank AS board_rank,
      -- Headline from the board entry; a value the board lacks only when an
      -- attestation covers the trader_stats value.
      -- (GREATEST/LEAST ignore NULL, so NULL is kept explicitly.)
      -- A derived board: the headline only when its entry evidence proves
      -- it, never a trader_stats value.
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_roi_proven
                 THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000) END
        WHEN attested_row.headline_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_roi, -10000), 10000)
        WHEN 'roi' = ANY (attested_row.attested) AND attested_row.stats_roi IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_roi, -10000), 10000)
        ELSE NULL::pg_catalog.numeric
      END AS roi_pct,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_pnl_proven THEN attested_row.headline_pnl END
        ELSE COALESCE(
          attested_row.headline_pnl,
          CASE WHEN 'pnl' = ANY (attested_row.attested) THEN attested_row.stats_pnl END
        )
      END AS pnl_usd,
      CASE
        WHEN attested_row.derived_board
          THEN CASE WHEN attested_row.derived_win_rate_proven
                 THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100) END
        WHEN attested_row.headline_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.headline_win_rate, 0), 100)
        WHEN 'win_rate' = ANY (attested_row.attested) AND attested_row.stats_win_rate IS NOT NULL
          THEN LEAST(GREATEST(attested_row.stats_win_rate, 0), 100)
        ELSE NULL::pg_catalog.numeric
      END AS win_rate,
      attested_row.stats_win_rate_basis,
      CASE
        WHEN 'mdd' = ANY (attested_row.attested) AND attested_row.stats_mdd IS NOT NULL
          THEN LEAST(pg_catalog.abs(attested_row.stats_mdd), 100)
        ELSE NULL::pg_catalog.numeric
      END AS max_drawdown,
      -- The row's own attested value first (unchanged from @6); otherwise the
      -- sibling board's (copier-count-window-carry@1).
      CASE
        WHEN 'copier_count' = ANY (attested_row.attested) THEN attested_row.stats_copier_count
        ELSE attested_row.sibling_copier_count
      END AS copiers,
      CASE WHEN 'total_positions' = ANY (attested_row.attested) THEN attested_row.stats_total_positions END
        AS trades_count,
      CASE WHEN 'sharpe' = ANY (attested_row.attested) THEN attested_row.stats_sharpe END AS sharpe_ratio,
      CASE WHEN 'sortino' = ANY (attested_row.attested) THEN attested_row.stats_sortino END AS sortino_ratio,
      CASE WHEN 'calmar' = ANY (attested_row.attested) THEN attested_row.stats_calmar END AS calmar_ratio,
      CASE WHEN 'volatility' = ANY (attested_row.attested) THEN attested_row.stats_volatility END
        AS volatility_pct,
      pg_catalog.array_remove(
        ARRAY[
          -- A derived board names a headline (or trader_stats) value it
          -- refused for lack of entry evidence.
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_roi_proven
                         AND (attested_row.headline_roi IS NOT NULL
                              OR attested_row.stats_roi IS NOT NULL)
                     THEN 'roi_pct' END
            WHEN attested_row.headline_roi IS NULL AND attested_row.stats_roi IS NOT NULL
                AND NOT ('roi' = ANY (attested_row.attested))
              THEN 'roi_pct'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_pnl_proven
                         AND (attested_row.headline_pnl IS NOT NULL
                              OR attested_row.stats_pnl IS NOT NULL)
                     THEN 'pnl_usd' END
            WHEN attested_row.headline_pnl IS NULL AND attested_row.stats_pnl IS NOT NULL
                AND NOT ('pnl' = ANY (attested_row.attested))
              THEN 'pnl_usd'
          END,
          CASE
            WHEN attested_row.derived_board
              THEN CASE WHEN NOT attested_row.derived_win_rate_proven
                         AND (attested_row.headline_win_rate IS NOT NULL
                              OR attested_row.stats_win_rate IS NOT NULL)
                     THEN 'win_rate' END
            WHEN attested_row.headline_win_rate IS NULL AND attested_row.stats_win_rate IS NOT NULL
                AND NOT ('win_rate' = ANY (attested_row.attested))
              THEN 'win_rate'
          END,
          CASE WHEN attested_row.stats_mdd IS NOT NULL AND NOT ('mdd' = ANY (attested_row.attested))
            THEN 'max_drawdown' END,
          CASE WHEN attested_row.stats_copier_count IS NOT NULL
                AND NOT ('copier_count' = ANY (attested_row.attested))
                AND attested_row.sibling_copier_count IS NULL
            THEN 'copiers' END,
          CASE WHEN attested_row.stats_total_positions IS NOT NULL
                AND NOT ('total_positions' = ANY (attested_row.attested))
            THEN 'trades_count' END,
          CASE WHEN attested_row.stats_sharpe IS NOT NULL AND NOT ('sharpe' = ANY (attested_row.attested))
            THEN 'sharpe_ratio' END,
          CASE WHEN attested_row.stats_sortino IS NOT NULL AND NOT ('sortino' = ANY (attested_row.attested))
            THEN 'sortino_ratio' END,
          CASE WHEN attested_row.stats_calmar IS NOT NULL AND NOT ('calmar' = ANY (attested_row.attested))
            THEN 'calmar_ratio' END,
          CASE WHEN attested_row.stats_volatility IS NOT NULL
                AND NOT ('volatility' = ANY (attested_row.attested))
            THEN 'volatility_pct' END
        ]::pg_catalog.text[],
        NULL
      ) AS unevidenced_metrics,
      attested_row.trader_kind,
      attested_row.nickname AS handle,
      COALESCE(attested_row.avatar_url_mirror, attested_row.avatar_url_origin) AS avatar_url,
      attested_row.currency,
      -- A board-attested value is an observation of the selected board; a
      -- profile-attested value is as old as its capture, and so is a derived
      -- headline its entry evidence proved.
      LEAST(
        attested_row.board_scraped_at,
        CASE WHEN pg_catalog.cardinality(attested_row.profile_attested) > 0
          THEN attested_row.profile_captured_at END,
        CASE WHEN attested_row.derived_board
               AND (attested_row.derived_roi_proven
                    OR attested_row.derived_pnl_proven
                    OR attested_row.derived_win_rate_proven)
          THEN attested_row.derived_captured_at END,
        -- A carried copier count is an observation of its sibling board.
        CASE WHEN NOT ('copier_count' = ANY (attested_row.attested))
               AND attested_row.sibling_copier_count IS NOT NULL
          THEN attested_row.sibling_copier_scraped_at END
      ) AS as_of
    FROM merged_rows AS attested_row
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'platform', score_row.platform,
        'market_type', score_row.market_type,
        'trader_key', score_row.trader_key,
        'board_rank', score_row.board_rank,
        'roi_pct', score_row.roi_pct,
        'pnl_usd', score_row.pnl_usd,
        'win_rate', score_row.win_rate,
        -- NULL without a published win rate: a basis never stands alone.
        'win_rate_basis', CASE
                            WHEN score_row.win_rate IS NOT NULL
                              THEN score_row.stats_win_rate_basis
                          END,
        'max_drawdown', score_row.max_drawdown,
        'copiers', score_row.copiers,
        'trades_count', score_row.trades_count,
        'sharpe_ratio', score_row.sharpe_ratio,
        'sortino_ratio', score_row.sortino_ratio,
        'calmar_ratio', score_row.calmar_ratio,
        'volatility_pct', score_row.volatility_pct,
        'unevidenced_metrics', pg_catalog.to_jsonb(score_row.unevidenced_metrics),
        'trader_kind', score_row.trader_kind,
        'handle', score_row.handle,
        'avatar_url', score_row.avatar_url,
        'currency', score_row.currency,
        'as_of', score_row.as_of,
        'board_as_of', board_watermark.board_as_of
      )
      ORDER BY score_row.platform, score_row.board_rank, score_row.trader_key
    ),
    '[]'::pg_catalog.jsonb
  )
  FROM score_rows AS score_row
  LEFT JOIN alias_board_watermarks AS board_watermark
    ON board_watermark.platform = score_row.platform
  CROSS JOIN requested
  WHERE score_row.as_of > requested.requested_cutoff
$function$;

-- public.arena_score_inputs_publish_bundle_segment_json: the 20261203111529 body with its bot exclusion restored (1 place).
CREATE OR REPLACE FUNCTION public.arena_score_inputs_publish_bundle_segment_json(
  p_window text,
  p_per_platform_limit integer,
  p_max_age_hours integer,
  p_platforms text[],
  p_excluded_platforms text[],
  p_rank_after integer,
  p_rank_upto integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF p_window IS NULL OR p_window NOT IN ('7D', '30D', '90D') THEN
    RAISE EXCEPTION 'invalid score-input publish window: %', p_window
      USING ERRCODE = '22023';
  END IF;

  IF p_per_platform_limit IS NULL OR p_per_platform_limit <= 0 THEN
    RAISE EXCEPTION 'score-input publish limit must be positive: %',
      p_per_platform_limit
      USING ERRCODE = '22023';
  END IF;

  IF p_max_age_hours IS NULL OR p_max_age_hours <= 0 THEN
    RAISE EXCEPTION 'score-input publish max age must be positive: %',
      p_max_age_hours
      USING ERRCODE = '22023';
  END IF;

  -- score-bundle-segment@1. A segment is part of one season's bundle; the
  -- parts are one bundle only when they read one snapshot, so a partial read
  -- is refused outside REPEATABLE READ / SERIALIZABLE (one snapshot for the
  -- whole transaction). The full read (every filter NULL) is one statement
  -- and stays allowed everywhere, as before.
  IF (p_platforms IS NOT NULL OR p_excluded_platforms IS NOT NULL
      OR p_rank_after IS NOT NULL OR p_rank_upto IS NOT NULL)
     AND pg_catalog.current_setting('transaction_isolation')
         NOT IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION 'a score bundle segment must be read in a REPEATABLE READ transaction (isolation: %)',
      pg_catalog.current_setting('transaction_isolation')
      USING ERRCODE = '25001';
  END IF;
  IF pg_catalog.array_position(p_platforms, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_excluded_platforms, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'score bundle segment platforms must not contain NULL'
      USING ERRCODE = '22004';
  END IF;
  IF p_rank_after IS NOT NULL AND p_rank_upto IS NOT NULL
     AND p_rank_upto <= p_rank_after THEN
    RAISE EXCEPTION 'score bundle segment rank window is empty: (%, %]',
      p_rank_after, p_rank_upto
      USING ERRCODE = '22023';
  END IF;

  -- Physical boards belong to the window that starts at the top of the
  -- board (p_rank_after NULL); a later window of the same platforms carries
  -- only its score rows.
  IF p_rank_after IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'scoreRows', arena.publication_score_rows_segment_json(
        p_window, p_per_platform_limit, p_max_age_hours,
        p_platforms, p_excluded_platforms, p_rank_after, p_rank_upto
      ),
      'physicalBoards', '[]'::pg_catalog.jsonb
    );
  END IF;

  -- Every arena relation and the legacy score-row RPC are read by this one SQL
  -- statement, so scoreRows and physicalBoards share one statement snapshot.
  RETURN (
  WITH requested_window AS MATERIALIZED (
    SELECT CASE p_window
      WHEN '7D' THEN 7::pg_catalog.int2
      WHEN '30D' THEN 30::pg_catalog.int2
      WHEN '90D' THEN 90::pg_catalog.int2
      ELSE NULL::pg_catalog.int2
    END AS timeframe
  ),
  registry_boards AS MATERIALIZED (
    SELECT
      source_row.id AS source_id,
      source_row.slug AS registry_slug,
      COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      ) AS filter_source,
      requested.timeframe
    FROM arena.sources AS source_row
    CROSS JOIN requested_window AS requested
    WHERE requested.timeframe IS NOT NULL
      AND source_row.status = 'active'
      AND source_row.serving_mode = 'serving'
      -- bitget-bot-cumulative-rank-quarantine@1
      AND NOT (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      )
      AND requested.timeframe = ANY (
        COALESCE(source_row.timeframes_native, ARRAY[]::pg_catalog.int4[])
        || COALESCE(source_row.timeframes_derived, ARRAY[]::pg_catalog.int4[])
      )
      AND pg_catalog.btrim(
        COALESCE(source_row.meta->>'legacy_platform', '')
      ) <> 'null'
      AND (
        p_platforms IS NULL
        OR COALESCE(
             NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
             source_row.slug
           ) = ANY (p_platforms)
      )
      AND NOT (
        COALESCE(
          NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
          source_row.slug
        ) = ANY (COALESCE(p_excluded_platforms, ARRAY[]::pg_catalog.text[]))
      )
  ),
  latest_snapshot_attempt AS MATERIALIZED (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.source_id,
      snapshot.id AS latest_attempt_id,
      snapshot.scraped_at AS latest_attempt_scraped_at,
      snapshot.count_check_passed AS latest_attempt_passed
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    -- proven-count-gate@1 (#883): a crawl that read the whole board (its
    -- snapshot carries a population proof, lib/ingest/staging/count-check.ts)
    -- and only waits for the count gate to adopt the board's new size is not
    -- an attempt of the board; the board stays judged on its last PASSED
    -- snapshot by the rules below.
    WHERE NOT (
      snapshot.count_check_passed IS FALSE
      AND COALESCE(
        pg_catalog.jsonb_typeof(snapshot.meta) = 'object'
        AND snapshot.meta->>'count_population_proof'
            IN ('exhausted', 'reported_population_verified'),
        false
      )
    )
    ORDER BY
      snapshot.source_id,
      snapshot.scraped_at DESC,
      snapshot.id DESC
  ),
  passed_snapshots AS MATERIALIZED (
    SELECT
      snapshot.source_id,
      snapshot.id AS snapshot_id,
      snapshot.scraped_at,
      snapshot.actual_count,
      pg_catalog.count(*) OVER (
        PARTITION BY snapshot.source_id, snapshot.scraped_at
      )::bigint AS latest_passed_tie_count,
      pg_catalog.row_number() OVER (
        PARTITION BY snapshot.source_id
        ORDER BY snapshot.scraped_at DESC, snapshot.id DESC
      ) AS selected_order
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN registry_boards AS registry
      ON registry.source_id = snapshot.source_id
     AND registry.timeframe = snapshot.timeframe
    WHERE snapshot.count_check_passed
  ),
  latest_passed_snapshot AS MATERIALIZED (
    SELECT
      passed.source_id,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      passed.latest_passed_tie_count
    FROM passed_snapshots AS passed
    WHERE passed.selected_order = 1
  ),
  -- entry-counts:begin
  -- Same two numbers as before, answered from indexes (20261122): the old
  -- join fetched every entry row from the heap to read its rank (90,840 rows,
  -- 56,000 buffers, 5.5 s in production for 23 snapshots).
  --   entry_count: the primary key (scraped_at, snapshot_id, trader_id).
  --   rank_limited_entry_count: the (snapshot_id, rank) index, which does not
  --   carry scraped_at. It is used only when the snapshot has no entry with a
  --   different scraped_at (count by snapshot_id = count by primary key; the
  --   first set contains the second), in which case both sets are the same
  --   rows. Otherwise the exact heap count is taken, as before.
  passed_entry_counts AS MATERIALIZED (
    SELECT
      passed.snapshot_id,
      exact.entry_count,
      CASE
        WHEN any_time.entry_count = exact.entry_count
          THEN any_time.rank_limited_entry_count
        ELSE (
          SELECT pg_catalog.count(*)::bigint
          FROM arena.leaderboard_entries AS entry
          WHERE entry.snapshot_id = passed.snapshot_id
            AND entry.scraped_at = passed.scraped_at
            AND entry.rank <= p_per_platform_limit
        )
      END AS rank_limited_entry_count
    FROM latest_passed_snapshot AS passed
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*)::bigint AS entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
        AND entry.scraped_at = passed.scraped_at
    ) AS exact
    CROSS JOIN LATERAL (
      SELECT
        pg_catalog.count(*)::bigint AS entry_count,
        pg_catalog.count(*) FILTER (
          WHERE entry.rank <= p_per_platform_limit
        )::bigint AS rank_limited_entry_count
      FROM arena.leaderboard_entries AS entry
      WHERE entry.snapshot_id = passed.snapshot_id
    ) AS any_time
  ),
  -- entry-counts:end
  physical_board_evidence AS MATERIALIZED (
    SELECT
      registry.registry_slug,
      registry.filter_source,
      registry.timeframe,
      passed.snapshot_id,
      passed.scraped_at,
      passed.actual_count,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.entry_count, 0::bigint)
      END AS entry_count,
      p_per_platform_limit AS rank_limit,
      CASE
        WHEN passed.snapshot_id IS NULL THEN NULL::bigint
        ELSE COALESCE(entry_count.rank_limited_entry_count, 0::bigint)
      END AS rank_limited_entry_count,
      COALESCE(passed.latest_passed_tie_count, 0::bigint)
        AS latest_passed_tie_count,
      CASE
        WHEN passed.snapshot_id IS NULL
             AND attempt.latest_attempt_id IS NULL THEN 'missing'
        WHEN passed.snapshot_id IS NULL THEN 'failed'
        WHEN passed.latest_passed_tie_count > 1 THEN 'ambiguous_latest'
        WHEN attempt.latest_attempt_passed IS FALSE
             AND attempt.latest_attempt_scraped_at >= passed.scraped_at
          THEN 'latest_attempt_failed'
        WHEN passed.scraped_at
             > pg_catalog.statement_timestamp() + interval '5 minutes'
          THEN 'future'
        WHEN passed.scraped_at
             <= pg_catalog.statement_timestamp()
                - pg_catalog.make_interval(hours => p_max_age_hours)
          THEN 'stale'
        WHEN passed.actual_count::bigint
             IS DISTINCT FROM COALESCE(entry_count.entry_count, 0::bigint)
          THEN 'entry_count_mismatch'
        ELSE 'passed'
      END AS evidence_status,
      attempt.latest_attempt_id,
      attempt.latest_attempt_scraped_at,
      attempt.latest_attempt_passed
    FROM registry_boards AS registry
    LEFT JOIN latest_passed_snapshot AS passed
      ON passed.source_id = registry.source_id
    LEFT JOIN passed_entry_counts AS entry_count
      ON entry_count.snapshot_id = passed.snapshot_id
    LEFT JOIN latest_snapshot_attempt AS attempt
      ON attempt.source_id = registry.source_id
  ),
  physical_boards_json AS MATERIALIZED (
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'registry_slug', evidence.registry_slug,
          'filter_source', evidence.filter_source,
          'window', evidence.timeframe::text || 'D',
          'snapshot_id', evidence.snapshot_id,
          'scraped_at', evidence.scraped_at,
          'actual_count', evidence.actual_count,
          'entry_count', evidence.entry_count,
          'rank_limit', evidence.rank_limit,
          'rank_limited_entry_count', evidence.rank_limited_entry_count,
          'latest_passed_tie_count', evidence.latest_passed_tie_count,
          'evidence_status', evidence.evidence_status,
          'latest_attempt_id', evidence.latest_attempt_id,
          'latest_attempt_scraped_at', evidence.latest_attempt_scraped_at,
          'latest_attempt_passed', evidence.latest_attempt_passed
        )
        ORDER BY evidence.registry_slug
      ),
      '[]'::pg_catalog.jsonb
    ) AS payload
    FROM physical_board_evidence AS evidence
  )
  SELECT pg_catalog.jsonb_build_object(
    'scoreRows', arena.publication_score_rows_segment_json(
      p_window,
      p_per_platform_limit,
      p_max_age_hours,
      p_platforms,
      p_excluded_platforms,
      p_rank_after,
      p_rank_upto
    ),
    'physicalBoards', physical_boards.payload
  )
  FROM physical_boards_json AS physical_boards
  );
END;
$function$;

-- arena.freshness_expected_sources_internal: the 20261118113759 body with its bot exclusion restored (1 place).
CREATE OR REPLACE FUNCTION arena.freshness_expected_sources_internal(
  p_include_unsupported boolean
)
RETURNS TABLE (
  registry_slug text,
  filter_source text,
  exchange_name text,
  season_id text
)
LANGUAGE sql
STABLE
STRICT
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT
    source_row.slug AS registry_slug,
    COALESCE(
      NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
      source_row.slug
    ) AS filter_source,
    exchange_row.name AS exchange_name,
    (timeframe.day_count::text || 'D') AS season_id
  FROM arena.sources AS source_row
  JOIN arena.exchanges AS exchange_row
    ON exchange_row.id = source_row.exchange_id
  CROSS JOIN LATERAL (
    SELECT DISTINCT declared.day_count
    FROM unnest(
      source_row.timeframes_native || source_row.timeframes_derived
    ) AS declared(day_count)
    WHERE declared.day_count IN (7, 30, 90)
  ) AS timeframe
  WHERE source_row.status = 'active'
    AND source_row.serving_mode = 'serving'
    -- leaderboard-capture-contract-registration@1
    AND (
      p_include_unsupported
      OR arena.leaderboard_capture_contract_registered(
        source_row.id::integer,
        source_row.adapter_slug
      )
    )
    -- leaderboard-publication-source-isolation@1
    AND NOT EXISTS (
      SELECT 1
      FROM arena.leaderboard_publication_source_isolations AS isolation
      WHERE isolation.season_id = (timeframe.day_count::text || 'D')
        AND isolation.filter_source = COALESCE(
          NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
          source_row.slug
        )
    )
    -- bitget-bot-cumulative-rank-quarantine@1
    AND NOT (
      source_row.slug = ANY (
        ARRAY[
          'bitget_bots_futures',
          'bitget_bots_spot'
        ]::pg_catalog.text[]
      )
      OR source_row.adapter_slug = 'bitget_bots'
    )
    -- Historical registry imports used the JSON string "null" as a sentinel.
    -- Score inputs and source-watermark publication exclude it too.
    AND pg_catalog.btrim(
      COALESCE(source_row.meta->>'legacy_platform', '')
    ) <> 'null'
  ORDER BY
    exchange_row.name,
    source_row.slug,
    timeframe.day_count;
$function$;

-- public.arena_count_gate_pending_windows: the 20261204135757 body with its bot exclusion restored (1 place).
CREATE OR REPLACE FUNCTION public.arena_count_gate_pending_windows()
RETURNS TABLE (
  season_id text,
  filter_source text,
  registry_slug text,
  held_snapshot_id bigint,
  held_scraped_at timestamptz,
  held_actual_count integer,
  held_baseline_used integer,
  population_proof text,
  last_passed_scraped_at timestamptz,
  adopted_scraped_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  WITH registry_boards AS MATERIALIZED (
    SELECT
      source_row.id AS source_id,
      source_row.slug AS registry_slug,
      COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      ) AS filter_source,
      board.timeframe::pg_catalog.int2 AS timeframe
    FROM arena.sources AS source_row
    CROSS JOIN LATERAL pg_catalog.unnest(
      ARRAY[7, 30, 90]::pg_catalog.int4[]
    ) AS board(timeframe)
    WHERE source_row.status = 'active'
      AND source_row.serving_mode = 'serving'
      -- bitget-bot-cumulative-rank-quarantine@1
      AND NOT (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      )
      AND board.timeframe = ANY (
        COALESCE(source_row.timeframes_native, ARRAY[]::pg_catalog.int4[])
        || COALESCE(source_row.timeframes_derived, ARRAY[]::pg_catalog.int4[])
      )
      AND pg_catalog.btrim(
        COALESCE(source_row.meta->>'legacy_platform', '')
      ) <> 'null'
  )
  SELECT
    (registry.timeframe::pg_catalog.text || 'D') AS season_id,
    registry.filter_source,
    registry.registry_slug,
    held.id AS held_snapshot_id,
    held.scraped_at AS held_scraped_at,
    held.actual_count AS held_actual_count,
    held.baseline_used AS held_baseline_used,
    held.meta->>'count_population_proof' AS population_proof,
    passed.scraped_at AS last_passed_scraped_at,
    adopted.scraped_at AS adopted_scraped_at
  FROM registry_boards AS registry
  CROSS JOIN LATERAL (
    SELECT snapshot.id, snapshot.scraped_at, snapshot.actual_count,
           snapshot.baseline_used, snapshot.meta
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = false
      AND snapshot.scraped_at >= pg_catalog.statement_timestamp() - interval '3 days'
    ORDER BY snapshot.scraped_at DESC
    LIMIT 1
  ) AS held
  LEFT JOIN LATERAL (
    SELECT snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = true
      AND snapshot.scraped_at >= pg_catalog.statement_timestamp() - interval '3 days'
    ORDER BY snapshot.scraped_at DESC
    LIMIT 1
  ) AS passed ON true
  -- The FIRST passed crawl after the hold: the moment the gate adopted the
  -- new size. Later crawls must not move it, or each one would restart the
  -- reader's bounded wait for the rank publication.
  LEFT JOIN LATERAL (
    SELECT snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    WHERE snapshot.source_id = registry.source_id
      AND snapshot.timeframe = registry.timeframe
      AND snapshot.count_check_passed = true
      AND snapshot.scraped_at >= held.scraped_at
    ORDER BY snapshot.scraped_at ASC
    LIMIT 1
  ) AS adopted ON true
  -- proven-count-gate@1 (20261203111529): the crawl read the whole board.
  WHERE COALESCE(
          pg_catalog.jsonb_typeof(held.meta) = 'object'
          AND held.meta->>'count_population_proof'
              IN ('exhausted', 'reported_population_verified'),
          false
        )
  ORDER BY registry.filter_source, registry.timeframe, registry.registry_slug;
$function$;

-- public.arena_weekly_leaders: the 20261113012028 body with its bot exclusion restored (2 places).
CREATE OR REPLACE FUNCTION public.arena_weekly_leaders(
  p_limit integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  WITH sealed AS MATERIALIZED (
    SELECT sealed_source.filter_source, sealed_source.source_as_of
    FROM arena.public_sealed_rank_sources() AS sealed_source
    WHERE sealed_source.season_id = '7D'
  ),
  latest AS (
    SELECT DISTINCT ON (snapshot.source_id)
      snapshot.id,
      snapshot.source_id,
      snapshot.scraped_at
    FROM arena.leaderboard_snapshots AS snapshot
    JOIN arena.sources AS source_row
      ON source_row.id = snapshot.source_id
    -- public-snapshot-reader-sealed-freshness@1
    JOIN sealed
      ON sealed.filter_source = COALESCE(
        NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
        source_row.slug
      )
    WHERE snapshot.timeframe = 7
      AND snapshot.count_check_passed
      AND snapshot.actual_count > 0
      AND snapshot.scraped_at <= sealed.source_as_of
      AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
      AND source_row.serving_mode <> 'legacy'
      AND source_row.status = 'active'
      -- bitget-bot-cumulative-public-reader-quarantine@1
      AND NOT (
        source_row.slug = ANY (
          ARRAY[
            'bitget_bots_futures',
            'bitget_bots_spot'
          ]::pg_catalog.text[]
        )
        OR source_row.adapter_slug = 'bitget_bots'
      )
    ORDER BY snapshot.source_id, snapshot.scraped_at DESC
  ),
  pooled AS (
    SELECT
      entry.headline_roi,
      entry.headline_pnl,
      entry.headline_win_rate,
      entry.rank,
      COALESCE(entry.currency, source_row.currency) AS currency,
      latest.scraped_at AS as_of,
      trader.exchange_trader_id,
      trader.nickname,
      trader.trader_kind,
      trader.avatar_url_mirror,
      trader.avatar_url_origin,
      source_row.slug AS source,
      source_row.product_type,
      exchange_row.slug AS exchange_slug,
      exchange_row.name AS exchange_name,
      (7 = ANY(source_row.timeframes_derived)) AS derived
    FROM latest
    JOIN arena.leaderboard_entries AS entry
      ON entry.snapshot_id = latest.id
    JOIN arena.traders AS trader
      ON trader.id = entry.trader_id
    JOIN arena.sources AS source_row
      ON source_row.id = latest.source_id
    JOIN arena.exchanges AS exchange_row
      ON exchange_row.id = source_row.exchange_id
    WHERE entry.headline_roi IS NOT NULL
    ORDER BY entry.headline_roi DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  )
  SELECT pg_catalog.jsonb_build_object(
    'nonLegacyCount', (
      SELECT pg_catalog.count(*)
      FROM arena.sources AS source_row
      WHERE source_row.serving_mode <> 'legacy'
        AND source_row.status = 'active'
        -- bitget-bot-cumulative-public-reader-quarantine@1
        AND NOT (
          source_row.slug = ANY (
            ARRAY[
              'bitget_bots_futures',
              'bitget_bots_spot'
            ]::pg_catalog.text[]
          )
          OR source_row.adapter_slug = 'bitget_bots'
        )
    ),
    'rows', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'source', source,
          'exchangeSlug', exchange_slug,
          'exchangeName', exchange_name,
          'productType', product_type,
          'exchangeTraderId', exchange_trader_id,
          'nickname', nickname,
          'traderKind', trader_kind,
          'avatarMirrorUrl', avatar_url_mirror,
          'avatarOriginUrl', avatar_url_origin,
          'sourceRank', rank,
          'roi', headline_roi,
          'pnl', CASE
            WHEN headline_pnl IS NULL THEN NULL
            ELSE pg_catalog.jsonb_build_object(
              'value', headline_pnl,
              'currency', currency
            )
          END,
          'winRate', headline_win_rate,
          'derived', derived,
          'asOf', as_of
        )
        ORDER BY headline_roi DESC
      )
      FROM pooled
    ), '[]'::pg_catalog.jsonb),
    'bitmartWeekly', (
      SELECT source_row.meta->'weekly_arena_latest'
      FROM arena.sources AS source_row
      WHERE source_row.slug = 'bitmart_futures'
        AND (source_row.meta->>'weekly_arena_surface')::boolean IS TRUE
    )
  );
$function$;

-- public.arena_first_screen: the 20261114101605 body with its bot exclusion restored (1 place).
CREATE OR REPLACE FUNCTION public.arena_first_screen(
  p_source text,
  p_trader text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'source', source_row.slug,
    'exchangeTraderId', trader.exchange_trader_id,
    'nickname', trader.nickname,
    'avatarMirrorUrl', trader.avatar_url_mirror,
    'avatarOriginUrl', trader.avatar_url_origin,
    'walletAddress', trader.wallet_address,
    'traderKind', trader.trader_kind,
    'botStrategy', trader.bot_strategy,
    'currency', source_row.currency,
    'entries', COALESCE((
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'timeframe', entry.timeframe,
          'rank', entry.rank,
          'headlineRoi', LEAST(
            10000,
            GREATEST(-10000, entry.headline_roi)
          ),
          'headlinePnl', entry.headline_pnl,
          'headlineWinRate', CASE
            WHEN entry.headline_win_rate >= 0
             AND entry.headline_win_rate <= 100
            THEN entry.headline_win_rate
          END,
          'currency', entry.currency,
          'extras', COALESCE(entry.raw, '{}'::pg_catalog.jsonb),
          'asOf', entry.scraped_at
        )
        ORDER BY entry.timeframe
      )
      FROM (
        SELECT DISTINCT ON (candidate.timeframe) candidate.*
        FROM arena.leaderboard_entries AS candidate
        JOIN arena.leaderboard_snapshots AS snapshot
          ON snapshot.id = candidate.snapshot_id
        -- public-snapshot-reader-sealed-profile@1
        JOIN arena.public_sealed_rank_sources() AS sealed
          ON sealed.season_id = candidate.timeframe::text || 'D'
         AND sealed.filter_source = COALESCE(
           NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
           source_row.slug
         )
        WHERE candidate.trader_id = trader.id
          AND snapshot.count_check_passed
          AND snapshot.actual_count > 0
          AND snapshot.scraped_at <= sealed.source_as_of
          AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
          -- bitget-bot-cumulative-public-reader-quarantine@1
          AND NOT (
            source_row.slug = ANY (
              ARRAY[
                'bitget_bots_futures',
                'bitget_bots_spot'
              ]::pg_catalog.text[]
            )
            OR source_row.adapter_slug = 'bitget_bots'
          )
        ORDER BY candidate.timeframe, candidate.scraped_at DESC
      ) AS entry
    ), '[]'::pg_catalog.jsonb)
  )
  FROM arena.traders AS trader
  JOIN arena.sources AS source_row
    ON source_row.id = trader.source_id
  WHERE source_row.slug = p_source
    AND trader.exchange_trader_id = p_trader;
$function$;

-- public.arena_exchange_rankings: the 20261128165939 body with its bot exclusion restored (2 places).
CREATE OR REPLACE FUNCTION public.arena_exchange_rankings(
  p_timeframe integer
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'nonLegacyCount', (
      SELECT pg_catalog.count(*)
      FROM arena.sources AS source_count
      WHERE source_count.serving_mode <> 'legacy'
        AND source_count.status = 'active'
        -- bitget-bot-cumulative-public-reader-quarantine@1
        AND NOT (
          source_count.slug = ANY (
            ARRAY[
              'bitget_bots_futures',
              'bitget_bots_spot'
            ]::pg_catalog.text[]
          )
          OR source_count.adapter_slug = 'bitget_bots'
        )
    ),
    'timeframe', p_timeframe,
    'rows', CASE
      WHEN p_timeframe NOT IN (7, 30, 90) THEN '[]'::pg_catalog.jsonb
      ELSE COALESCE((
        SELECT pg_catalog.jsonb_agg(
          source_projection.row_object
          ORDER BY source_projection.ranked_traders DESC
        )
        FROM (
          SELECT
            pg_catalog.jsonb_build_object(
              'source', source_row.slug,
              'exchangeSlug', exchange_row.slug,
              'exchangeName', exchange_row.name,
              'productType', source_row.product_type,
              'currency', source_row.currency,
              'derived', p_timeframe = ANY(source_row.timeframes_derived),
              'asOf', aggregate_row.as_of,
              'rankedTraders', aggregate_row.ranked_traders,
              'medianRoi', aggregate_row.median_roi,
              'topDecileRoi', aggregate_row.top_decile_roi,
              'pctProfitable', aggregate_row.pct_profitable,
              'copierPnl', CASE
                WHEN aggregate_row.copier_pnl IS NULL THEN NULL
                ELSE pg_catalog.jsonb_build_object(
                  'value', aggregate_row.copier_pnl,
                  'currency', source_row.currency
                )
              END,
              'botShare', aggregate_row.bot_share
            ) AS row_object,
            aggregate_row.ranked_traders
          FROM arena.sources AS source_row
          JOIN arena.exchanges AS exchange_row
            ON exchange_row.id = source_row.exchange_id
          CROSS JOIN LATERAL (
            SELECT
              latest.scraped_at AS as_of,
              pg_catalog.count(*) AS ranked_traders,
              pg_catalog.percentile_cont(0.5) WITHIN GROUP (
                ORDER BY entry.headline_roi
              ) FILTER (
                WHERE entry.headline_roi IS NOT NULL
              ) AS median_roi,
              pg_catalog.percentile_cont(0.9) WITHIN GROUP (
                ORDER BY entry.headline_roi
              ) FILTER (
                WHERE entry.headline_roi IS NOT NULL
              ) AS top_decile_roi,
              CASE
                WHEN pg_catalog.count(entry.headline_roi) = 0 THEN NULL
                ELSE pg_catalog.round(
                  100.0 * pg_catalog.count(*) FILTER (
                    WHERE entry.headline_roi > 0
                  ) / pg_catalog.count(entry.headline_roi),
                  1
                )
              END AS pct_profitable,
              -- exchange-rankings-stats-pk-lookup@1: at most one trader_stats row
              -- per (trader_id, timeframe) primary key, looked up per entry.
              pg_catalog.sum((
                SELECT stats.copier_pnl
                FROM arena.trader_stats AS stats
                WHERE stats.trader_id = trader.id
                  AND stats.timeframe = p_timeframe
              )) AS copier_pnl,
              pg_catalog.round(
                100.0 * pg_catalog.count(*) FILTER (
                  WHERE trader.trader_kind = 'bot'
                ) / pg_catalog.count(*),
                1
              ) AS bot_share
            FROM (
              SELECT snapshot.id, snapshot.scraped_at
              FROM arena.leaderboard_snapshots AS snapshot
              -- public-snapshot-reader-sealed-freshness@1
              JOIN arena.public_sealed_rank_sources() AS sealed
                ON sealed.season_id = (p_timeframe::text || 'D')
               AND sealed.filter_source = COALESCE(
                 NULLIF(pg_catalog.btrim(source_row.meta->>'legacy_platform'), ''),
                 source_row.slug
               )
              WHERE snapshot.source_id = source_row.id
                AND snapshot.timeframe = p_timeframe
                AND snapshot.count_check_passed
                AND snapshot.actual_count > 0
                AND snapshot.scraped_at <= sealed.source_as_of
                AND snapshot.scraped_at > pg_catalog.statement_timestamp() - interval '48 hours'
              ORDER BY snapshot.scraped_at DESC
              LIMIT 1
            ) AS latest
            JOIN arena.leaderboard_entries AS entry
              ON entry.snapshot_id = latest.id
            JOIN arena.traders AS trader
              ON trader.id = entry.trader_id
            GROUP BY latest.scraped_at
          ) AS aggregate_row
          WHERE source_row.serving_mode <> 'legacy'
            AND source_row.status = 'active'
            -- bitget-bot-cumulative-public-reader-quarantine@1
            AND NOT (
              source_row.slug = ANY (
                ARRAY[
                  'bitget_bots_futures',
                  'bitget_bots_spot'
                ]::pg_catalog.text[]
              )
              OR source_row.adapter_slug = 'bitget_bots'
            )
        ) AS source_projection
      ), '[]'::pg_catalog.jsonb)
    END
  );
$function$;

DO $restored_bodies$
DECLARE
  v_bad text;
BEGIN
  SELECT pg_catalog.string_agg(pinned.signature, ', ' ORDER BY pinned.signature)
    INTO v_bad
    FROM (
      VALUES
      ('arena.publication_score_rows_segment_json(text,integer,integer,text[],text[],integer,integer)',
       'b17295bb9306444183c97df0e08eedb6b60793b3772546370711b3645bdfaa56',
       '81c7a8c7ccb7542d3a993884309918150c4fcdaed33e8ec6a52db32ec5995114'),
      ('public.arena_score_inputs_publish_bundle_segment_json(text,integer,integer,text[],text[],integer,integer)',
       '06dc0b35a13ab5c7e922995b6c396ca1e89850894dd022c18b6fa0af7531e952',
       '488bf2f85f9e8c9958f80d677ce4d149f84a935e0cf258d76ea7ae56155013e9'),
      ('arena.freshness_expected_sources_internal(boolean)',
       '23654017ae0add2061a01b183b854c4d2f86d6623772c2baf4fc32a5cf8b8e86',
       'fe36a084cde8b688bb104f8f8a7d7b358342cf31a60bbe80a7e29c8ad621df0f'),
      ('public.arena_count_gate_pending_windows()',
       'b98c46ca9a6e4afab893469acf4fc33a47b1e928a8c1cf3d231bd7a689a7333d',
       '21378e4d9faea72c6acfcd1c6a54f37ee3f7174eb85161cecf33990accb37755'),
      ('public.arena_weekly_leaders(integer)',
       '092ab5bdfdf33606af8a3c2b7be485a7b9adb38bbf2c408934774719b51fcd1f',
       '72d317550aa83e18cb6cbec3e20f16dbf060a5947a4e0560b27554dafa2cd2b8'),
      ('public.arena_first_screen(text,text)',
       'da0f2247eed149375157a2d7a0c05daaf83ed7c06869325b0da51ee2b6d7f10d',
       '33c8ceeceac1e2a13ac0493ea6a679a1f6c404728182f96a981c45a29e3e5fdd'),
      ('public.arena_exchange_rankings(integer)',
       '90888d37fe02ce7a2d579dc30d53834d47d9ea7dc7f069641094caf93eb83ea5',
       'cb73f6e5f368a27678e942e197b4542fe59863b7e0732064a50433d1ffc9b1e1')
    ) AS pinned(signature, released_sha256, restored_sha256)
    JOIN pg_catalog.pg_proc AS function_row
      ON function_row.oid = pg_catalog.to_regprocedure(pinned.signature)
   WHERE pg_catalog.encode(
           pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
         <> pinned.restored_sha256;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'bitget bot rollback: function(s) not restored: %', v_bad;
  END IF;
END
$restored_bodies$;

DELETE FROM arena.leaderboard_publication_source_isolations AS isolation
 WHERE isolation.filter_source IN ('bitget_bots_futures', 'bitget_bots_spot');

-- The rank guard of 20261115013558, verbatim.
ALTER TABLE public.leaderboard_ranks
  DROP CONSTRAINT leaderboard_ranks_block_bitget_bot_outside_windows;
ALTER TABLE public.leaderboard_ranks
  ADD CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority
  CHECK (
    source <> ALL (
      ARRAY[
        'bitget_bots_futures',
        'bitget_bots_spot'
      ]::pg_catalog.text[]
    )
  ) NOT VALID;
ALTER TABLE public.leaderboard_ranks
  VALIDATE CONSTRAINT leaderboard_ranks_block_cumulative_bitget_bot_authority;

COMMENT ON CONSTRAINT
  leaderboard_ranks_block_cumulative_bitget_bot_authority
  ON public.leaderboard_ranks IS
  'Blocks Bitget inception-cumulative bot metrics from public timeframe ranks until an explicit promotion migration.';

DO $postflight$
DECLARE
  v_lost text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM arena.freshness_expected_sources_internal(true) AS declared
     WHERE declared.filter_source IN ('bitget_bots_futures', 'bitget_bots_spot')
  ) THEN
    RAISE EXCEPTION 'bitget bot rollback postflight: a bot source is still declared';
  END IF;

  SELECT pg_catalog.string_agg(before.season_id, ', ' ORDER BY before.season_id)
    INTO v_lost
    FROM bitget_bot_rollback_serving_before AS before
   WHERE NOT EXISTS (
     SELECT 1
       FROM arena.public_ranked_leaderboard_serving_seasons(pg_catalog.statement_timestamp())
         AS serving
      WHERE serving.season_id = before.season_id
   );
  IF v_lost IS NOT NULL THEN
    RAISE EXCEPTION 'bitget bot rollback would stop serving season(s): %', v_lost;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
