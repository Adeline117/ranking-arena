/**
 * okx_futures / okx_spot Tier-B profile capture contracts
 * (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why: the OKX board (public-lead-traders) ranks on last-90-day figures
 * only; the 7D and 30D boards are derived from profile stats (spec §0 /
 * §1.1-C). Owner decision (#616): a derived board is served only with an
 * evidence chain, so the ROI and PnL it ranks on must be attested by the
 * profile capture that produced them.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { timeframe, stats: { data }, pnl: { data }, preference: { data } }
 * where each `data` is the documented public API's `data` array verbatim:
 *   public-stats?instType&uniqueCode&lastDays
 *   public-pnl?instType&uniqueCode&lastDays          (same three parameters)
 *   public-preference-currency?instType&uniqueCode   (window-independent)
 * lastDays 1 / 2 / 3 = last 7 / 30 / 90 days. The page url is the
 * public-stats request; its instType, uniqueCode and lastDays are the request
 * projection, so the manifest binds the board (SPOT and SWAP share
 * uniqueCodes), the trader and the window. The response hash covers the
 * whole bundle, pnl included (fetched in the same call with the same three
 * parameters).
 *
 * Attested metrics. Provenance of both: native — the exchange's own value for
 * the requested window (lastDays). Nothing Arena computes is attested.
 *   roi  pnl.data[0].pnlRatio  decimal fraction (x100 = percent)
 *   pnl  pnl.data[0].pnl       USDT
 * public-pnl is the window's daily CUMULATIVE series, newest first, starting
 * at 0 on the window's first day, so the newest point is the window total
 * (parsers.ts header, live check 2026-06-12). Recorded 30D bundle
 * (fixtures/profile-bundle.json): data[0] is the newest beginTs
 * (1781193600000), pnlRatio "4.6204", pnl "94276.30..."; the oldest point
 * is "0". The parser sorts by beginTs and takes the newest point; the
 * declared path reads index 0, so a response that is not newest-first makes
 * the two differ and the capture fails as projection_mismatch (fail closed),
 * never attesting another day's value.
 *
 * Not attested, on purpose:
 * - win_rate: public-stats winRatio reads as a win-DAY ratio: in the
 *   recorded 30D bundle it equals profitDays / (profitDays + lossDays)
 *   (17 / 30 = 0.5667). Until a reviewed probe shows it is a trade win rate
 *   of the window, attesting it as one could mislabel it.
 * - copier_pnl (curCopyTraderPnl) is not an attestable metric; mdd, sharpe,
 *   trade counts are not exposed by the public profile API.
 *
 * Window binding: neither public-stats nor public-pnl echoes lastDays, so a
 * response for another window cannot be detected in the payload; the binding
 * is the request projection (lastDays in the page url).
 *
 * Imports types only, so the contract registry can load it without the
 * worker-only adapter (and without an import cycle).
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.okx.com'
const STATS_PATH = '/api/v5/copytrading/public-stats'

function okxProfileCapture(sourceSlug: 'okx_futures' | 'okx_spot'): ProfileCaptureContract {
  return {
    document: 'arena.profile-capture-contract@1',
    captureContract: `${sourceSlug}-profile-capture@1`,
    sourceSlug,
    timeframes: [7, 30, 90],
    endpoints: [
      {
        id: 'profile_bundle',
        origin: ORIGIN,
        pathname: STATS_PATH,
        queryAllowlist: ['instType', 'lastDays', 'uniqueCode'],
        required: true,
      },
    ],
    metrics: {
      roi: {
        endpoint: 'profile_bundle',
        path: ['pnl', 'data', 0, 'pnlRatio'],
        transform: 'fraction_to_percent',
      },
      pnl: {
        endpoint: 'profile_bundle',
        path: ['pnl', 'data', 0, 'pnl'],
        transform: 'identity',
      },
    },
  }
}

export const OKX_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = okxProfileCapture('okx_futures')
export const OKX_SPOT_PROFILE_CAPTURE: ProfileCaptureContract = okxProfileCapture('okx_spot')
