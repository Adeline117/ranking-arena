/**
 * bitget_bots_futures / bitget_bots_spot Tier-B profile capture contracts
 * (docs/PROFILE_CAPTURE_EVIDENCE.md, #1001; owner decision 2026-12-05, #719:
 * bots are ranked on 7D and 30D only, with the exchange's own window values).
 *
 * The bot page (/copy-trading/bot/...) reads
 * POST /v1/strategyPlatform/public/tradeStrategyInfo {strategyId}: one request
 * returns every window, as data.performances[] elements tagged with a numeric
 * performanceType. Production evidence of 2026-12-05 (read-only):
 *   - shape: of the last 200 detail RAW objects of the two sources, 190 carry
 *     performanceType [7, 30, 90] and 10 an empty array; no other form.
 *     profitRate (already percent: "13.56"), profitAmount (USDT) and
 *     investmentAmount are two-decimal text.
 *   - 7 and 30 are real windows: across 354 bots the 30-day profitAmount is
 *     within 1% of the top-level cumulative profitAmount for 1 of 179 bots
 *     older than 40 days, the 7-day value for 5 of 231 older than 10 days.
 *   - 90 is NOT a 90-day window. For bots older than 100 days the entry
 *     tagged 90 is within 1% of the cumulative value in 115 of 153, no less
 *     often than for bots younger than 85 days, where the two must be equal
 *     (106 of 170: the two figures are computed at different moments). It is
 *     the cumulative value since creation, so it is not a contracted window:
 *     nothing is registered or derived for 90D (#972 stopped storing it).
 *   Four captures of that day, one per strategy board, are stored verbatim as
 *   __tests__/fixtures/bots-detail-*.json.
 *
 * The values are the element whose performanceType is the requested window
 * (`matchTimeframe`, #956), not a fixed position: a reordered array still
 * resolves, and an array without that window (the empty arrays above) is an
 * honest absence. The response does not echo a window parameter because the
 * request has none.
 *
 * getProfile stores the response as ONE page whose url is the request with
 * the POST body's identity (strategyId) as the query, so the request
 * projection binds the bot; it refuses a response whose data.strategyId is
 * another bot.
 *
 * Attested: roi (profitRate) and pnl (profitAmount) of the window. Not
 * attested: investmentAmount (the same figure in every window, stored in
 * extras), the cumulative top-level block (timeframe 0, profile display
 * only), copier figures (not per window) and drawdown, win rate and trade
 * count (tradeStrategyInfo has none per window).
 *
 * The two sources share the endpoint and the field paths; each source has its
 * own contract because the registry is keyed by source.
 *
 * The endpoint URL lives here (not in bots.ts) so the contract and the request
 * builder cannot drift apart; this module imports types only, so the contract
 * registry can load it without the worker-only adapter.
 *
 * Any change to these objects requires bumping @n and registering the new hash.
 */

import type { ProfileCaptureContract } from '../../profile-capture/contract'

const ORIGIN = 'https://www.bitget.com'
const STRATEGY_INFO_PATH = '/v1/strategyPlatform/public/tradeStrategyInfo'

/** The detail endpoint getProfile requests (POST, JSON body {strategyId}). */
export const BITGET_BOTS_STRATEGY_INFO_URL = `${ORIGIN}${STRATEGY_INFO_PATH}`

function botsProfileCapture(
  sourceSlug: 'bitget_bots_futures' | 'bitget_bots_spot'
): ProfileCaptureContract {
  const window = ['strategyInfo', 'data', 'performances', { matchTimeframe: 'performanceType' }]
  return {
    // Literal (not the imported constant): contract.ts imports this module for
    // its registry, so a value import back would read it before initialisation.
    document: 'arena.profile-capture-contract@1',
    captureContract: `${sourceSlug}-profile-capture@1`,
    sourceSlug,
    timeframes: [7, 30],
    endpoints: [
      {
        id: 'strategy_info',
        origin: ORIGIN,
        pathname: STRATEGY_INFO_PATH,
        queryAllowlist: ['strategyId'],
        required: true,
      },
    ],
    metrics: {
      pnl: { endpoint: 'strategy_info', path: [...window, 'profitAmount'], transform: 'identity' },
      roi: { endpoint: 'strategy_info', path: [...window, 'profitRate'], transform: 'identity' },
    },
  }
}

export const BITGET_BOTS_FUTURES_PROFILE_CAPTURE = botsProfileCapture('bitget_bots_futures')
export const BITGET_BOTS_SPOT_PROFILE_CAPTURE = botsProfileCapture('bitget_bots_spot')
