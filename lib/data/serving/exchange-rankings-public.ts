/**
 * Which /rankings/exchanges rows are on the public ranking now (#1391).
 *
 * The exchange rankings are computed from each source's latest snapshot that
 * passed its count gate; they do not look at publication quarantine or the
 * public view. A delisted source (btcc after 2026-12-16) or a stopped one would
 * still be listed, and every row links to an /exchange/<slug> page that is then
 * empty. The page keeps only sources with active published ranks in that
 * period: the same test as the sitemap's exchange entries.
 *
 * Fail open: if the capability matrix (registry slug → public source) or any
 * of the three published-count reads is unavailable, every row is listed, as
 * before. A transient read error must not hide exchanges.
 */

import { readPublishedActiveRankCounts } from '@/lib/rankings/published-source-counts'
import { getCachedSourceCapabilitiesWithin } from './cached-capabilities'
import type { ExchangeRankings, ExchangeRankingsTimeframe } from './exchange-rankings'
import type { SourceCapability } from './types'

type RpcClient = Parameters<typeof readPublishedActiveRankCounts>[0]

export interface PublishedRankingSources {
  /** Registry slug (arena.sources.slug) → public serving source name. */
  publicSourceOf: ReadonlyMap<string, string>
  activeRanks: Record<ExchangeRankingsTimeframe, ReadonlyMap<string, number>>
}

const SEASON_OF: Record<ExchangeRankingsTimeframe, '7D' | '30D' | '90D'> = {
  7: '7D',
  30: '30D',
  90: '90D',
}

/** Null when any input is unavailable: the caller then lists every row. */
export function toPublishedRankingSources(
  capabilities: Record<string, SourceCapability>,
  counts: Record<ExchangeRankingsTimeframe, Map<string, number> | null>
): PublishedRankingSources | null {
  const publicSourceOf = new Map<string, string>()
  for (const [slug, capability] of Object.entries(capabilities)) {
    const publicSource = capability?.publicSource
    if (typeof publicSource === 'string' && publicSource.trim() !== '') {
      publicSourceOf.set(slug, publicSource)
    }
  }
  if (publicSourceOf.size === 0) return null
  if (counts[7] === null || counts[30] === null || counts[90] === null) return null
  return { publicSourceOf, activeRanks: { 7: counts[7], 30: counts[30], 90: counts[90] } }
}

export function keepPublishedRows(
  rankings: ExchangeRankings,
  published: PublishedRankingSources | null
): ExchangeRankings {
  if (!published) return rankings
  const active = published.activeRanks[rankings.timeframe]
  return {
    ...rankings,
    rows: rankings.rows.filter((row) => {
      const publicSource = published.publicSourceOf.get(row.source)
      return publicSource !== undefined && (active.get(publicSource) ?? 0) > 0
    }),
  }
}

export async function readPublishedRankingSources(
  supabase: RpcClient
): Promise<PublishedRankingSources | null> {
  try {
    const [capabilities, c7, c30, c90] = await Promise.all([
      getCachedSourceCapabilitiesWithin(2_000),
      readPublishedActiveRankCounts(supabase, SEASON_OF[7]),
      readPublishedActiveRankCounts(supabase, SEASON_OF[30]),
      readPublishedActiveRankCounts(supabase, SEASON_OF[90]),
    ])
    return toPublishedRankingSources(capabilities, { 7: c7, 30: c30, 90: c90 })
  } catch (err) {
    console.error('[exchange-rankings] published source read failed:', err)
    return null
  }
}
