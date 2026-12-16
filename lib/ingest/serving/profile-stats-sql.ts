/**
 * Tier-B/C profile stats upsert (publishProfile).
 *
 * Kept in a dependency-free module so the exact production statement can be
 * executed against an isolated PostgreSQL 17 cluster
 * (supabase/migrations/__tests__/profile-acquisition-evidence.pg17.sh)
 * without loading the worker DB pool.
 *
 * Parameters: $1 trader_id, $2 timeframe, $3 as_of, $4 currency, $5 roi,
 * $6 pnl, $7 sharpe, $8 mdd, $9 win_rate, $10 win_positions,
 * $11 total_positions, $12 copier_pnl, $13 copier_count, $14 aum, $15 volume,
 * $16 profit_share_rate, $17 holding seconds, $18 trading_preferences jsonb,
 * $19 extras jsonb, $20 preserve fill metrics, $21 profile evidence attempt
 * seq (NULL when this publish carries no attempt-bound profile evidence),
 * $22 profile evidence metrics.
 *
 * Evidence (20261116215328): an attested publish replaces the row's profile
 * attestation with its own; the table trigger accepts it only for a complete
 * capture of this trader and timeframe and only for values equal to the
 * captured ones. Any other publish keeps the pointer, and the trigger strips
 * each attested metric whose value it changed. #489's board pointer is never
 * written here, so its trigger strips board-attested values this changes.
 * The values this statement does not change are recent board-attested
 * copier_count, sharpe, mdd, win_rate and total_positions that this publish
 * does not attest itself (see BOARD_COPIER_COUNT_KEEP_HOURS, #1057, #1399).
 */
export const PROFILE_PUBLICATION_EPOCH_KEY = '_arena_profile_publication_epoch_ms'

/**
 * extras keys the board writer owns on a profile-published row: the
 * identity_merge facts of the ranked account (bitget_cfd, #586). A profile
 * publish otherwise replaces extras with its own, which would erase them
 * until the next board write. Keep in step with the key list in the upsert
 * below (the PG17 proof runs that statement verbatim, so it is not built
 * from this constant).
 */
export const BOARD_OWNED_EXTRAS_KEYS = [
  'ranked_portfolio_id',
  'ranked_portfolio_type',
  'merged_portfolio_count',
] as const

/**
 * How long after the board capture a profile write keeps the board-attested
 * copier count. A trader on the current board is re-attested every board
 * cadence, so the kept value is one cadence old at most; this bound only
 * matters for a trader who left the board (or a board that stopped), whose
 * row no board write refreshes. 48h is the public serving horizon of a board
 * (PUBLIC_SERVING_SOURCE_MAX_AGE_HOURS): past it the board value is not
 * published anyway, and the profile value takes over again.
 */
export const BOARD_COPIER_COUNT_KEEP_HOURS = 48

/**
 * The same bound for the window metrics a board write attests (sharpe, mdd,
 * win_rate, total_positions, #1399). Kept equal to the copier count's.
 */
export const BOARD_EVIDENCED_KEEP_HOURS = BOARD_COPIER_COUNT_KEEP_HOURS

export const PROFILE_STATS_UPSERT_SQL = `INSERT INTO arena.trader_stats
           (trader_id, timeframe, as_of, currency, roi, pnl, sharpe, mdd, win_rate,
            win_positions, total_positions, copier_pnl, copier_count, aum, volume,
            profit_share_rate, holding_duration_avg, trading_preferences, extras,
            profile_evidence_attempt_seq, profile_evidence_metrics)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                 make_interval(secs => $17), $18, $19, $21::bigint, $22::text[])
         ON CONFLICT (trader_id, timeframe) DO UPDATE SET
           -- A partial fill crawl retains older fill metrics. Its row-level
           -- freshness must therefore be the older observation, never "now".
           -- A board-attested metric this write keeps (the branches below) is
           -- as old as its board capture: the row's as_of is then that capture
           -- time, so a reader aging the row by as_of never shows a kept value
           -- as fresher than it is.
           as_of = CASE WHEN $20
             THEN LEAST(arena.trader_stats.as_of, EXCLUDED.as_of)
             WHEN EXISTS (
                    SELECT 1
                      FROM pg_catalog.unnest(COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[])) AS kept(metric)
                     WHERE kept.metric IN ('copier_count', 'sharpe', 'mdd', 'win_rate', 'total_positions')
                       AND NOT ($21::bigint IS NOT NULL
                                AND kept.metric = ANY (COALESCE($22::text[], ARRAY[]::text[]))))
              AND (SELECT board_raw.fetched_at
                     FROM arena.raw_objects AS board_raw
                    WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                  > EXCLUDED.as_of - interval '48 hours'
             THEN LEAST(EXCLUDED.as_of,
                        (SELECT board_raw.fetched_at
                           FROM arena.raw_objects AS board_raw
                          WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id))
             ELSE EXCLUDED.as_of
           END,
           currency = EXCLUDED.currency,
           roi = EXCLUDED.roi, pnl = EXCLUDED.pnl,
           -- Window metrics a board write attested (#1399): a profile write
           -- that does not attest the metric keeps the value a board write
           -- attested within 48 hours (BOARD_EVIDENCED_KEEP_HOURS), so the
           -- board trigger sees no change and keeps the evidence. Overwriting
           -- it replaced a publishable value with one nothing attests, and
           -- the public row lost the metric. A profile capture whose contract
           -- attests the metric writes its own value, as before.
           sharpe = CASE
             WHEN 'sharpe' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
              AND NOT ($21::bigint IS NOT NULL
                       AND 'sharpe' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
              AND (SELECT board_raw.fetched_at
                     FROM arena.raw_objects AS board_raw
                    WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                  > EXCLUDED.as_of - interval '48 hours'
               THEN arena.trader_stats.sharpe
             ELSE EXCLUDED.sharpe
           END,
           mdd = CASE
             WHEN 'mdd' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
              AND NOT ($21::bigint IS NOT NULL
                       AND 'mdd' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
              AND (SELECT board_raw.fetched_at
                     FROM arena.raw_objects AS board_raw
                    WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                  > EXCLUDED.as_of - interval '48 hours'
               THEN arena.trader_stats.mdd
             ELSE EXCLUDED.mdd
           END,
           win_rate = CASE WHEN $20 THEN arena.trader_stats.win_rate ELSE CASE
               WHEN 'win_rate' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
                AND NOT ($21::bigint IS NOT NULL
                         AND 'win_rate' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
                AND (SELECT board_raw.fetched_at
                       FROM arena.raw_objects AS board_raw
                      WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                    > EXCLUDED.as_of - interval '48 hours'
                 THEN arena.trader_stats.win_rate
               ELSE EXCLUDED.win_rate
             END END,
           -- win_positions is the numerator of total_positions (the page's
           -- winning-trade share). When the board total is kept, no winning
           -- count is proven to belong to it (most boards carry none, and the
           -- board write keeps an earlier profile count by COALESCE), so the
           -- share becomes unavailable rather than mixing two sources.
           win_positions = CASE WHEN $20 THEN arena.trader_stats.win_positions ELSE CASE
               WHEN 'total_positions' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
                AND NOT ($21::bigint IS NOT NULL
                         AND 'total_positions' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
                AND (SELECT board_raw.fetched_at
                       FROM arena.raw_objects AS board_raw
                      WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                    > EXCLUDED.as_of - interval '48 hours'
                 THEN NULL
               ELSE EXCLUDED.win_positions
             END END,
           total_positions = CASE WHEN $20 THEN arena.trader_stats.total_positions ELSE CASE
               WHEN 'total_positions' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
                AND NOT ($21::bigint IS NOT NULL
                         AND 'total_positions' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
                AND (SELECT board_raw.fetched_at
                       FROM arena.raw_objects AS board_raw
                      WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                    > EXCLUDED.as_of - interval '48 hours'
                 THEN arena.trader_stats.total_positions
               ELSE EXCLUDED.total_positions
             END END,
           copier_pnl = EXCLUDED.copier_pnl,
           -- The copier count is a current value, and the board is its only
           -- evidence (no profile contract attests it). A profile write that
           -- does not attest it keeps the value a board write attested within
           -- BOARD_COPIER_COUNT_KEEP_HOURS (48, written out because the PG17
           -- proofs run this statement verbatim), so the board trigger sees
           -- no change and keeps the evidence (#1057).
           copier_count = CASE
             WHEN 'copier_count' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))
              AND NOT ($21::bigint IS NOT NULL
                       AND 'copier_count' = ANY (COALESCE($22::text[], ARRAY[]::text[])))
              AND (SELECT board_raw.fetched_at
                     FROM arena.raw_objects AS board_raw
                    WHERE board_raw.id = arena.trader_stats.evidence_raw_object_id)
                  > EXCLUDED.as_of - interval '48 hours'
               THEN arena.trader_stats.copier_count
             ELSE EXCLUDED.copier_count
           END,
           aum = EXCLUDED.aum, volume = EXCLUDED.volume,
           profit_share_rate = EXCLUDED.profit_share_rate,
           holding_duration_avg = CASE WHEN $20 THEN arena.trader_stats.holding_duration_avg ELSE EXCLUDED.holding_duration_avg END,
           trading_preferences = EXCLUDED.trading_preferences,
           -- A full publish replaces extras, except the keys the board owns
           -- (BOARD_OWNED_EXTRAS_KEYS), which only a board write changes.
           extras = CASE WHEN $20
             THEN COALESCE(arena.trader_stats.extras, '{}'::jsonb) || EXCLUDED.extras
             ELSE EXCLUDED.extras || COALESCE((
               SELECT jsonb_object_agg(kept.key, kept.value)
                 FROM jsonb_each(arena.trader_stats.extras) AS kept
                WHERE kept.key = ANY (ARRAY['ranked_portfolio_id', 'ranked_portfolio_type',
                                            'merged_portfolio_count'])
             ), '{}'::jsonb)
           END,
           -- An attested publish replaces the profile attestation; any other
           -- publish keeps the pointer, and the table trigger strips each
           -- attested metric whose value this write changed.
           profile_evidence_attempt_seq = CASE WHEN $21::bigint IS NULL
             THEN arena.trader_stats.profile_evidence_attempt_seq
             ELSE EXCLUDED.profile_evidence_attempt_seq
           END,
           profile_evidence_metrics = CASE WHEN $21::bigint IS NULL
             THEN arena.trader_stats.profile_evidence_metrics
             ELSE EXCLUDED.profile_evidence_metrics
           END
         -- Profile ordering is independent from board as_of. The internal
         -- numeric watermark is written by every accepted profile and avoids
         -- timestamp parsing failures from arbitrary source extras.
         WHERE COALESCE(
           CASE WHEN jsonb_typeof(arena.trader_stats.extras -> '${PROFILE_PUBLICATION_EPOCH_KEY}') = 'number'
             THEN (arena.trader_stats.extras ->> '${PROFILE_PUBLICATION_EPOCH_KEY}')::numeric
           END,
           -1
         ) <= extract(epoch FROM EXCLUDED.as_of) * 1000`
