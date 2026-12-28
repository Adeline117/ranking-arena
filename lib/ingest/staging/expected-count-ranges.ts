/**
 * Manually registered expected row-count ranges per source and ranking window
 * (data spec v1 §5.1; gap analysis #1619 §2.1, §2.2, §2.4; issue #1632).
 *
 * This is a second, ALERT-ONLY reference next to the rolling-median count gate
 * in `count-check.ts`. The gate compares a capture with the source's own
 * recent history, so it follows a board that shrinks step by step. These
 * ranges are fixed human numbers: a capture outside its range raises an alert
 * (worker/src/ingest/expected-count-range-alert.ts) and nothing else. They
 * never decide publication and are never read by the gate.
 *
 * RULES for editing:
 *  - A range is a human decision. Change one only with the measurement that
 *    justifies it, and update the date in the entry's comment.
 *  - Key by arena.sources.slug. The consistency test requires every slug here
 *    to be a registered source contract in lib/metric-trust.ts.
 *  - A source or window with no entry is skipped. That is the correct state
 *    for a source that is not being captured or whose board has no stable
 *    size.
 *
 * Registered 2026-12-18 from the gap analysis measurements of 12-17/12-18.
 */

export type ExpectedCountTimeframe = 7 | 30 | 90

export interface ExpectedCountRange {
  readonly min: number
  readonly max: number
}

export type SourceExpectedCountRanges = Readonly<
  Partial<Record<ExpectedCountTimeframe, ExpectedCountRange>>
>

const range = (min: number, max: number): ExpectedCountRange => Object.freeze({ min, max })

/** The same range for every listed window. */
function sameForWindows(
  windows: readonly ExpectedCountTimeframe[],
  value: ExpectedCountRange
): SourceExpectedCountRanges {
  const out: Partial<Record<ExpectedCountTimeframe, ExpectedCountRange>> = {}
  for (const window of windows) out[window] = value
  return Object.freeze(out)
}

/** ±10% around a measured count, for sources whose count matched the spec within 10%. */
function within10Percent(measured: number): ExpectedCountRange {
  return range(Math.floor(measured * 0.9), Math.ceil(measured * 1.1))
}

const ALL: readonly ExpectedCountTimeframe[] = [7, 30, 90]

export const EXPECTED_COUNT_RANGES: Readonly<Record<string, SourceExpectedCountRanges>> =
  Object.freeze({
    // ── Ranges from gap analysis §2.2 ("建议的预计范围") ──────────────────
    binance_futures: sameForWindows(ALL, range(12_500, 14_500)),
    bybit_mt5: sameForWindows(ALL, range(31_500, 34_500)),
    bybit_copytrade: sameForWindows(ALL, range(6_500, 7_500)),
    // §2.2 gives 1,050–1,650 against the 90D count (1,186). The 7D and 30D
    // boards are smaller boards (895 and 1,012 on 12-18) and have no registered
    // range yet; they are skipped until their own numbers are registered.
    bitget_futures: Object.freeze({ 90: range(1_050, 1_650) }),
    // The board exists for 7D only.
    mexc_futures: Object.freeze({ 7: range(6_000, 7_500) }),
    // Canonical list decided 2026-12-18: the full yield-sorted list
    // (exchange-reported total 1,367), not the curated default tab (about 24).
    htx_spot: Object.freeze({ 90: range(1_250, 1_500) }),
    // Canonical list decided 2026-12-18: the full yield-sorted list
    // (exchange-reported total 543), not the curated default tab (about 60).
    htx_futures: Object.freeze({ 90: range(500, 600) }),
    // The full ranking (full_ranking=1); the windows differ in size. The 7D
    // board has no stable size (daily min–max 570–1,300 between 12-05 and
    // 12-19, moving between ~600, ~1,200, ~720 and ~1,226), so it is not
    // registered (#1667); the rolling-median count gate still covers it.
    gate_futures: Object.freeze({
      30: range(640, 780),
      90: range(540, 660),
    }),
    gate_cfd: sameForWindows(ALL, range(470, 570)),
    bingx_futures: sameForWindows(ALL, range(1_000, 1_220)),
    blofin_futures: sameForWindows(ALL, range(290, 350)),
    blofin_spot: sameForWindows(ALL, range(120, 170)),
    bitunix_futures: sameForWindows(ALL, range(4_600, 5_100)),
    okx_web3_solana: Object.freeze({
      7: range(2_200, 2_700),
      30: range(3_000, 3_700),
      90: range(4_200, 5_100),
    }),
    // Canonical list decided 2026-12-18: every Arbitrum account active in the
    // window, with no size threshold.
    gmx: Object.freeze({
      7: range(1_700, 2_100),
      30: range(3_000, 3_600),
      90: range(4_500, 5_500),
    }),
    // Canonical list decided 2026-12-18: the upstream returns exactly the top
    // 25 wallets per window, with no paging. The compared count is the rows
    // left after validation, so one rejected row (24) is still in range.
    gtrade: sameForWindows(ALL, range(24, 25)),
    // Re-measured 2026-12-28 (#1716). From 12-24 03:16 PST the exchange's own
    // reported total fell from about 185 to 107–113 (all 6 pages crawled,
    // reported_population_verified), and the count gate adopted that level.
    // Daily min–max since then: 7D 105–123, 30D 101–110. The old 165–200
    // fired on every capture. A further drop below the floor still alerts.
    lbank_futures: Object.freeze({
      7: range(95, 135),
      30: range(90, 125),
    }),
    // Measured 2026-12-05..12-19 (daily min–max): 7D 147–231, 30D 176–227,
    // 90D 176–226, rising slowly. ±10% around the single 12-17 reading was
    // one row too tight (231 against 188–230 on every capture, #1667).
    bitget_cfd: sameForWindows(ALL, range(150, 260)),
    // Measured 2026-12-05..12-20 (daily min–max). 7D: 155–178 on the first
    // two days, then 82–115. 30D fell from 224 to 124 and 90D from 360 to 211
    // (about 7–10 a day), so ±10% around one reading does not hold (#1678).
    // 90D leaving the range is a kept signal: the board has shrunk again.
    binance_web3_bsc: Object.freeze({
      7: range(75, 125),
      30: range(100, 160),
      90: range(170, 260),
    }),

    // ── Within 10% of the spec: ±10% around the §2.1 measurement ─────────
    binance_spot: sameForWindows(ALL, within10Percent(2_419)),
    bitget_spot: Object.freeze({
      7: within10Percent(5_404),
      30: within10Percent(5_405),
      90: within10Percent(5_403),
    }),
    xt_futures: sameForWindows(ALL, within10Percent(1_978)),
    phemex_futures: sameForWindows([30, 90], within10Percent(223)),

    // ── Deliberately not registered ──────────────────────────────────────
    // kucoin_futures: decided 2026-12-18 — no fixed range. The board swings
    //   widely (122 in June, 203 → 58 on 11-30, 134 on 12-17); the rolling
    //   baseline is the only reference.
    // bitmart_futures, hyperliquid, coinex_futures, bingx_spot, xt_spot,
    //   btcc_futures: not being captured on 2026-12-18.
  })

export interface ExpectedCountRangeVerdict {
  readonly inRange: boolean
  readonly min: number
  readonly max: number
}

/** `null` when no range is registered for this source and window. */
export function evaluateExpectedCountRange(
  sourceSlug: string,
  timeframe: number,
  actualCount: number
): ExpectedCountRangeVerdict | null {
  if (!Object.prototype.hasOwnProperty.call(EXPECTED_COUNT_RANGES, sourceSlug)) return null
  if (timeframe !== 7 && timeframe !== 30 && timeframe !== 90) return null
  const registered = EXPECTED_COUNT_RANGES[sourceSlug][timeframe]
  if (!registered) return null
  return {
    inRange: actualCount >= registered.min && actualCount <= registered.max,
    min: registered.min,
    max: registered.max,
  }
}
