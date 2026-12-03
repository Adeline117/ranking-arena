/**
 * Display-time plausibility checks for exchange-reported supporting metrics (#774).
 *
 * Some exchanges pass through a literal 0 for win rate or max drawdown even when
 * the same window's PnL/ROI proves otherwise (e.g. a 0% win rate on a profitable
 * window, or a 0% drawdown on a losing one). Those values contradict each other,
 * so the UI shows "—" with an explanatory tooltip instead of the number.
 *
 * Display-only: storage, scoring and exports keep the raw value. A 0 win rate on
 * a losing or flat window is plausible and is left alone.
 */

type MaybeNumber = number | string | null | undefined

function toFinite(value: MaybeNumber): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Win rate 0 (works for both 0-1 and 0-100 units) while the window's PnL is
 * positive: at least one trade must have won, so the 0 is not credible.
 */
export function isContradictoryWinRate(winRate: MaybeNumber, pnl: MaybeNumber): boolean {
  const wr = toFinite(winRate)
  const p = toFinite(pnl)
  return wr === 0 && p != null && p > 0
}

/**
 * Max drawdown 0 (sign-agnostic: stored as 0, -0, or "0") while the window lost
 * money (PnL < 0 or ROI < 0): a loss implies a non-zero drawdown.
 */
export function isContradictoryDrawdown(
  maxDrawdown: MaybeNumber,
  pnl: MaybeNumber,
  roi: MaybeNumber
): boolean {
  const mdd = toFinite(maxDrawdown)
  if (mdd == null || Math.abs(mdd) !== 0) return false
  const p = toFinite(pnl)
  const r = toFinite(roi)
  return (p != null && p < 0) || (r != null && r < 0)
}

/**
 * ROI and PnL of the same window with opposite signs (#821): a positive return
 * cannot come with a loss, nor a negative return with a profit, so at least one
 * of the two is wrong. A zero or missing side is never a contradiction.
 */
export function isContradictoryRoiPnl(roi: MaybeNumber, pnl: MaybeNumber): boolean {
  const r = toFinite(roi)
  const p = toFinite(pnl)
  if (r == null || p == null) return false
  return (r > 0 && p < 0) || (r < 0 && p > 0)
}
