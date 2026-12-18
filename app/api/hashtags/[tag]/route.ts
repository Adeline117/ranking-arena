/**
 * GET /api/hashtags/[tag]
 * Return posts for a specific hashtag, paginated.
 */

export const runtime = 'edge'

import { socialFeatureGuard } from '@/lib/features'
import { NextRequest } from 'next/server'
import {
  getSupabaseAdmin,
  successWithPagination,
  handleError,
  checkRateLimit,
  RateLimitPresets,
  validateNumber,
  validateEnum,
} from '@/lib/api'
import { getPostsByHashtag } from '@/lib/data/hashtags'

export async function GET(request: NextRequest, { params }: { params: Promise<{ tag: string }> }) {
  const guard = socialFeatureGuard()
  if (guard) return guard

  const rateLimitResponse = await checkRateLimit(request, RateLimitPresets.public)
  if (rateLimitResponse) return rateLimitResponse

  try {
    const { tag } = await params
    const { searchParams } = new URL(request.url)

    const limit = validateNumber(searchParams.get('limit'), { min: 1, max: 100 }) ?? 20
    const offset = validateNumber(searchParams.get('offset'), { min: 0 }) ?? 0
    const sort_by =
      validateEnum(searchParams.get('sort_by'), ['hot_score', 'created_at'] as const) ??
      'created_at'

    const supabase = getSupabaseAdmin()
    const { posts, total } = await getPostsByHashtag(supabase, tag, { limit, offset, sort_by })

    // Post audience can change independently of the hashtag mapping. The data
    // layer re-authorizes every service-role row, and the final payload must
    // not outlive that decision in a browser or CDN cache.
    const response = successWithPagination(
      { posts, tag: tag.toLowerCase(), total },
      { limit, offset, has_more: posts.length === limit }
    )
    response.headers.set('Cache-Control', 'private, no-store, max-age=0')
    response.headers.set('CDN-Cache-Control', 'no-store')
    response.headers.set('Vercel-CDN-Cache-Control', 'no-store')
    return response
  } catch (error: unknown) {
    return handleError(error, 'hashtags [tag] GET')
  }
}
