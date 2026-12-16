/**
 * Which public ranking sources had their figures for one period assembled
 * from each account's own detail page, because the exchange has no
 * leaderboard for that period (#1264, #1344).
 *
 * Decided only from the capability matrix: never from a source name or a
 * hard-coded list. Pure and client-safe; the server reads the matrix from the
 * shared cache (cached-capabilities.ts) and ships one boolean per row.
 */

import type { SourceCapability } from './types'

type CapabilityLike = Pick<SourceCapability, 'timeframes'> & { publicSource?: string | null }

/** '7D' | '30D' | '90D' (any case) → the capability timeframe; anything else → null. */
function singleWindowTimeframe(window: string | null | undefined): '7' | '30' | '90' | null {
  if (typeof window !== 'string') return null
  const match = /^(7|30|90)d$/i.exec(window.trim())
  return match ? (match[1] as '7' | '30' | '90') : null
}

/**
 * Public source names (e.g. `btcc`) whose `window` figures are derived.
 *
 * Capabilities are keyed by registry slug (e.g. `btcc_futures`); a row carries
 * the public name. When several slugs share a public name, any derived slug
 * makes the name derived. A slug without a known public name is skipped — its
 * rows are not guessed from the slug. A composite or unknown window (no single
 * 7/30/90-day period) derives nothing.
 */
export function derivedPublicSources(
  capabilities: Readonly<Record<string, CapabilityLike>> | null | undefined,
  window: string | null | undefined
): ReadonlySet<string> {
  const timeframe = singleWindowTimeframe(window)
  const derived = new Set<string>()
  if (!timeframe || !capabilities) return derived
  for (const capability of Object.values(capabilities)) {
    const publicSource = capability?.publicSource
    if (typeof publicSource !== 'string' || publicSource.trim() === '') continue
    if (capability.timeframes?.[timeframe] === 'derived') derived.add(publicSource)
  }
  return derived
}
