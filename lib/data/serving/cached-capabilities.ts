/**
 * The one server data cache of the source capability matrix (spec §6).
 *
 * The arena_source_capabilities RPC scans trader_stats for observed metric
 * coverage (~30s cold), so every server reader shares this authority-versioned
 * Next data-cache entry instead of calling the RPC per request.
 */

import { unstable_cache } from 'next/cache'
import { logger } from '@/lib/logger'
import { getReadReplica } from '@/lib/supabase/read-replica'
import { servingMetricAuthorityCacheKey } from './cache-policy'
import { getSourceCapabilities } from './capabilities'
import type { SourceCapability } from './types'

export const CAPABILITIES_REVALIDATE_SECONDS = 300

export const getCachedSourceCapabilities = unstable_cache(
  async () => getSourceCapabilities(getReadReplica()),
  [servingMetricAuthorityCacheKey('arena-source-capabilities')],
  { revalidate: CAPABILITIES_REVALIDATE_SECONDS }
)

/**
 * The cached matrix, or `{}` when it is not available within `timeoutMs`
 * (a cold miss) or the read fails. For optional annotations only: a caller
 * must treat `{}` as "unknown" and show nothing it would derive from it.
 */
export async function getCachedSourceCapabilitiesWithin(
  timeoutMs: number
): Promise<Record<string, SourceCapability>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      getCachedSourceCapabilities(),
      new Promise<Record<string, SourceCapability>>((resolve) => {
        timer = setTimeout(() => resolve({}), timeoutMs)
      }),
    ])
  } catch (err) {
    logger.warn(
      '[capabilities] cached source capabilities read failed:',
      err instanceof Error ? err.message : String(err)
    )
    return {}
  } finally {
    if (timer) clearTimeout(timer)
  }
}
