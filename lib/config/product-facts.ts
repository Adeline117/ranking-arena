/**
 * Product facts that affect trust-sensitive UI copy.
 *
 * Dynamic counts come from `getHeroStats()` / `/api/hero-stats`. There is no
 * hard-coded fallback count: a number is shown only when it is a live fact
 * (see `publicCount`). When the source is unavailable — or the public board
 * is genuinely empty — pages render count-free copy instead of a stale figure
 * such as the old "9,600 traders / 28 boards", which kept appearing even
 * while the rankings were empty.
 */

export const PRODUCT_FACTS = {
  /**
   * Internal scheduler target (BullMQ `SCORE_INTERVALS_MS` in
   * worker/src/scheduler.ts). NOT a public promise: publication can pause, so
   * public copy says rankings use the latest available data and every row
   * carries its own update time. Do not interpolate this into user-facing copy.
   */
  leaderboardRefreshHours: 2,
  /** Typical upstream refresh range; individual sources may differ. */
  sourceRefreshHours: { min: 3, max: 6 },
} as const

/**
 * Homepage copy tied to operational facts. Keep these claims next to the
 * scheduler cadence so metadata and social cards cannot drift back to
 * "real-time" or invent a separate coverage count.
 */
export const HOMEPAGE_TRUST_COPY = {
  metadataDescription:
    'Explore public crypto trader rankings, community discussions, and trading resources. Rankings use the latest available data from each source, and every trader shows when it was last updated.',
  ogCoverageLabel: 'Tracked Public Sources',
  ogCadenceLabel: 'Update Time Shown Per Trader',
} as const

export function formatLiveSourceBoardCoverage(count?: number | null): string {
  return typeof count === 'number' && Number.isInteger(count) && count > 0
    ? `${count} live exchange leaderboards`
    : 'live public ranking sources'
}

/** A count that may be stated publicly: a live, positive integer — else null. */
export function publicCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export interface ProductFactsSnapshot {
  /** Live source-board count, or null when unknown / empty (render no number). */
  sourceBoardCount: number | null
  /** Live ranked-trader count, or null when unknown / empty (render no number). */
  rankedTraderCount: number | null
  sourceRefreshLabel: string
  isFallback: boolean
}

export function buildProductFactsSnapshot(input?: {
  sourceBoardCount?: number | null
  /** Legacy /api/hero-stats field accepted during the contract transition. */
  exchangeCount?: number | null
  traderCount?: number | null
  isDefault?: boolean
}): ProductFactsSnapshot {
  // Defaults returned by a failed lookup are not facts, whatever they hold.
  const live = input !== undefined && input.isDefault !== true
  const sourceBoardCount = live
    ? (publicCount(input.sourceBoardCount) ?? publicCount(input.exchangeCount))
    : null
  const rankedTraderCount = live ? publicCount(input.traderCount) : null

  return {
    sourceBoardCount,
    rankedTraderCount,
    sourceRefreshLabel: `${PRODUCT_FACTS.sourceRefreshHours.min}-${PRODUCT_FACTS.sourceRefreshHours.max}h`,
    isFallback: !live,
  }
}

export function formatRankedTraderCount(count: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(count)
}
