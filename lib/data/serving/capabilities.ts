/**
 * Capability matrix (spec §6 "capability matrix is data, not code"):
 * per-source timeframe availability, exposed metrics (observed non-NULL
 * coverage), record surfaces and copier depth — all derived server-side by
 * the arena_source_capabilities RPC from arena.sources + arena.trader_stats.
 * Adding an exchange never touches UI code.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'
import type { RecordKind, ServingCurrency, SourceCapability, TfAvailability } from './types'
import { isSourceSurfaceQuarantined } from './surface-quarantine'

const CURRENCIES: ReadonlySet<string> = new Set(['USDT', 'USDx', 'USDC', 'USD'])
const DEPTHS: ReadonlySet<string> = new Set(['full', 'top10', 'top3_preview', 'none'])
const KINDS: readonly RecordKind[] = [
  'positions',
  'position_history',
  'orders',
  'transfers',
  'copiers',
]

function availability(tf: number, native: number[], derived: number[]): TfAvailability {
  if (native.includes(tf)) return 'native'
  if (derived.includes(tf)) return 'derived'
  return 'absent'
}

function intArray(v: unknown): number[] {
  return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []
}

/**
 * Throws when the RPC fails or returns no matrix. Every caller wraps this in a
 * Next data cache (unstable_cache); a failure returned as `{}` would be cached
 * as a valid empty matrix for the whole revalidate window (300 s, 3600 s on
 * the trader page), so one transient error blanked every capability-driven
 * surface site-wide (2026-12-16 03:12Z). A thrown error is not cached; each
 * caller keeps its own `{}` fallback for that request only.
 */
export async function getSourceCapabilities(
  supabase: SupabaseClient
): Promise<Record<string, SourceCapability>> {
  const { data, error } = await supabase.rpc('arena_source_capabilities')
  if (error || !data || typeof data !== 'object' || Object.keys(data).length === 0) {
    const reason = error ? error.message : 'empty capability matrix'
    logger.error('[capabilities] arena_source_capabilities read failed:', reason)
    throw new Error(`arena_source_capabilities unavailable: ${reason}`)
  }

  const out: Record<string, SourceCapability> = {}
  for (const [slug, rawCap] of Object.entries(data as Record<string, unknown>)) {
    if (!rawCap || typeof rawCap !== 'object') continue
    const c = rawCap as Record<string, unknown>
    const native = intArray(c.timeframesNative)
    const derived = intArray(c.timeframesDerived)
    const rawSurfaces = (c.surfaces as Record<string, unknown>) ?? {}
    const surfaces = {} as Record<RecordKind, boolean>
    // The matrix reports a surface when any row is stored; a quarantined
    // surface stays off even then (./surface-quarantine.ts).
    for (const kind of KINDS) {
      surfaces[kind] = rawSurfaces[kind] === true && !isSourceSurfaceQuarantined(slug, kind)
    }

    out[slug] = {
      timeframes: {
        '7': availability(7, native, derived),
        '30': availability(30, native, derived),
        '90': availability(90, native, derived),
      },
      // Bots store "since inception" as timeframe 0 (spec §1.1-B).
      inceptionTf: native.includes(0),
      metrics: Array.isArray(c.metrics) ? (c.metrics as string[]).filter(Boolean) : [],
      surfaces,
      copierDepth:
        typeof c.copierDepth === 'string' && DEPTHS.has(c.copierDepth)
          ? (c.copierDepth as SourceCapability['copierDepth'])
          : 'none',
      currency:
        typeof c.currency === 'string' && CURRENCIES.has(c.currency)
          ? (c.currency as ServingCurrency)
          : 'USDT',
      isOnchain: c.isOnchain === true,
      derivedBoardNote: derived.length > 0,
      exchangeName: typeof c.exchangeName === 'string' ? c.exchangeName : slug,
      publicSource:
        typeof c.publicSource === 'string' && c.publicSource.trim() !== '' ? c.publicSource : null,
    }
  }
  return out
}
