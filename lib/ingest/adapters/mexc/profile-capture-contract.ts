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
 * Window scope: 30D and 90D (@2, #924). 7D is the native board and needs no
 * profile evidence.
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
 *   totalPnl) are identical in both; roi (0.1503 / 0.1346) and pnl
 *   (1144.147... / 2486.630...) differ, and the 30D pnl equals
 *   thirtyDaysPnl while the 90D pnl does not. Cohort evidence (production
 *   read-only, native 7D top 300 of 2026-12-04 16:00Z): 197 of 300 traders
 *   have a 90D roi / pnl that differs from 30D.
 *   @1 covered 30D only because a single trader observed on 2026-12-01
 *   returned the same roi / pnl for all three windows; 18 of the 300 traders
 *   above do so (short history), which is why one such sample proved nothing
 *   either way.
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
 * Attested metrics. Provenance of both: native — the exchange's own value for
 * the requested window (intervalType=THIRTY_DAYS / NINETY_DAYS). Nothing
 * Arena computes is attested.
 *   roi  trader.data.roi  decimal fraction (x100 = percent)
 *   pnl  trader.data.pnl  USDT
 * Recorded 30D capture (fixtures/trader-30.json, intervalType=THIRTY_DAYS):
 * roi 0.5684, pnl 2431.95904. The same response also carries the
 * window-named fields thirtyDaysPnl 2431.95904 (equal to pnl),
 * sevenDaysRoi 4.313 / sevenDaysPnl 2586.8283 and the lifetime totalRoi
 * 0.2732 / totalPnl 3077.58: roi / pnl are the requested window's figures,
 * not the 7D or lifetime ones.
 *
 * Precision: the parser stores roi as round(raw x 10^6) / 10^4 (percent with
 * four decimals, float-dust removal). Every recorded MEXC roi has at most
 * four fraction digits, where that equals raw x 100. A raw value with more
 * than six fraction digits would differ after rounding, so the capture fails
 * as projection_mismatch and attests nothing (fail closed, never a rounded
 * value presented as the exchange's).
 *
 * Not attested, on purpose:
 * - win_rate (trader.data.winRate): in the recorded 30D capture it equals
 *   winTimes / openTimes (55 / 62) and differs from totalWinRate, but only
 *   one window is recorded; left out until a reviewed 7/30/90 probe shows
 *   it moves with the window.
 * - mdd (maxDrawdown), total_positions (openTimes): same reason.
 * - copier_count (followers): not a value of the window.
 * - sharpe: MEXC exposes none (the parser stores NULL).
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
  captureContract: 'mexc_futures-profile-capture@2',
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
  },
}
