/**
 * btcc_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why: the BTCC board is 30D only (trader/page rateProfit / totalNetProfit);
 * the 7D and 90D boards are derived from profile stats (derive-boards, spec
 * §0 / §1.1-C). Owner decision (#616): a derived board is served only with
 * an evidence chain, so the ROI and PnL it ranks on must be attested by the
 * profile capture that produced them.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { info, profitInfo, gain, profit, tradeAmount, symbolRate, timeframe }
 * (all public /documentary/traderHomePage responses, verbatim envelopes).
 * gain / profit / tradeAmount / symbolRate are POST {reportType, traderId};
 * the page url is the gain request with that body identity as its query, so
 * the request projection binds the trader and the window. The response hash
 * covers the whole bundle, profit included (fetched in the same call with
 * the same reportType and traderId).
 *
 * Attested metrics. Provenance of both: native — the exchange's own value for
 * the requested window (reportType 7 / 30 / 90; the UI labels them 7D / 1M /
 * 3M, the request names the day count). Nothing Arena computes is attested.
 *   roi  profit.data[last].dayTotalProfitRate  already percent; the last day
 *        of the window's daily cumulative series (= dayTotalProfit /
 *        dayTotalCostAmount, computed by BTCC). The native 30D board's
 *        rateProfit equals it (parsers.ts header, live check 2026-06-11).
 *        Recorded 7D capture (fixtures profit-7 / gain-7): 7 days, last
 *        dayTotalProfitRate 235.01, last dayTotalProfit 27321.05.
 *   pnl  gain.data.totalNetProfit  USDT, the window's net profit. In the 7D
 *        capture it is 27321.05: the 7D series' last dayTotalProfit, and not
 *        the all-time profitInfo.totalNetProfit (35392.5).
 *
 * Not attested, on purpose:
 * - win_rate: the parser stores profitInfo.winRate, the exchange's one
 *   lifetime figure, in every window (BTCC has no per-window win rate). It is
 *   not a value of the window, so it is not attested as one. The per-window
 *   trade ratio is Arena-derived and stays in extras.
 * - mdd (gain.maxBackRate) and total_positions (gain.totalTradeNum): no
 *   recorded capture shows them changing with the window (the only recorded
 *   profile is 7D); left out until a reviewed probe of 7/30/90 shows they do.
 * - copier_count, aum: not window values.
 *
 * Window binding: no BTCC response echoes reportType, so a response for
 * another window cannot be detected in the payload; the binding is the
 * request projection (reportType in the page url).
 *
 * Imports types only, so the contract registry can load it without the
 * worker-only adapter (and without an import cycle).
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.btcc.com'
const GAIN_PATH = '/documentary/traderHomePage/gain'

/** The gain request getProfile records as the page url (body identity as query). */
export const BTCC_PROFILE_GAIN_URL = `${ORIGIN}${GAIN_PATH}`

export const BTCC_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  document: 'arena.profile-capture-contract@1',
  captureContract: 'btcc_futures-profile-capture@1',
  sourceSlug: 'btcc_futures',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'profile_bundle',
      origin: ORIGIN,
      pathname: GAIN_PATH,
      queryAllowlist: ['reportType', 'traderId'],
      required: true,
    },
  ],
  metrics: {
    roi: {
      endpoint: 'profile_bundle',
      path: ['profit', 'data', { last: true }, 'dayTotalProfitRate'],
      transform: 'identity',
    },
    pnl: {
      endpoint: 'profile_bundle',
      path: ['gain', 'data', 'totalNetProfit'],
      transform: 'identity',
    },
  },
}
