/**
 * phemex_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why (#1448): the recommend board (v3/user/recommend) has no trade-count
 * column, so the trade count of a Phemex trader comes only from the profile
 * (v3/user data.tradeData.tradeCount{30|90}d, stored as total_positions).
 * Publication outputs a profile value only when a registered profile capture
 * contract attests it; without this contract the value is stored for every
 * profiled trader and never published (the public 90D trade count of
 * phemex_futures was empty for every row of the top 500).
 *
 * Window scope: 30D and 90D, the source's native windows (no 7D board). One
 *   GET /phemex-lb/public/data/v3/user?lang=en&userId={id}
 * response carries every window under window-suffixed keys. Evidence: the
 * recorded live response of one trader (__tests__/fixtures/user-detail.json,
 * trader 2874961, live capture 2026-06-11):
 *   tradeData.tradeCount30d 31, tradeCount90d 119, tradeCount180d 419,
 *   lifetime totalTradeCount 1071: the key names the window and the count
 *   grows with it. tradeWinCount90d / tradeCount90d = 77 / 119 = 0.64705882,
 *   exactly tradeWinRate90d; 180D 239 / 419 = 0.5704057279236276, exactly
 *   tradeWinRate180d. accountData.tradeCount30d repeats 31. The 30D win rate
 *   0.7813 is 25 / 32 (rounded), one trade more than tradeCount30d 31 with
 *   tradeWinCount30d 25; the win rate is not attested, so this does not
 *   affect the contract, but it is the one block whose count and rate do not
 *   agree exactly.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { user, pnlRateChart, pnlChart, symbolMetric, timeframe }
 * whose url is the exact per-TF pnl-rate-chart request
 *   GET /phemex-lb/public/data/user/pnl-rate-chart?period={30|90}&userId={id}
 * Its query (period, userId) is the request projection, so the manifest binds
 * the page to the trader and the window; the response hash covers the whole
 * bundle, the v3/user response included (fetched in the same call with the
 * same userId, never from a cross-attempt cache). v3/user itself is not
 * window-scoped (no period parameter): the window of the attested value is
 * the byTimeframe key of the path (tradeCount30d / tradeCount90d), resolved
 * from the attempt's timeframe, and the parser reads the same key from the
 * bundle's timeframe, so a 30D attempt can never read the 90D key and a page
 * of another window yields no block for this one.
 *
 * Attested metric. Provenance: native, the exchange's own count for the
 * window. Nothing Arena computes is attested.
 *   total_positions  user.data.tradeData.tradeCount{30|90}d
 *
 * Not attested, on purpose:
 * - roi, pnl, mdd, win rate (pnlRate{tf}d, pnl{tf}d, mdd{tf}d,
 *   tradeWinRate{tf}d): the board already supplies them with board evidence
 *   for every ranked trader; listing them adds nothing public and would let a
 *   rounding difference in any of them void the whole capture, trade count
 *   included.
 * - copier count (copyTradeData.copierCount): not per window.
 * - Sharpe: Phemex sends none.
 *
 * The endpoint URL lives here (not in index.ts) so the contract and the
 * request builder cannot drift apart; this module imports types only, so the
 * contract registry can load it without the worker-only adapter.
 *
 * Any change to this object requires bumping @n and registering the new hash.
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://api10.phemex.com'
const PUBLIC_DATA_PATH = '/phemex-lb/public/data'
const PNL_RATE_CHART_PATH = `${PUBLIC_DATA_PATH}/user/pnl-rate-chart`

/** Base of the public data endpoints the adapter requests. */
export const PHEMEX_PUBLIC_DATA_BASE = `${ORIGIN}${PUBLIC_DATA_PATH}`

/** The per-TF pnl-rate-chart request getProfile records as the page url. */
export const PHEMEX_PNL_RATE_CHART_URL = `${ORIGIN}${PNL_RATE_CHART_PATH}`

export const PHEMEX_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  // Literal (not the imported constant): contract.ts imports this module for
  // its registry, so a value import back would read it before initialisation.
  document: 'arena.profile-capture-contract@1',
  captureContract: 'phemex_futures-profile-capture@1',
  sourceSlug: 'phemex_futures',
  timeframes: [30, 90],
  endpoints: [
    {
      id: 'profile_bundle',
      origin: ORIGIN,
      pathname: PNL_RATE_CHART_PATH,
      queryAllowlist: ['period', 'userId'],
      required: true,
    },
  ],
  metrics: {
    total_positions: {
      endpoint: 'profile_bundle',
      path: [
        'user',
        'data',
        'tradeData',
        { byTimeframe: { '30': 'tradeCount30d', '90': 'tradeCount90d' } },
      ],
      transform: 'identity',
    },
  },
}
