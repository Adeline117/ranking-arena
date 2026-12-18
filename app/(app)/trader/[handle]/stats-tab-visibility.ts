import type { CopierAggregate, RecordKind, SourceCapability } from '@/lib/data/serving/types'

/**
 * Record kinds the Stats tab does not list as record sub-tabs: current
 * positions and position history belong to the Portfolio tab
 * (TraderProfileClient passes this list to ServingRecordsSection as
 * `excludeKinds`).
 */
export const STATS_TAB_EXCLUDED_RECORD_KINDS: RecordKind[] = ['positions', 'position_history']

/** The data the Stats tab of a serving trader can show. */
export type StatsTabKind = 'position_history' | 'orders' | 'transfers' | 'copiers'

export const STATS_TAB_KINDS: StatsTabKind[] = [
  'position_history',
  'orders',
  'transfers',
  'copiers',
]

/**
 * Whether the Stats tab of a serving trader has nothing to show for any
 * trader of the source: the source supports none of orders, transfers,
 * copiers or position history. This needs no request. An unknown capability
 * is not treated as empty.
 */
export function isStatsTabEmptyForSource(
  capability: Pick<SourceCapability, 'surfaces'> | null | undefined
): boolean {
  if (!capability) return false
  const { surfaces } = capability
  return !STATS_TAB_KINDS.some((kind) => surfaces[kind])
}

/**
 * What one kind of data holds for one trader.
 *
 *  - `loading`: the first answer has not arrived.
 *  - `rows`: there is something to show.
 *  - `none`: the request answered and there is nothing to show.
 *  - `unavailable`: the request failed, or the on-demand upstream fetch has
 *    not answered. Nothing is known about the trader's data, and the tab
 *    shows its retry panel (ModuleDegraded) for this kind.
 */
export type StatsTabKindState = 'loading' | 'rows' | 'none' | 'unavailable'

/** The part of a `useTraderRecords` result the decision reads. */
export interface RecordsProbe {
  rows: readonly unknown[]
  hasFirstPage: boolean
  isPendingUpstream: boolean
  isInitialError: boolean
}

export function recordsKindState(
  kind: Exclude<StatsTabKind, 'copiers'>,
  probe: RecordsProbe
): StatsTabKindState {
  if (probe.rows.length > 0) return 'rows'
  if (probe.isInitialError) return 'unavailable'
  if (!probe.hasFirstPage) return 'loading'
  if (probe.isPendingUpstream) {
    // Orders and transfers show a retry panel for a pending first page. The
    // Stats tab draws nothing at all for pending position history (StatsTab
    // only renders rows that exist), so there it counts as nothing to show.
    return kind === 'position_history' ? 'none' : 'unavailable'
  }
  // Zero rows is "nothing to show" whatever the completeness evidence says:
  // the tab would draw an empty table under a completeness notice.
  return 'none'
}

/** The part of a `useCopierAggregate` result the decision reads. */
export interface CopierProbe {
  aggregate: Pick<CopierAggregate, 'copierCount' | 'totalCopierPnl' | 'pnlDistribution'> | null
  isPendingUpstream: boolean
  /** A stored-only request answered that nothing is published. */
  isAbsent?: boolean
  error: unknown
}

export function copierKindState(probe: CopierProbe): StatsTabKindState {
  const { aggregate } = probe
  if (aggregate) {
    const hasData =
      (aggregate.copierCount ?? 0) > 0 ||
      aggregate.totalCopierPnl !== null ||
      aggregate.pnlDistribution.length > 0
    return hasData ? 'rows' : 'none'
  }
  if (probe.isAbsent) return 'none'
  if (probe.isPendingUpstream) return 'unavailable'
  if (probe.error) return 'unavailable'
  return 'loading'
}

/**
 * Whether this trader has anything for the Stats tab.
 *
 *  - `unknown`: not decided yet (capability not loaded, or a request is
 *    still loading and none has returned data).
 *  - `has_data`: at least one kind has something to show.
 *  - `empty`: every kind the source supports answered with nothing.
 *  - `unavailable`: nothing has data and at least one kind failed. This is
 *    not "empty": the tab stays so its retry panel can be used.
 */
export type StatsTabAvailability = 'unknown' | 'has_data' | 'empty' | 'unavailable'

export function resolveStatsTabAvailability(
  capability: Pick<SourceCapability, 'surfaces'> | null | undefined,
  /** State of each kind the source supports; other kinds are left out. */
  states: Partial<Record<StatsTabKind, StatsTabKindState>>
): StatsTabAvailability {
  if (!capability) return 'unknown'
  if (isStatsTabEmptyForSource(capability)) return 'empty'
  const supported = STATS_TAB_KINDS.filter((kind) => capability.surfaces[kind]).map(
    // A supported kind with no reported state has not been asked yet.
    (kind) => states[kind] ?? 'loading'
  )
  if (supported.includes('rows')) return 'has_data'
  if (supported.includes('loading')) return 'unknown'
  if (supported.includes('unavailable')) return 'unavailable'
  return 'empty'
}

/**
 * Whether the Stats tab is left out of the tab bar and the swipe panes.
 *
 * `empty` always hides it. While the answer is `unknown` the tab is not
 * offered either, so it can only appear late and never appear and then go
 * away. The exception is a tab the visitor is already on (a `?tab=stats`
 * link): it stays until there is an answer (`keptWhileUnknown`).
 */
export function isStatsTabHidden(
  availability: StatsTabAvailability,
  keptWhileUnknown: boolean
): boolean {
  if (availability === 'empty') return true
  if (availability === 'unknown') return !keptWhileUnknown
  return false
}
