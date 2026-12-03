/**
 * Website side of the opt-in lifecycle filter (lib/trader-lifecycle/labels.ts).
 *
 * filterByTraderLifecycle returns its input unchanged, without any query,
 * unless TRADER_LIFECYCLE_FILTER enables the surface. When enabled it reads
 * labels through public.arena_trader_lifecycle_lookup (service_role, at most
 * 1,000 pairs per call, migration 20261130114537) and drops the surface's
 * archive candidates. A lookup failure is logged and the input is returned
 * unchanged: the filter only saves crawl/index budget, it must never empty a
 * page.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'

import {
  excludedLifecycles,
  isTraderLifecycle,
  type TraderLifecycle,
  type TraderLifecycleSurface,
} from '@/lib/trader-lifecycle/labels'

export const TRADER_LIFECYCLE_LOOKUP_RPC = 'arena_trader_lifecycle_lookup'
export const TRADER_LIFECYCLE_LOOKUP_MAX = 1000

export interface TraderLifecycleKey {
  /** Serving name (leaderboard_ranks.source), e.g. `bybit`. */
  source: string
  source_trader_id: string
}

const keyString = (key: TraderLifecycleKey) => JSON.stringify([key.source, key.source_trader_id])

/** Labels for the given identities; identities without a label are absent. */
export async function lookupTraderLifecycles(
  supabase: Pick<SupabaseClient<Database>, 'rpc'>,
  keys: readonly TraderLifecycleKey[]
): Promise<Map<string, TraderLifecycle>> {
  const labels = new Map<string, TraderLifecycle>()
  for (let offset = 0; offset < keys.length; offset += TRADER_LIFECYCLE_LOOKUP_MAX) {
    const chunk = keys.slice(offset, offset + TRADER_LIFECYCLE_LOOKUP_MAX)
    const { data, error } = await supabase.rpc(TRADER_LIFECYCLE_LOOKUP_RPC, {
      p_traders: chunk.map((key) => ({
        source: key.source,
        source_trader_id: key.source_trader_id,
      })),
    })
    if (error) throw new Error(`${TRADER_LIFECYCLE_LOOKUP_RPC}: ${error.message}`)
    for (const row of (data ?? []) as unknown[]) {
      if (typeof row !== 'object' || row === null) continue
      const record = row as Record<string, unknown>
      if (
        typeof record.source === 'string' &&
        typeof record.source_trader_id === 'string' &&
        isTraderLifecycle(record.lifecycle)
      ) {
        labels.set(
          keyString({ source: record.source, source_trader_id: record.source_trader_id }),
          record.lifecycle
        )
      }
    }
  }
  return labels
}

export async function filterByTraderLifecycle<T>(
  supabase: Pick<SupabaseClient<Database>, 'rpc'>,
  surface: TraderLifecycleSurface,
  items: readonly T[],
  keyOf: (item: T) => TraderLifecycleKey,
  env: Record<string, string | undefined> = process.env
): Promise<T[]> {
  const excluded = excludedLifecycles(surface, env)
  if (excluded.length === 0 || items.length === 0) return [...items]
  try {
    const labels = await lookupTraderLifecycles(supabase, items.map(keyOf))
    return items.filter((item) => {
      const label = labels.get(keyString(keyOf(item)))
      return label === undefined || !excluded.includes(label)
    })
  } catch (error) {
    console.error(
      `[trader-lifecycle] ${surface} filter skipped (lookup failed):`,
      error instanceof Error ? error.message : String(error)
    )
    return [...items]
  }
}
