/**
 * Search trader de-duplication.
 *
 * One trader can be nominated more than once: Meilisearch may hand back an
 * identity whose key fell back to the handle (or a sibling platform key with the
 * same exchange display name), while the public-cohort name lookup nominates the
 * real `source_trader_id`. Both survive the exact `platform:traderKey` dedupe in
 * materialization, so the dropdown showed "@Btc星辰 Binance · #261 · …" and a
 * bare "@Btc星辰 Binance" side by side.
 *
 * Rule: collapse exact `platform + traderKey` repeats, then drop an
 * identity-only row (no rank / score / ROI) whenever a data-bearing row shows the
 * same exchange display name + handle. Two distinct ranked traders with the same
 * name are both kept — only the empty echo is removed.
 */

export interface DedupableSearchTrader {
  platform: string
  traderKey: string
  handle: string | null
  rank?: number | null
  arenaScore?: number | null
  roi?: number | null
}

function hasPublicData(trader: DedupableSearchTrader): boolean {
  return trader.rank != null || trader.arenaScore != null || trader.roi != null
}

export function dedupeSearchTraders<T extends DedupableSearchTrader>(
  traders: readonly T[],
  exchangeName: (platform: string) => string
): T[] {
  const byIdentity = new Map<string, number>()
  const exact: T[] = []
  for (const trader of traders) {
    const key = JSON.stringify([trader.platform.toLowerCase(), trader.traderKey])
    const seen = byIdentity.get(key)
    if (seen == null) {
      byIdentity.set(key, exact.length)
      exact.push(trader)
    } else if (!hasPublicData(exact[seen]) && hasPublicData(trader)) {
      exact[seen] = trader
    }
  }

  const displayKey = (trader: T) =>
    JSON.stringify([
      exchangeName(trader.platform).toLowerCase(),
      (trader.handle || trader.traderKey).trim().toLowerCase(),
    ])
  const displayWithData = new Set(exact.filter(hasPublicData).map(displayKey))
  const emittedEmpty = new Set<string>()
  return exact.filter((trader) => {
    if (hasPublicData(trader)) return true
    const key = displayKey(trader)
    if (displayWithData.has(key) || emittedEmpty.has(key)) return false
    emittedEmpty.add(key)
    return true
  })
}
