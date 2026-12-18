import type { RecordKind, SourceCapability } from '@/lib/data/serving/types'

/**
 * Record kinds the Stats tab does not list as record sub-tabs: current
 * positions and position history belong to the Portfolio tab
 * (TraderProfileClient passes this list to ServingRecordsSection as
 * `excludeKinds`).
 */
export const STATS_TAB_EXCLUDED_RECORD_KINDS: RecordKind[] = ['positions', 'position_history']

/**
 * Whether the Stats tab of a serving trader has nothing to show for any
 * trader of the source.
 *
 * The tab holds two things: the record sub-tabs the source supports (orders,
 * transfers, copiers) and the stats built from published position history.
 * The historical stat blocks were removed in #1532. When the source supports
 * none of orders, transfers, copiers or position history, the tab is empty by
 * construction, so it is left out (phase 4A, #1594).
 *
 * The answer comes from the source capability alone, never from whether rows
 * have arrived: the position-history request is asynchronous, and treating
 * "not loaded yet" as "empty" would bounce a `?tab=stats` deep link back to
 * Overview and make the tab button flicker. For the same reason an unknown
 * capability is not treated as empty, and a source that supports a kind keeps
 * the tab even when one trader has no rows of it.
 */
export function isStatsTabEmptyForSource(
  capability: Pick<SourceCapability, 'surfaces'> | null | undefined
): boolean {
  if (!capability) return false
  const { surfaces } = capability
  return !(surfaces.orders || surfaces.transfers || surfaces.copiers || surfaces.position_history)
}
