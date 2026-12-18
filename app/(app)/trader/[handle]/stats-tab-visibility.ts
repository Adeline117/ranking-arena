import type { RecordKind, SourceCapability } from '@/lib/data/serving/types'

/**
 * Record kinds the Stats tab does not show: current positions and position
 * history belong to the Portfolio tab (TraderProfileClient passes the same
 * list to ServingRecordsSection as `excludeKinds`).
 */
export const STATS_TAB_EXCLUDED_RECORD_KINDS: RecordKind[] = ['positions', 'position_history']

/**
 * Whether the Stats tab of a serving trader would have nothing to show.
 *
 * The tab holds two things: the record sub-tabs the source supports (orders,
 * transfers, copiers, ...) and the published position history. The historical
 * stat blocks were removed in #1532. When the source supports none of those
 * record kinds and there is no position history, the tab is empty for every
 * trader of that source, so it is left out of the tab bar (phase 4A, #1594).
 *
 * A capability that has not loaded yet is not treated as empty: the tab stays
 * until the answer is known. A source that supports a record kind keeps the
 * tab even when one trader has no rows of that kind; that is only known after
 * the request.
 */
export function isStatsTabEmptyForSource(
  capability: Pick<SourceCapability, 'surfaces'> | null | undefined,
  positionHistoryLength: number
): boolean {
  if (!capability) return false
  if (positionHistoryLength > 0) return false
  const excluded = new Set<string>(STATS_TAB_EXCLUDED_RECORD_KINDS)
  return !Object.entries(capability.surfaces).some(
    ([kind, supported]) => supported && !excluded.has(kind)
  )
}
