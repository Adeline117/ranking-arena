'use client'

import { useQuery } from '@tanstack/react-query'
import { fetcher } from '@/lib/hooks/fetchers'
import { REFETCH_RELAXED, STALE_RELAXED } from '@/lib/hooks/cache-presets'
import type { ApiSuccessResponse } from '@/lib/types/index'
import type {
  LeaderboardTimeRange,
  VisibleLeaderboardSource,
} from '@/lib/data/visible-leaderboard-sources'

interface VisibleSourcesPayload {
  timeRange: LeaderboardTimeRange
  sources: VisibleLeaderboardSource[]
}

/**
 * Source boards the public leaderboard currently publishes
 * (`/api/sources/visible` → `arena_visible_sources`). This is the single
 * client-side authority for "which sources are live": source filters, hot
 * terms, and coverage copy must derive from it instead of hard-coding
 * exchange names that may not be published.
 */
export function useVisibleLeaderboardSources(timeRange: LeaderboardTimeRange = '90D') {
  return useQuery<VisibleLeaderboardSource[]>({
    queryKey: ['visible-leaderboard-sources', timeRange],
    queryFn: async () => {
      const response = await fetcher<ApiSuccessResponse<VisibleSourcesPayload>>(
        `/api/sources/visible?timeRange=${timeRange}`
      )
      if (response.data.timeRange !== timeRange) {
        throw new Error('visible leaderboard source timeRange mismatch')
      }
      return response.data.sources
    },
    staleTime: STALE_RELAXED,
    refetchInterval: REFETCH_RELAXED,
    refetchOnWindowFocus: true,
  })
}
