/**
 * 关注/取消关注交易员 API
 * GET /api/follow?traderId=xxx - 检查是否关注
 * POST /api/follow - 关注/取消关注
 */

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/lib/api/middleware'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { success, badRequest, serverError } from '@/lib/api/response'
import { createLogger, fireAndForget } from '@/lib/utils/logger'
import { PRO_FREE_PROMO } from '@/lib/types/premium'
import { resolveServerTier } from '@/lib/premium/resolve-server-tier'
import { sendNotification } from '@/lib/data/notifications'
import { invalidateFollowingCache } from '@/app/api/following/route'
import { resolveSourceNameForms } from '@/lib/sources/public-source-name'
import { isCaseInsensitiveTraderKey } from '@/lib/validators/wallet-identity'
import { traderProfilePath } from '@/lib/seo/trader-url'

const logger = createLogger('follow-api')

const TraderIdSchema = z.string().trim().min(1, 'traderId is required')
const TraderSourceSchema = z.string().trim().min(1, 'source is required').max(64)

// A trader account is identified by (source, traderId), never by traderId
// alone. The only nullable source accepted is an explicit legacy unfollow:
// pre-composite rows are surfaced by /api/following with source=null so users
// can remove them precisely instead of leaving an invisible/undeletable edge.
const FollowActionSchema = z.discriminatedUnion('action', [
  z.object({
    traderId: TraderIdSchema,
    source: TraderSourceSchema,
    action: z.literal('follow'),
  }),
  z.object({
    traderId: TraderIdSchema,
    source: TraderSourceSchema.nullable(),
    action: z.literal('unfollow'),
  }),
])

export const dynamic = 'force-dynamic'

/**
 * GET /api/follow?traderId=xxx
 * 检查当前用户是否关注指定交易员
 */
export const GET = withAuth(
  async ({ user, supabase, request }) => {
    const traderId = request.nextUrl.searchParams.get('traderId')
    const source = request.nextUrl.searchParams.get('source')

    if (!traderId) {
      return badRequest('Missing traderId parameter')
    }
    if (!source) {
      return badRequest('Missing source parameter')
    }

    // The trader page sends the registry slug, list pages the public name;
    // an edge written under either spelling is the same follow.
    const { forms } = await resolveSourceNameForms(supabase, source)
    const query = supabase.from('trader_follows').select('id').eq('user_id', user.id)
    const { data: rows, error } = await (
      isCaseInsensitiveTraderKey(traderId)
        ? query.ilike('trader_id', traderId.trim())
        : query.eq('trader_id', traderId)
    )
      .in('source', forms)
      .limit(1)
    const data = rows?.[0] ?? null

    if (error) {
      // 如果表不存在，返回未关注状态
      if (error.message?.includes('Could not find the table')) {
        logger.warn('trader_follows 表不存在')
        return success({ following: false, tableNotFound: true })
      }
      logger.error('查询关注状态失败', { error, traderId, userId: user.id })
      return serverError('Query failed')
    }

    return { following: !!data }
  },
  {
    name: 'follow-check',
    rateLimit: 'read',
  }
)

/**
 * POST /api/follow
 * 关注或取消关注交易员
 * Body: { traderId: string, action: 'follow' | 'unfollow' }
 */
export const POST = withAuth(
  async ({ user, supabase, request }) => {
    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return badRequest('Invalid JSON body')
    }
    const parsed = FollowActionSchema.safeParse(body)
    if (!parsed.success) {
      throw ApiError.validation('Invalid input', { errors: parsed.error.flatten() })
    }
    const { traderId, action } = parsed.data
    // An EVM address followed under another letter case is the same trader.
    const caseInsensitiveKey = isCaseInsensitiveTraderKey(traderId)
    // Store follows under the public source name: that is the name the
    // leaderboard, the following page and the scorer's follower count match
    // on. `forms` also covers edges written under the registry slug.
    const sourceNames =
      parsed.data.source === null
        ? null
        : await resolveSourceNameForms(supabase, parsed.data.source)
    const source = sourceNames?.publicName ?? null

    if (action === 'follow') {
      // The schema requires a source to follow; null is only a legacy unfollow.
      if (source === null) return badRequest('source is required')
      // Enforce follow limit per tier (free=10, pro=100)
      const [{ count: followCount, error: countError }, tierResult] = await Promise.all([
        supabase
          .from('trader_follows')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', user.id),
        resolveServerTier(supabase, user.id),
      ])
      // A failed lookup must not read as "0 follows" (limit bypass) or as
      // "free tier" (a paying user wrongly blocked at 10).
      if (countError || !tierResult.ok) {
        logger.error('Follow limit lookup failed', {
          userId: user.id,
          countError: countError?.message,
          tierLookupFailed: !tierResult.ok,
        })
        return serverError('Follow failed')
      }
      const limit = PRO_FREE_PROMO || tierResult.tier === 'pro' ? 100 : 10
      if ((followCount ?? 0) >= limit) {
        return NextResponse.json(
          {
            error: `Follow limit reached (${limit}). Upgrade to Pro for more.`,
            code: 'FOLLOW_LIMIT',
          },
          { status: 429 }
        )
      }

      // Already followed under another spelling of the same board: do not
      // add a second edge for one trader.
      if ((sourceNames && sourceNames.forms.length > 1) || caseInsensitiveKey) {
        const existingQuery = supabase.from('trader_follows').select('id').eq('user_id', user.id)
        const { data: existing, error: existingError } = await (
          caseInsensitiveKey
            ? existingQuery.ilike('trader_id', traderId.trim())
            : existingQuery.eq('trader_id', traderId)
        )
          .in('source', sourceNames?.forms ?? [source])
          .limit(1)
        if (existingError) {
          logger.error('Follow duplicate lookup failed', {
            error: existingError.message,
            traderId,
            userId: user.id,
          })
          return serverError('Follow failed')
        }
        if (existing && existing.length > 0) return { following: true }
      }

      // 关注
      const { error } = await supabase
        .from('trader_follows')
        .insert({ user_id: user.id, trader_id: traderId, source })

      if (error) {
        // 如果是重复关注，忽略错误
        if (error.code === '23505') {
          return { following: true }
        }
        // The trader_follows_enforce_cap trigger (hard cap, serialized per
        // user) rejected a follow that raced past the count check above.
        if (error.code === '23514' && error.message?.includes('FOLLOW_LIMIT')) {
          return NextResponse.json(
            {
              error: `Follow limit reached (${limit}). Upgrade to Pro for more.`,
              code: 'FOLLOW_LIMIT',
            },
            { status: 429 }
          )
        }
        // 如果表不存在
        if (error.message?.includes('Could not find the table')) {
          logger.warn('trader_follows 表不存在')
          throw new ApiError('Follow feature not available yet', {
            code: ErrorCode.SERVICE_UNAVAILABLE,
            statusCode: 503,
          })
        }
        logger.error('Follow failed', { error, traderId, userId: user.id })
        return serverError('Follow failed')
      }

      logger.info('用户关注交易员', { userId: user.id, traderId, source })
      fireAndForget(invalidateFollowingCache(user.id), 'invalidate-following-cache')

      // Fire-and-forget: notify the followed trader's claimed user (if any)
      fireAndForget(
        (async () => {
          const { data: claim } = await supabase
            .from('verified_traders')
            .select('user_id')
            .eq('trader_id', traderId)
            .eq('source', source)
            .maybeSingle()
          if (claim?.user_id && claim.user_id !== user.id) {
            sendNotification(
              supabase,
              {
                user_id: claim.user_id,
                type: 'new_follower',
                title: 'New Follower',
                message: 'Someone started following your trader profile',
                link: traderProfilePath(traderId, source),
                actor_id: user.id,
                reference_id: `${source}:${traderId}`,
              },
              'Trader follow notification'
            )
          }
        })(),
        'Trader follow notification lookup'
      )

      return { following: true }
    } else {
      // 取消关注
      let deleteQuery = supabase.from('trader_follows').delete().eq('user_id', user.id)
      deleteQuery = caseInsensitiveKey
        ? deleteQuery.ilike('trader_id', traderId.trim())
        : deleteQuery.eq('trader_id', traderId)
      deleteQuery =
        sourceNames === null
          ? deleteQuery.is('source', null)
          : deleteQuery.in('source', sourceNames.forms)
      const { error } = await deleteQuery

      if (error) {
        // 如果表不存在
        if (error.message?.includes('Could not find the table')) {
          logger.warn('trader_follows 表不存在')
          throw new ApiError('Follow feature not available yet', {
            code: ErrorCode.SERVICE_UNAVAILABLE,
            statusCode: 503,
          })
        }
        logger.error('Unfollow failed', { error, traderId, userId: user.id })
        return serverError('Unfollow failed')
      }

      logger.info('用户取消关注交易员', { userId: user.id, traderId, source })
      fireAndForget(invalidateFollowingCache(user.id), 'invalidate-following-cache')
      return { following: false }
    }
  },
  {
    name: 'follow-action',
    rateLimit: 'write',
  }
)
