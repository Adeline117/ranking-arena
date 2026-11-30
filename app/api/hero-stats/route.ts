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
 * Response: { sourceBoardCount, exchangeCount, traderCount, isDefault? }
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
      // Deprecated compatibility field for older clients. Its value is a live
      // ranking source-board count, not a count of exchange companies.
      exchangeCount: stats.sourceBoardCount,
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
