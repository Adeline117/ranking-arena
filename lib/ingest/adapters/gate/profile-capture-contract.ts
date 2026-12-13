/**
 * gate_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why (#953): the board parser takes no trade count (a board trade_num is
 * recorded for one cycle only, fixtures/board-pnl-currency-probe-20261201.json,
 * which cannot show it is a value of the window), so the trade count of a
 * Gate trader comes only from the profile
 * (data.{seven,month,three_month}_profit.trade_num, stored as
 * total_positions). Publication outputs a profile value only when a
 * registered profile capture contract attests it. Without this contract the
 * value is stored for every profiled trader and never published.
 *
 * Window scope: 7D, 30D and 90D. trader/detail/{id} answers with every window
 * in ONE response, under the block keys seven_profit / month_profit /
 * three_month_profit next to the lifetime block `profit`. The recorded
 * response (fixtures/detail-fut.json, leader 16553, live capture 2026-06-11)
 * shows trade_num is the count of the block's own window:
 *   trade_num   23 / 59 / 178   (lifetime block: 356)
 *   win_num     17 / 33 / 110   (221)
 *   loss_num     6 / 26 /  68   (135)
 *   trade_num = win_num + loss_num in every block, and the response's own
 *   trading_frequency (trades per day) is trade_num over the window length:
 *   3.28 = 23 / 7, 1.96 = 59 / 30, 1.97 = 178 / 90.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { detail, profitChart, positionComposition, timeframe }
 * whose url is the exact per-TF profit_chart request. Its query (leader_id,
 * data_type, sub_website_id) is the request projection, so the manifest binds
 * the page to the trader and the timeframe; the response hash covers the
 * whole bundle, detail included. detail is fetched in the same call with the
 * same leader id, never from a cross-attempt cache (the adapter no longer
 * session-caches it). The window is bound twice: by data_type in the request
 * projection and by the block key of the metric path (byTimeframe), so a
 * value read from another window's block is a projection mismatch.
 *
 * Attested metric. Provenance: native, the exchange's own count for the
 * window. Nothing Arena computes is attested.
 *   total_positions  detail.data.{seven|month|three_month}_profit.trade_num
 *
 * Not attested, on purpose:
 * - sharpe (sharp_ratio): 3.56 in all three window blocks and in the lifetime
 *   block of the recorded response, so the profile field is not shown to be a
 *   value of the window.
 * - copier_count (curr_follow_num): 80 in every block; the current count, not
 *   a value of the window.
 * - win_rate: the parser's value is win_num / trade_num, a ratio Arena
 *   computes, not a field the exchange sends.
 * - roi, pnl, mdd (simple_profit_rate, profit, max_drawdown): they differ per
 *   block, but the board already supplies them with board evidence for every
 *   ranked trader. Listing them here would add nothing to publication and
 *   would let a rounding difference in one of them (the parser rounds
 *   percentages to four decimals) void the whole capture, trade count
 *   included.
 *
 * gate_cfd shares the adapter but has its own endpoints and no contract.
 *
 * Imports types only, so the contract registry can load it without the
 * worker-only adapter (and without an import cycle).
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.gate.com'
const PROFIT_CHART_PATH = '/apiw/v2/copy/leader/profit_chart'

/** The per-TF profit_chart request getProfile records as the page url. */
export const GATE_PROFILE_PROFIT_CHART_URL = `${ORIGIN}${PROFIT_CHART_PATH}`

export const GATE_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  document: 'arena.profile-capture-contract@1',
  captureContract: 'gate_futures-profile-capture@1',
  sourceSlug: 'gate_futures',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'profile_bundle',
      origin: ORIGIN,
      pathname: PROFIT_CHART_PATH,
      queryAllowlist: ['sub_website_id', 'leader_id', 'data_type'],
      required: true,
    },
  ],
  metrics: {
    total_positions: {
      endpoint: 'profile_bundle',
      path: [
        'detail',
        'data',
        { byTimeframe: { '7': 'seven_profit', '30': 'month_profit', '90': 'three_month_profit' } },
        'trade_num',
      ],
      transform: 'identity',
    },
  },
}
