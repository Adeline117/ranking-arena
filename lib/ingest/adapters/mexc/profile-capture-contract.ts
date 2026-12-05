/**
 * mexc_futures Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why: the MEXC board (traders/v2) is 7D only; the 30D and 90D boards are
 * derived from profile stats (derive-boards, spec §0 / §1.1-C). Owner
 * decision (#616): a derived board is served only with an evidence chain, so
 * the ROI and PnL it ranks on must be attested by the profile capture that
 * produced them. Without this contract derive-boards keeps mexc_futures 30D /
 * 90D on the unproven legacy board, which publication grades untrusted
 * (#809, #924).
 *
 * Window scope: 30D and 90D (since @2, #924). 7D is the native board and
 * needs no profile evidence.
 * - 30D: in a THIRTY_DAYS response pnl equals the response's own
 *   thirtyDaysPnl while roi differs from sevenDaysRoi, so the response
 *   carries the 30D figures.
 * - 90D: the endpoint honours intervalType. Two production captures of one
 *   trader (uid 98113466), 21 seconds apart, are recorded verbatim from
 *   arena.raw_objects: fixtures/recorded-98113466-30d.json (raw object
 *   6964716, THIRTY_DAYS, 2026-12-04T21:54:08.776Z) and
 *   fixtures/recorded-98113466-90d.json (raw object 6964725, NINETY_DAYS,
 *   2026-12-04T21:54:30.059Z). The fields that do not belong to the
 *   requested window (sevenDaysRoi, sevenDaysPnl, thirtyDaysPnl, totalRoi,
 *   totalPnl, totalWinRate) are identical in both; roi (0.1503 / 0.1346) and
 *   pnl (1144.147... / 2486.630...) differ, and the 30D pnl equals
 *   thirtyDaysPnl while the 90D pnl does not. Cohort evidence (production
 *   read-only, native 7D top 300 of 2026-12-04 16:00Z): 197 of 300 traders
 *   have a 90D roi / pnl that differs from 30D.
 *   @1 covered 30D only because a single trader observed on 2026-12-01
 *   returned the same roi / pnl for all three windows; 18 of the 300 traders
 *   above do so (short history), which is why one such sample proved nothing
 *   either way.
 *
 * Metric scope: @1 and @2 attested roi and pnl only, because one recorded
 * window could not show that the other figures of the stats block move with
 * the window. @3 (#953) adds the four that the two recorded captures above
 * show to be the requested window's figures (30D / 90D of the same trader,
 * 21 seconds apart):
 *   sharpRatio   3.6403 / 4.0587
 *   maxDrawdown  0.0867 / 0.2413
 *   openTimes    879    / 2350
 *   winRate      0.678  / 0.674, and in each window winRate equals
 *                winTimes / openTimes of that window (596 / 879, 1584 / 2350)
 *                while the lifetime totalWinRate is 0.6765 in both.
 * Without them publication has no evidence for the profile's Sharpe ratio,
 * drawdown, trade count and win rate on the derived mexc_futures boards and
 * leaves those columns empty although the values are stored.
 *
 * Surface: getProfile returns ONE bundle page per timeframe
 *   { trader, accumulate, dayPnl, ability, hold, holdByPosition,
 *     contractStat, timeframe }
 * (all public copyFutures/api/v1 GET responses, verbatim envelopes). Every
 * request of a bundle carries the same intervalType (THIRTY_DAYS or
 * NINETY_DAYS, the contracted windows) and uid. The page url is the trader (stats block) request
 * with exactly that query, so the request projection binds the trader and
 * the window. The response hash covers the whole bundle.
 *
 * Attested metrics. Provenance of all six: native — the exchange's own value
 * for the requested window (intervalType=THIRTY_DAYS / NINETY_DAYS). Nothing
 * Arena computes is attested.
 *   roi              trader.data.roi          decimal fraction (x100 = percent)
 *   pnl              trader.data.pnl          USDT
 *   sharpe           trader.data.sharpRatio   plain number
 *   mdd              trader.data.maxDrawdown  decimal fraction (x100 = percent)
 *   win_rate         trader.data.winRate      decimal fraction (x100 = percent)
 *   total_positions  trader.data.openTimes    integer count
 * Recorded 30D capture (fixtures/trader-30.json, intervalType=THIRTY_DAYS,
 * 2026-06-11): roi 0.5684, pnl 2431.95904. The same response also carries the
 * window-named fields thirtyDaysPnl 2431.95904 (equal to pnl),
 * sevenDaysRoi 4.313 / sevenDaysPnl 2586.8283 and the lifetime totalRoi
 * 0.2732 / totalPnl 3077.58: roi / pnl are the requested window's figures,
 * not the 7D or lifetime ones. That older response has no sharpRatio key; the
 * parser stores NULL for it and the capture attests the other five (an
 * absent value is an honest absence, never a mismatch).
 *
 * Precision: the parser stores roi, mdd and win_rate as
 * round(raw x 10^6) / 10^4 (percent with four decimals, float-dust removal).
 * Every recorded MEXC fraction has at most four fraction digits, where that
 * equals raw x 100. A raw value with more than six fraction digits would
 * differ after rounding, so the capture fails as projection_mismatch and
 * attests nothing (fail closed, never a rounded value presented as the
 * exchange's). sharpe is stored as received. total_positions is stored as
 * the integer the exchange sends; a non-integer openTimes would likewise be a
 * projection_mismatch.
 *
 * Not attested, on purpose:
 * - copier_count (followers): not a value of the window.
 *
 * Window binding: the trader response does not echo intervalType, so a
 * response for another window cannot be detected in the payload; the binding
 * is the request projection (intervalType in the page url).
 *
 * Imports types only, so the contract registry can load it without the
 * worker-only adapter (and without an import cycle).
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.mexc.com'
const TRADER_PATH = '/api/platform/futures/copyFutures/api/v1/trader'

/** The trader (stats block) request getProfile records as the page url. */
export const MEXC_PROFILE_TRADER_URL = `${ORIGIN}${TRADER_PATH}`

export const MEXC_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  document: 'arena.profile-capture-contract@1',
  captureContract: 'mexc_futures-profile-capture@3',
  sourceSlug: 'mexc_futures',
  timeframes: [30, 90],
  endpoints: [
    {
      id: 'profile_bundle',
      origin: ORIGIN,
      pathname: TRADER_PATH,
      queryAllowlist: ['intervalType', 'uid'],
      required: true,
    },
  ],
  metrics: {
    roi: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'roi'],
      transform: 'fraction_to_percent',
    },
    pnl: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'pnl'],
      transform: 'identity',
    },
    sharpe: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'sharpRatio'],
      transform: 'identity',
    },
    mdd: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'maxDrawdown'],
      transform: 'fraction_to_percent',
    },
    win_rate: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'winRate'],
      transform: 'fraction_to_percent',
    },
    total_positions: {
      endpoint: 'profile_bundle',
      path: ['trader', 'data', 'openTimes'],
      transform: 'identity',
    },
  },
}
