/**
 * Headline figures of the latest accuracy spot check, for the methodology
 * page (#954). Source of truth: docs/ACCURACY_SPOT_CHECK.md (#952) — copy the
 * numbers from its "结论" and "逐来源结果" sections when a new run lands, and
 * never round a rate up or merge the source lists into one total.
 *
 * Keys are public platform names, as in /api/rankings.
 */
export const ACCURACY_SPOT_CHECK = Object.freeze({
  /** UTC date of the run. */
  date: '2026-12-18',
  /** trader × window pairs drawn / actually compared against the exchange. */
  sampled: 160,
  compared: 151,
  /** Strict agreement (within 2%), of `compared`. */
  roiMatched: 126,
  pnlMatched: 119,
  /** Not judged a mismatch (match + drift), of `compared`. */
  roiNotMismatched: 150,
  pnlNotMismatched: 150,
  /** Judged a mismatch, of `compared`. */
  roiMismatched: 1,
  pnlMismatched: 1,
  /** The gate (#987): at most this share of mismatches, and no unit or sign
   *  mismatch. Strict agreement is published without a threshold. */
  maxMismatchPercent: 2,
  /** Age of the sampled public rows versus the exchange reading, in hours. */
  ageHours: { min: 1.9, max: 26.7, median: 2.7 },
  /** Traders judged a sign mismatch: opposite sign that the exchange's own
   *  recent series does not explain. */
  oppositeSignTraders: 0 as number,
  /** A value 100x off on either side. */
  unitErrors: 0 as number,
  verified: [
    'binance_futures',
    'binance_spot',
    'bitunix',
    'blofin',
    'blofin_spot',
    'gateio',
    'gmx',
    'kucoin',
    'mexc',
    'okx_futures',
    'okx_spot',
    'toobit_futures',
    'xt',
  ],
  /** Compared for only part of the sample; its rate is not the source's rate. */
  partial: ['bitget_futures'],
  /** Checked by whole-board comparison instead of the per-trader sample
   *  (#989): every trader on the exchange's public board lined up against
   *  ours. Kept apart from `verified` because the test is different; the
   *  per-trader figures above stay from `date`. htx, binance_web3 and
   *  bitget spot/CFD on 2026-12-16; phemex 2026-12-17; lbank and bybit
   *  2026-12-18 (bybit against the exchange's raw data we stored). */
  boardVerified: [
    'htx_futures',
    'htx_spot',
    'binance_web3',
    'bitget_spot',
    'bitget_cfd',
    'phemex',
    'lbank',
    'bybit',
  ],
  /** On the board but not one row could be compared. Not a pass. */
  unverified: [] as readonly string[],
} as const)

/** Whole-percent share, rounded to nearest (126 / 151 → 83). */
export function spotCheckPercent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

/** Dictionary key of the unit-error line: "none found" only when the count is zero. */
export function spotCheckUnitErrorKey(
  unitErrors: number
): 'methodologyAccuracyUnitNone' | 'methodologyAccuracyUnitSome' {
  return unitErrors === 0 ? 'methodologyAccuracyUnitNone' : 'methodologyAccuracyUnitSome'
}

/** Share in percent with one decimal (1 / 151 → 0.7). */
export function spotCheckPercentOneDecimal(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0
}

/** Whether the run meets the gate: mismatch share within the limit for ROI
 *  and PnL, and no unit or sign mismatch. */
export function spotCheckMeetsGate(check: {
  compared: number
  roiMismatched: number
  pnlMismatched: number
  maxMismatchPercent: number
  unitErrors: number
  oppositeSignTraders: number
}): boolean {
  return (
    check.compared > 0 &&
    check.unitErrors === 0 &&
    check.oppositeSignTraders === 0 &&
    // Unrounded: 4 of 199 is 2.01%, over a 2% limit, though it displays as 2.0.
    check.roiMismatched * 100 <= check.maxMismatchPercent * check.compared &&
    check.pnlMismatched * 100 <= check.maxMismatchPercent * check.compared
  )
}
