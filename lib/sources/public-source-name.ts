import type { SupabaseClient } from '@supabase/supabase-js'
import { createLogger } from '@/lib/utils/logger'

/**
 * One trader board has two names: the registry slug the ingest side uses
 * (`gate_futures`, `blofin_futures`) and the public name the leaderboard is
 * published under (`gateio`, `blofin`; `arena.sources.meta.legacy_platform`).
 * The trader page works with the registry slug, every list page with the
 * public name.
 *
 * User-owned edges (follows, watchlist) are stored under the PUBLIC name, the
 * one the leaderboard, the following page and the scorer's follower count all
 * match on. This module turns whatever name a client sent into that name, and
 * lists the other spellings so reads and deletes also find rows written
 * before this rule existed.
 */

const log = createLogger('public-source-name')

const CACHE_TTL_MS = 5 * 60_000
const ALIAS_PERIODS = ['7D', '30D', '90D'] as const

interface SourceNameIndex {
  /** registry slug → public name, only where they differ. */
  publicByRegistry: Map<string, string>
  /** public name → registry slugs that publish under it. */
  registryByPublic: Map<string, string[]>
}

let cached: { index: SourceNameIndex; expiresAt: number } | null = null

export function buildSourceNameIndex(rows: unknown): SourceNameIndex {
  const publicByRegistry = new Map<string, string>()
  const registryByPublic = new Map<string, string[]>()
  if (!Array.isArray(rows)) return { publicByRegistry, registryByPublic }
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue
    const { registry_slug: registry, filter_source: publicName } = row as Record<string, unknown>
    if (typeof registry !== 'string' || typeof publicName !== 'string') continue
    if (!registry || !publicName || registry === publicName) continue
    publicByRegistry.set(registry, publicName)
    const slugs = registryByPublic.get(publicName)
    if (!slugs) registryByPublic.set(publicName, [registry])
    else if (!slugs.includes(registry)) slugs.push(registry)
  }
  return { publicByRegistry, registryByPublic }
}

async function loadIndex(supabase: SupabaseClient): Promise<SourceNameIndex | null> {
  if (cached && Date.now() < cached.expiresAt) return cached.index
  // A board can be on the 7D or 30D leaderboard without a current 90D one, so
  // the aliases are collected across every published period.
  const rows: unknown[] = []
  try {
    const results = await Promise.all(
      ALIAS_PERIODS.map((period) => supabase.rpc('arena_visible_sources', { p_season_id: period }))
    )
    for (const result of results) {
      if (result.error) throw new Error(result.error.message)
      if (!Array.isArray(result.data)) throw new Error('response is not a list')
      rows.push(...result.data)
    }
  } catch (err) {
    log.error('arena_visible_sources failed; source names pass through unchanged', {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
  const index = buildSourceNameIndex(rows)
  cached = { index, expiresAt: Date.now() + CACHE_TTL_MS }
  return index
}

export interface SourceNameForms {
  /** The name to store and to match published rows on. */
  publicName: string
  /** Every spelling of this board, public name first. Use for reads/deletes. */
  forms: string[]
}

export function sourceNameFormsFromIndex(index: SourceNameIndex, source: string): SourceNameForms {
  const publicName = index.publicByRegistry.get(source) ?? source
  const forms = [publicName, ...(index.registryByPublic.get(publicName) ?? [])]
  if (!forms.includes(source)) forms.push(source)
  return { publicName, forms }
}

/**
 * Resolve the public name and all spellings of a source. When the registry
 * cannot be read the name passes through unchanged (and the failure is
 * logged): a follow must not fail because a name lookup did.
 */
export async function resolveSourceNameForms(
  supabase: SupabaseClient,
  source: string
): Promise<SourceNameForms> {
  const index = await loadIndex(supabase)
  if (!index) return { publicName: source, forms: [source] }
  return sourceNameFormsFromIndex(index, source)
}

/** Test seam: drop the in-process cache. */
export function resetSourceNameCacheForTests(): void {
  cached = null
}
