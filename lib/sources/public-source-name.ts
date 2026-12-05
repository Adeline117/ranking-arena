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
    if (slugs) slugs.push(registry)
    else registryByPublic.set(publicName, [registry])
  }
  return { publicByRegistry, registryByPublic }
}

async function loadIndex(supabase: SupabaseClient): Promise<SourceNameIndex | null> {
  if (cached && Date.now() < cached.expiresAt) return cached.index
  let data: unknown
  try {
    const result = await supabase.rpc('arena_visible_sources', { p_season_id: '90D' })
    if (result.error) throw new Error(result.error.message)
    data = result.data
  } catch (err) {
    log.error('arena_visible_sources failed; source names pass through unchanged', {
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
  if (!Array.isArray(data)) {
    log.error('arena_visible_sources returned no list; source names pass through unchanged')
    return null
  }
  const index = buildSourceNameIndex(data)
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
