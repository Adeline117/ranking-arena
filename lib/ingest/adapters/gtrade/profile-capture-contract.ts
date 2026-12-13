/**
 * gtrade Tier-B profile capture contract (docs/PROFILE_CAPTURE_EVIDENCE.md).
 *
 * Why: the gains.trade boards publish USD PnL only. Owner decision
 * 2026-12-05 (#708, design #958 / #1000): gTrade is a pure DEX, so Arena may
 * compute the capital basis itself and rank on the resulting ROI. The ranking
 * read side already takes a profile-attested trader_stats.roi when the board
 * entry has no headline ROI (20261130113729); this contract is what makes the
 * value attestable.
 *
 * Surface: getProfile returns ONE bundle page per timeframe,
 *   { stats, tradesSnapshot, timeframe, ... }
 * whose url is the lifetime stats request
 *   GET /api/personal-trading-history/{address}/stats?chainId
 * The address is in the path ({trader}), so the request projection binds the
 * trader and the chain. The response hash covers the whole bundle, including
 * every verbatim trades page of tradesSnapshot.rawPages the ROI is computed
 * from.
 *
 * Attested metric.
 *   roi  DERIVED BY ARENA, never an exchange value:
 *        `gtrade-peak-open-collateral-roi@1` = window realized net PnL (USD)
 *        ÷ peak open collateral (USD) in the window × 100, clamped to
 *        ±10,000 %. Both terms come from the trades pages in the bundle
 *        (size × collateralPriceUsd per position; Σ pnl_net ×
 *        collateralPriceUsd). The capture re-runs the registered function
 *        over the hashed bundle and attests only an equal value.
 *
 * Not attested, on purpose:
 * - pnl: the ranking uses the board's own total_pnl_usd (board-attested);
 *   the profile sum is the same aggregate at a later instant.
 * - win_rate / total_positions: Arena aggregates too, but nothing ranks on
 *   them here; they can be added as their own derivations when needed.
 * - mdd / sharpe: no equity curve upstream (see parsers.ts).
 *
 * Window binding: the bundle is one 180-day trades crawl; the window is not
 * a request parameter. The derivation takes the attempt's timeframe and
 * aggregates that window from the crawl's own as-of instant, so a bundle
 * cannot be attested for a window it does not cover (ROI is NULL then).
 *
 * Imports types only, so the contract registry can load it without the
 * worker-only adapter (and without an import cycle).
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://backend-global.gains.trade'

/** Registered name of the ROI derivation (see profile-capture/contract.ts). */
export const GTRADE_ROI_DERIVATION = 'gtrade-peak-open-collateral-roi@1'

export const GTRADE_PROFILE_CAPTURE: ProfileCaptureContract = {
  document: 'arena.profile-capture-contract@1',
  captureContract: 'gtrade-profile-capture@1',
  sourceSlug: 'gtrade',
  timeframes: [7, 30, 90],
  endpoints: [
    {
      id: 'profile_bundle',
      origin: ORIGIN,
      pathname: '/api/personal-trading-history/{trader}/stats',
      queryAllowlist: ['chainId'],
      required: true,
    },
  ],
  metrics: {
    roi: { endpoint: 'profile_bundle', derivation: GTRADE_ROI_DERIVATION },
  },
}
