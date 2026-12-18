/**
 * bitget_futures Tier-B profile capture contract for type 2 accounts (UTA
 * portfolios), #1584 (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * A bitget_futures board row is one of two account kinds, each read through
 * its own profile endpoints (index.ts getProfile, routed by the window's board
 * row, futuresProfilePortfolioId). A contract names one set of required
 * endpoints, so each kind has its own contract and the adapter picks one per
 * trader (bitgetAdapter.profileCaptureContractFor):
 *   - type 1, keyed by traderUid: bitget_futures-profile-capture@1
 *     (./futures-profile-capture-contract.ts, trace cycleData);
 *   - type 2, keyed by portfolioId: this contract,
 *     POST /v1/trigger/public/uta/performance {portfolioId, cycleTime}.
 * Type 2 is most of the board: 441 of the 90D top 500 on 2026-12-17.
 *
 * Evidence: in-page requests of 2026-12-17 (the endpoint answers an
 * out-of-page request with an empty shell, so the worker reads it through the
 * page like the board), the first 12 type 2 rows of the 30D traderView board,
 * uta/details once and uta/performance for 7 / 30 / 90 each:
 *   - __tests__/fixtures/uta-performance-windows-20261217.json: the window
 *     values of all 12 (portfolio ids replaced by sample numbers);
 *   - __tests__/fixtures/uta-profile-capture-{7,30,90}.json: details +
 *     performance of one of them (sample 5, 40 trading days; identity fields
 *     replaced, metric values untouched).
 *   - data.totalTrades is the window's own trade count. It never decreases
 *     from 7 to 30 to 90 days (sample 5: 9 / 56 / 67; sample 2: 0 / 2 / 30;
 *     sample 7: 6 / 61 / 98), equals the same block's profitTrades +
 *     lossTrades in all 36 responses, and 30D equals 90D exactly for the
 *     portfolios at most 30 days old (samples 4, 6, 8-12), where every
 *     window longer than the portfolio is its lifetime.
 *   - The response does not echo the window; its 30D roi equals the 30D
 *     board row's profit_rate in 12 of 12, which ties the response to the
 *     requested cycleTime. An integer, stored as is (identity).
 * The response does not echo the portfolio either, so the page url is the
 * performance request with the POST body's identity (portfolioId, cycleTime)
 * as its query and the request projection binds both; getProfile refuses a
 * uta/details response whose traderAccountId is not the attempt's trader
 * (equal to the board row's traderUid in 12 of 12), as the bitget_cfd path
 * does.
 *
 * Only total_positions is attested, the same scope as @1 for type 1:
 *   - roi, pnl, win rate, drawdown: the board row already supplies them with
 *     board evidence; listing them adds nothing public and would let a
 *     rounding difference in any of them void the whole capture;
 *   - copier count: uta/details curFollowCount is the current count, not a
 *     window value.
 *
 * The endpoint URL lives here (not in index.ts) so the contract and the
 * request builder cannot drift apart; this module imports types only, so the
 * contract registry can load it without the worker-only adapter.
 *
 * Any change to this object requires bumping @n and registering the new hash.
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.bitget.com'
const UTA_PERFORMANCE_PATH = '/v1/trigger/public/uta/performance'

/** The type 2 window request getProfile sends (POST, JSON body). */
export const BITGET_FUTURES_UTA_PERFORMANCE_URL = `${ORIGIN}${UTA_PERFORMANCE_PATH}`

export const BITGET_FUTURES_UTA_PROFILE_CAPTURE: ProfileCaptureContract = {
  // Literal (not the imported constant): contract.ts imports this module for
  // its registry, so a value import back would read it before initialisation.
  document: 'arena.profile-capture-contract@1',
  captureContract: 'bitget_futures_uta-profile-capture@1',
  sourceSlug: 'bitget_futures',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'uta_performance',
      origin: ORIGIN,
      pathname: UTA_PERFORMANCE_PATH,
      queryAllowlist: ['cycleTime', 'portfolioId'],
      required: true,
    },
  ],
  metrics: {
    total_positions: {
      endpoint: 'uta_performance',
      path: ['utaPerformance', 'data', 'totalTrades'],
      transform: 'identity',
    },
  },
}
