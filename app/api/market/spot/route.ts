/**
 * GET /api/market/spot — the cached spot snapshot as a bare coin array.
 * 503 when every provider failed, so clients keep what they already show and
 * surface their retry state instead of rendering an empty market.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, RateLimitPresets } from '@/lib/utils/rate-limit'
import { getSpotSnapshot } from '@/lib/data/market-spot'
import { createLogger } from '@/lib/utils/logger'

export const dynamic = 'force-dynamic'

const logger = createLogger('market-spot')

export async function GET(req: NextRequest) {
  const rl = await checkRateLimit(req, RateLimitPresets.read)
  if (rl) return rl
  try {
    const { coins } = await getSpotSnapshot()
    return NextResponse.json(coins, {
      headers: {
        'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=60',
      },
    })
  } catch (e: unknown) {
    logger.error('All market spot sources failed', {
      error: e instanceof Error ? e.message : String(e),
    })
    return NextResponse.json(
      { error: 'Market data temporarily unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}
