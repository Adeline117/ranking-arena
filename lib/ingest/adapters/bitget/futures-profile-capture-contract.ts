/**
 * bitget_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * The futures board (/v1/trigger/public/uta/traderView) has no trade-count
 * column, so publication can show a bitget_futures trade count only with
 * profile evidence. A board row is one of two account kinds, and each has its
 * own profile endpoints (index.ts getProfile, routed by the window's board
 * row, futuresProfilePortfolioId):
 *   - type 1, the classic copy-trading account, keyed by traderUid:
 *     POST /v1/trigger/trace/public/traderDetailPageV2 {traderUid} and
 *     POST /v1/trigger/trace/public/cycleData {triggerUserId, cycleTime};
 *   - type 2, a UTA portfolio, keyed by portfolioId:
 *     POST /v1/trigger/public/uta/{details,performance,cycleChartData}.
 * A contract names one set of required endpoints, so it covers one family.
 * This one covers type 1, the family with per-window evidence (the
 * 2026-07-16 field coverage ledger: of the profiled 90D rows about three in
 * four carry the type 1 fields and one in four the type 2 marker).
 *
 * Evidence: the recorded live responses of one type 1 trader
 * (__tests__/fixtures/profile-cycle-{7,30,90}.json and profile-detail-v2.json,
 * live capture 2026-06-11 from the futures-trader-v1 page, the three windows
 * requested within 8 seconds; aum 75085.31 and distributeRatio 10 identical
 * in all three, settledInDays 891):
 *   - cycleData.data.statisticsDTO.totalTrades is the window's own trade count:
 *     219 / 447 / 1073 for 7 / 30 / 90 days. Each equals the same block's
 *     profitTrades + lossTrades (104 + 115, 267 + 180, 853 + 220) and its
 *     longOrder + shortOrder (76 + 143, 181 + 266, 647 + 426); the block's
 *     winningRate is profitTrades / totalTrades (47.49, 59.73, 79.50 %) and its
 *     tradeFrequency the count per day rounded up (32, 15, 12). An integer,
 *     stored as is (identity).
 * The response does not echo the trader or the window, so the page url is the
 * cycleData request with the POST body's identity (triggerUserId, cycleTime)
 * as its query, and the request projection binds both.
 *
 * Only total_positions is attested. Not attested:
 *   - roi, pnl, win rate, drawdown: the board row already supplies them with
 *     board evidence; listing them adds nothing public and would let a rounding
 *     difference in any of them void the whole capture, trade count included;
 *   - copier count (totalFollowers changes with the window: 2 / 4 / 18, it is
 *     not the current count the page shows) and Sharpe (not in the response);
 *   - the type 2 family: one recorded response (uta-performance-30.json, a
 *     portfolio 7 days old, so its 30-day block is its lifetime) cannot show
 *     that its totalTrades follows cycleTime. A type 2 capture under this
 *     contract ends processing_failed / undeclared_endpoint and its profile is
 *     published unattested, as before.
 *
 * The endpoint URL lives here (not in index.ts) so the contract and the
 * request builder cannot drift apart; this module imports types only, so the
 * contract registry can load it without the worker-only adapter.
 *
 * Any change to this object requires bumping @n and registering the new hash.
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.bitget.com'
const CYCLE_DATA_PATH = '/v1/trigger/trace/public/cycleData'

/** The type 1 window request getProfile sends (POST, JSON body). */
export const BITGET_FUTURES_CYCLE_DATA_URL = `${ORIGIN}${CYCLE_DATA_PATH}`

export const BITGET_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  // Literal (not the imported constant): contract.ts imports this module for
  // its registry, so a value import back would read it before initialisation.
  document: 'arena.profile-capture-contract@1',
  captureContract: 'bitget_futures-profile-capture@1',
  sourceSlug: 'bitget_futures',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'cycle_data',
      origin: ORIGIN,
      pathname: CYCLE_DATA_PATH,
      queryAllowlist: ['cycleTime', 'triggerUserId'],
      required: true,
    },
  ],
  metrics: {
    total_positions: {
      endpoint: 'cycle_data',
      path: ['cycleData', 'data', 'statisticsDTO', 'totalTrades'],
      transform: 'identity',
    },
  },
}
