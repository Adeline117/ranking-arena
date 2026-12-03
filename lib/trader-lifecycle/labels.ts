/**
 * Trader lifecycle labels (migration 20261130114537, issue #736,
 * docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md §2.2). First match wins:
 *
 *   T1 user-linked (followed / watch-listed / claimed / linked / alerted)
 *   T2 ranked on the served board
 *   T3 stale residue in leaderboard_ranks (purged by 20261130113530)
 *   T7 source stopped (S4 status <> active, S5 no capture contract)
 *   T4 seen within 7 days · T5 7-90 days ago · T6 more than 90 days ago
 *
 * Labels are soft: nothing is deleted. Each read surface may opt in to skip
 * archive candidates through TRADER_LIFECYCLE_FILTER, a comma list of
 * surfaces (`sitemap`, `crawl`; search is not wired yet). The default is empty: every
 * surface behaves exactly as before and issues no lifecycle query.
 */

export const TRADER_LIFECYCLE_LABELS = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const
export type TraderLifecycle = (typeof TRADER_LIFECYCLE_LABELS)[number]

export const TRADER_LIFECYCLE_SURFACES = ['sitemap', 'crawl'] as const
export type TraderLifecycleSurface = (typeof TRADER_LIFECYCLE_SURFACES)[number]

export const TRADER_LIFECYCLE_FILTER_ENV = 'TRADER_LIFECYCLE_FILTER'

/**
 * Archive candidates a surface skips when its filter is on: stale residue,
 * long dormant and stopped-source identities. T1 is never skipped (a user
 * references it); T2 is never skipped (it is on the public board).
 */
export const TRADER_LIFECYCLE_ARCHIVE_CANDIDATES: readonly TraderLifecycle[] = Object.freeze([
  'T3',
  'T6',
  'T7',
])

export function isTraderLifecycle(value: unknown): value is TraderLifecycle {
  return typeof value === 'string' && (TRADER_LIFECYCLE_LABELS as readonly string[]).includes(value)
}

/** Surfaces whose filter is on. Unknown names are ignored; default none. */
export function enabledLifecycleSurfaces(
  env: Record<string, string | undefined> = process.env
): ReadonlySet<TraderLifecycleSurface> {
  const raw = env[TRADER_LIFECYCLE_FILTER_ENV] ?? ''
  const enabled = new Set<TraderLifecycleSurface>()
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase()
    if ((TRADER_LIFECYCLE_SURFACES as readonly string[]).includes(name)) {
      enabled.add(name as TraderLifecycleSurface)
    }
  }
  return enabled
}

export function lifecycleFilterEnabled(
  surface: TraderLifecycleSurface,
  env: Record<string, string | undefined> = process.env
): boolean {
  return enabledLifecycleSurfaces(env).has(surface)
}

/** Labels the surface skips, or an empty list when its filter is off. */
export function excludedLifecycles(
  surface: TraderLifecycleSurface,
  env: Record<string, string | undefined> = process.env
): readonly TraderLifecycle[] {
  return lifecycleFilterEnabled(surface, env) ? TRADER_LIFECYCLE_ARCHIVE_CANDIDATES : []
}
