/**
 * Sealed per-source rank counts of the season being served
 * (public.arena_published_source_rank_counts, migration 20261130122719).
 *
 * The sitemap and the exchange page count traders "with performance in the
 * period" (idle_window = false). Counting public_ranked_leaderboard runs its
 * row policy on every row and grows with the board; the publisher now records
 * each sealed source's idle-window ranks, so active = published - idle is
 * read from a few proof rows instead.
 *
 * Returns null whenever the sealed counts cannot stand in for the view: the
 * reader is not installed, the call fails, a row is malformed, or the serving
 * cohort has no idle record yet (idle/active NULL). Callers then count the view
 * as before; an unknown count is never guessed.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('published-source-counts')

export type PublishedCountsSeason = '7D' | '30D' | '90D'

type RpcClient = Pick<SupabaseClient<Database>, 'rpc'>

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** source -> active (non-idle) published ranks, or null (count the view instead). */
export async function readPublishedActiveRankCounts(
  supabase: RpcClient,
  season: PublishedCountsSeason
): Promise<Map<string, number> | null> {
  try {
    const { data, error } = await supabase.rpc('arena_published_source_rank_counts', {
      p_season_id: season,
    })
    if (error || !Array.isArray(data)) {
      // Expected while 20261130122719 is not applied; the caller counts the view.
      logger.warn('sealed source counts unavailable', { season, message: error?.message })
      return null
    }
    // No served source: nothing sealed to stand in for the view. Counting the
    // (then empty) view is cheap and never claims zero on the reader's word.
    if (data.length === 0) return null
    const counts = new Map<string, number>()
    for (const row of data as unknown[]) {
      if (!row || typeof row !== 'object') return null
      const { source, published_rank_count, idle_rank_count, active_rank_count } = row as Record<
        string,
        unknown
      >
      if (
        typeof source !== 'string' ||
        counts.has(source) ||
        !nonNegativeInteger(published_rank_count) ||
        !nonNegativeInteger(idle_rank_count) ||
        !nonNegativeInteger(active_rank_count) ||
        idle_rank_count + active_rank_count !== published_rank_count
      ) {
        logger.warn('sealed source counts not usable (unrecorded or malformed row)', { season })
        return null
      }
      counts.set(source, active_rank_count)
    }
    return counts
  } catch (error) {
    logger.warn('sealed source counts read threw', {
      season,
      message: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
