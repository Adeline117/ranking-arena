/**
 * Hero Stats API
 *
 * GET /api/hero-stats
 *
 * Exposes the SAME server-side hero stats the homepage uses
 * (`lib/data/hero-stats.ts` → `get_hero_stats` RPC) to client components.
 *
 * Consumed by CrossExchangePercentileBadge, which needs the total tracked
 * trader count (90D ranked) as the denominator for an accurate cross-exchange
 * percentile. Reuses the hero's count source so the badge never hardcodes a
 * separate number.
 *
 * Response: { sourceBoardCount, traderCount, isDefault? }. `traderCount` is the
 * site's one public trader count: served 90D ranked traders with performance
 * (published minus idle-window rows, #955 R-03). `sourceBoardCount` counts
 * exchange leaderboards, not exchange companies (the misnamed `exchangeCount`
 * alias was removed).
 * With `?by=rank_board` (#728) the response also carries
 * `traderCountByRankBoard` ({ usd, usdx } or { none } for a season that is not
 * split; null when unavailable): the per-board denominator of the badge.
 * Cache: 1 hour for real data (getHeroStats already caches in Redis; CDN caches
 * the response); 30s for isDefault fallbacks.
 */

import { NextResponse } from 'next/server'
import { getHeroStats, getRankBoardTraderCounts } from '@/lib/data/hero-stats'

export const runtime = 'nodejs'

export async function GET(request?: Request) {
  // getHeroStats never throws — it returns defaults on any failure.
  const stats = await getHeroStats()
  // Only the badge of a board rank asks for the per-board counts (an extra
  // RPC), so the homepage's plain request costs nothing more.
  const byRankBoard = request ? new URL(request.url).searchParams.get('by') === 'rank_board' : false
  const traderCountByRankBoard = byRankBoard ? await getRankBoardTraderCounts() : undefined
  return NextResponse.json(
    {
      ...stats,
      ...(byRankBoard ? { traderCountByRankBoard } : {}),
    },
    {
      headers: {
        // Fallback defaults are not facts: keep them out of the CDN's long
        // cache so a transient RPC failure can't pin them for a day.
        'Cache-Control':
          stats.isDefault || (byRankBoard && traderCountByRankBoard == null)
            ? 'public, s-maxage=30, stale-while-revalidate=30'
            : 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    }
  )
}
