/**
 * 单个帖子 API
 * GET /api/posts/[id] - 获取帖子详情
 */

import { NextRequest } from 'next/server'
import { getSupabaseAdmin, getAuthUser, success, notFound, handleError } from '@/lib/api'
import { getPostById, getUserPostReaction } from '@/lib/data/posts'
import { updateCount } from '@/lib/services/counters'
import { socialFeatureGuard } from '@/lib/features'

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, context: RouteContext) {
  const guard = socialFeatureGuard()
  if (guard) return guard

  try {
    const { id } = await context.params

    // Validate UUID format to prevent PostgreSQL cast errors
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (!UUID_RE.test(id)) {
      return notFound('Post not found')
    }

    const supabase = getSupabaseAdmin()
    const user = await getAuthUser(request)

    const post = await getPostById(supabase, id, user?.id)
    if (!post) {
      return notFound('Post not found')
    }

    // 增加浏览次数（fire-and-forget，原子操作）
    updateCount(supabase, 'increment_view_count', { post_id: id }, 'Increment view count')

    // 如果用户已登录，获取用户的点赞状态（投票状态由 /poll-vote 单独返回）
    const user_reaction: 'up' | 'down' | null = user
      ? await getUserPostReaction(supabase, id, user.id)
      : null

    return success({
      post: {
        ...post,
        user_reaction,
      },
    })
  } catch (error: unknown) {
    return handleError(error, 'posts/[id] GET')
  }
}
