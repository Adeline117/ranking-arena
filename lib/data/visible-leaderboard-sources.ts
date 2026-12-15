export type LeaderboardTimeRange = '7D' | '30D' | '90D'

export interface VisibleLeaderboardSource {
  registrySlug: string
  filterSource: string
  exchangeSlug: string
  exchangeName: string
  productType: string
  /**
   * Rows published for the source, idle-window rows included: the
   * publication record of arena_visible_sources. Not a trader count to show;
   * see activeTraderCount.
   */
  traderCount: number
  /**
   * Active ranked traders (published ranks minus idle-window ranks), the
   * site's one public trader count (#955 R-03), from the sealed per-source
   * counts. Null when they are not recorded: show no number then. Set by
   * /api/sources/visible; absent where the RPC rows are read directly.
   */
  activeTraderCount?: number | null
  cacheUpdatedAt: string
}

function requiredString(row: Record<string, unknown>, key: string, index: number): string {
  const value = row[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`visible leaderboard source row ${index} has invalid ${key}`)
  }
  return value
}

/** Strictly validate the security-definer RPC boundary before serving clients. */
export function parseVisibleLeaderboardSources(data: unknown): VisibleLeaderboardSource[] {
  if (!Array.isArray(data)) throw new Error('visible leaderboard sources RPC returned non-array')

  return data.map((value, index) => {
    if (!value || typeof value !== 'object') {
      throw new Error(`visible leaderboard source row ${index} is not an object`)
    }
    const row = value as Record<string, unknown>
    const traderCount = row.trader_count
    if (typeof traderCount !== 'number' || !Number.isInteger(traderCount) || traderCount <= 0) {
      throw new Error(`visible leaderboard source row ${index} has invalid trader_count`)
    }

    return {
      registrySlug: requiredString(row, 'registry_slug', index),
      filterSource: requiredString(row, 'filter_source', index),
      exchangeSlug: requiredString(row, 'exchange_slug', index),
      exchangeName: requiredString(row, 'exchange_name', index),
      productType: requiredString(row, 'product_type', index),
      traderCount,
      cacheUpdatedAt: requiredString(row, 'cache_updated_at', index),
    }
  })
}

/**
 * Attach the active trader count of each source. `activeCounts` is null when
 * the sealed counts are unavailable; a source missing from them is unknown,
 * never zero.
 */
export function withActiveTraderCounts(
  sources: readonly VisibleLeaderboardSource[],
  activeCounts: ReadonlyMap<string, number> | null
): VisibleLeaderboardSource[] {
  return sources.map((source) => ({
    ...source,
    activeTraderCount: activeCounts?.get(source.filterSource) ?? null,
  }))
}
