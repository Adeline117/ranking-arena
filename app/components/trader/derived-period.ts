import type { SourceCapability } from '@/lib/data/serving/types'

/**
 * True when the exchange has no leaderboard for the window the header shows,
 * so its figures were assembled from each trader's own profile page (#1264).
 *
 * Decided only from the source capabilities (`timeframes[tf] === 'derived'`):
 * never from the source name or a hard-coded list, and never by comparing
 * timestamps. Unknown capabilities or an unknown window are not "derived" —
 * the page then keeps the leaderboard wording it has always shown.
 */
export function isDerivedPeriod(
  capability: Pick<SourceCapability, 'timeframes'> | null | undefined,
  window: string | null | undefined
): boolean {
  if (!capability || !window) return false
  // The header names its window '7d' | '30d' | '90d'; anything else is unknown.
  const match = /^(7|30|90)d$/.exec(window)
  return match !== null && capability.timeframes[match[1] as '7' | '30' | '90'] === 'derived'
}
