/**
 * Headline figures of the latest accuracy spot check, for the methodology
 * page (#954). Source of truth: docs/ACCURACY_SPOT_CHECK.md (#952) — copy the
 * numbers from its "结论" and "逐来源结果" sections when a new run lands, and
 * never round a rate up or merge the three source lists into one total.
 *
 * Keys are public platform names, as in /api/rankings.
 */
export const ACCURACY_SPOT_CHECK = Object.freeze({
  /** UTC date of the run. */
  date: '2026-12-15',
  /** trader × window pairs drawn / actually compared against the exchange. */
  sampled: 160,
  compared: 146,
  /** Strict agreement (within 2%), of `compared`. */
  roiMatched: 109,
  pnlMatched: 90,
  /** Not judged a mismatch (match + drift), of `compared`. */
  roiNotMismatched: 142,
  pnlNotMismatched: 142,
  /** The strict agreement rate the check aims for. */
  targetPercent: 98,
  /** Fully checked sources whose ROI and PnL both reached the target. */
  sourcesAtTarget: 3,
  /** Age of the sampled public rows versus the exchange reading, in hours. */
  ageHours: { min: 1.6, max: 22.8, median: 2.8 },
  /** Traders judged a sign mismatch: opposite sign that the exchange's own
   *  recent series does not explain. */
  oppositeSignTraders: 0,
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
    'mexc',
    'okx_futures',
    'okx_spot',
    'toobit_futures',
    'xt',
  ],
  /** Compared for only part of the sample; its rate is not the source's rate. */
  partial: ['bitget_futures', 'btcc', 'kucoin'],
  /** On the board but not one row could be compared. Not a pass. */
  unverified: [
    'bybit',
    'lbank',
    'phemex',
    'htx_futures',
    'htx_spot',
    'binance_web3',
    'bitget_spot',
    'bitget_cfd',
  ],
} as const)

/** Whole-percent share, rounded to nearest (109 / 146 → 75). */
export function spotCheckPercent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

/** Dictionary key of the unit-error line: "none found" only when the count is zero. */
export function spotCheckUnitErrorKey(
  unitErrors: number
): 'methodologyAccuracyUnitNone' | 'methodologyAccuracyUnitSome' {
  return unitErrors === 0 ? 'methodologyAccuracyUnitNone' : 'methodologyAccuracyUnitSome'
}
