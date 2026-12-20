/**
 * The derive-boards stats query, in a dependency-free module so PG17 proofs
 * (supabase/migrations/__tests__/trader-stats-drop-tf-roi-index.pg17.sh)
 * plan the exact SQL the worker runs instead of a hand-made copy.
 *
 * Parameters: $1 source id, $2 eligible trader ids (bigint[]), $3 timeframe,
 * $4 board time (timestamptz), $5 max stat age in hours (numeric).
 * `evidence_fresh` is the RPC's capture freshness rule
 * (arena.record_derived_leaderboard_evidence, 20261128211446).
 */
export type DeriveBoardSortColumn = 'roi' | 'pnl' | 'win_rate'

export function deriveBoardStatsSql(sortColumn: DeriveBoardSortColumn): string {
  if (sortColumn !== 'roi' && sortColumn !== 'pnl' && sortColumn !== 'win_rate') {
    throw new TypeError(`[derive-boards] unsupported sort column ${String(sortColumn)}`)
  }
  // sortColumn is registry-constrained (checked above) — safe to inline.
  return `SELECT t.id AS trader_id, t.exchange_trader_id, t.nickname, t.avatar_url_origin,
              t.wallet_address, t.trader_kind, t.bot_strategy,
              s.roi::text, s.pnl::text, s.win_rate::text, s.mdd::text, s.as_of::text AS as_of,
              s.profile_evidence_attempt_seq AS evidence_attempt_seq,
              s.profile_evidence_metrics AS evidence_metrics,
              COALESCE(
                o.terminal_state = 'complete'
                  AND a.source_id = t.source_id
                  AND a.trader_id = s.trader_id
                  AND a.timeframe = s.timeframe
                  AND a.recorded_started_at > $4::timestamptz - $5::numeric * interval '1 hour'
                  AND o.recorded_completed_at <= $4::timestamptz,
                false
              ) AS evidence_fresh
         FROM arena.trader_stats s
         JOIN arena.traders t ON t.id = s.trader_id
         LEFT JOIN arena.profile_acquisition_outcomes o
                ON o.attempt_seq = s.profile_evidence_attempt_seq
         LEFT JOIN arena.profile_acquisition_attempts a
                ON a.attempt_seq = o.attempt_seq
        WHERE t.source_id = $1
          AND t.id = ANY($2::bigint[])
          AND s.timeframe = $3
          AND s.${sortColumn} IS NOT NULL
          AND s.as_of > $4::timestamptz - $5::numeric * interval '1 hour'
        ORDER BY s.${sortColumn} DESC, t.id`
}
