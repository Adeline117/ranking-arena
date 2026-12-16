/**
 * xt_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why (#1421): the futures board (leader-list-v3) has no trade-count column,
 * so the trade count of an XT futures trader comes only from the profile
 * (leader-stats result.totalTransactions, stored as total_positions).
 * Publication outputs a profile value only when a registered profile capture
 * contract attests it; without this contract the value is stored for every
 * profiled trader and never published (the public 90D trade count of
 * xt_futures was empty for every row of the top 500).
 *
 * Window scope: 7D, 30D and 90D. getProfile sends one
 *   GET /fapi/user/v1/public/copy-trade/leader-stats?accountId={id}&recentDays={7|30|90}
 * per window. Evidence: the recorded live responses of two traders, all three
 * windows each, captured from the public (no login) API within seconds on
 * 2026-12-16T21:09:37Z
 * (__tests__/fixtures/profile-stats-{trader}-{7,30,90}.json):
 *   trader 4612442474598781734  totalTransactions   4 /  81 / 344
 *   trader 4612451058478890182  totalTransactions   2 /   8 /  37
 * In every block totalTransactions = profitCount + lossCount (90D of the first
 * trader 206 + 138), winRate = profitCount / totalTransactions (0.5988 =
 * 206 / 344) and tradeFrequency = totalTransactions / cycleTradeDays
 * (26.46 = 344 / 13). cycleTradeDays is the number of days in the window with
 * a trade, not the window length, so the count belongs to the requested
 * window; tradeDays (668 / 321) is the lifetime figure and stays the same in
 * all three windows. leader-symbol-prefer does not always list every symbol
 * (the first trader's 30D and 90D list three, summing to 80 of 81 and 287 of
 * 344; the second trader's 90D lists five, summing to 37 of 37), so its
 * per-symbol counts are no cross-check of the total and are not part of the
 * contract.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { detail, stats, symbolPrefer, timeframe }
 * whose url is the exact per-TF leader-stats request. The response does not
 * echo the trader or the window, so the request projection (accountId,
 * recentDays) binds both; the response hash covers the whole bundle. The
 * parser reads the block's window from the bundle's timeframe, so a page of
 * another window yields no block for this one.
 *
 * Attested metric. Provenance: native, the exchange's own count for the
 * window. Nothing Arena computes is attested.
 *   total_positions  stats.result.totalTransactions
 *
 * Not attested, on purpose:
 * - roi, pnl, mdd, win rate (recentRate, totalEarnings, maxRetraction,
 *   winRate): the board already supplies them with board evidence for every
 *   ranked trader; listing them adds nothing public and would let a rounding
 *   difference in any of them void the whole capture, trade count included.
 * - copier count (detail currentFollowNumber): leader-detail-v2 is not
 *   per window.
 * - Sharpe: XT sends none.
 *
 * xt_spot shares the adapter but has no contract (it is out of serving).
 * XT profile endpoints do not differ by account kind, so every xt_futures
 * profile attempt is covered (no profileCaptureApplies hook).
 *
 * The endpoint URL lives here (not in index.ts) so the contract and the
 * request builder cannot drift apart; this module imports types only, so the
 * contract registry can load it without the worker-only adapter.
 *
 * Any change to this object requires bumping @n and registering the new hash.
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.xt.com'
const FUTURES_BASE_PATH = '/fapi/user/v1/public/copy-trade'
const LEADER_STATS_PATH = `${FUTURES_BASE_PATH}/leader-stats`

/** Base of the futures copy-trade endpoints getProfile requests. */
export const XT_FUTURES_COPY_TRADE_BASE = `${ORIGIN}${FUTURES_BASE_PATH}`

/** The per-TF leader-stats request getProfile records as the page url. */
export const XT_FUTURES_LEADER_STATS_URL = `${ORIGIN}${LEADER_STATS_PATH}`

export const XT_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  // Literal (not the imported constant): contract.ts imports this module for
  // its registry, so a value import back would read it before initialisation.
  document: 'arena.profile-capture-contract@1',
  captureContract: 'xt_futures-profile-capture@1',
  sourceSlug: 'xt_futures',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'leader_stats',
      origin: ORIGIN,
      pathname: LEADER_STATS_PATH,
      queryAllowlist: ['accountId', 'recentDays'],
      required: true,
    },
  ],
  metrics: {
    total_positions: {
      endpoint: 'leader_stats',
      path: ['stats', 'result', 'totalTransactions'],
      transform: 'identity',
    },
  },
}
