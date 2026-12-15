/**
 * Community Moderation API
 * POST /api/admin/moderate
 *
 * Actions: delete_post, delete_comment, ban_user
 */

import { NextRequest } from 'next/server'
import { withAdminAuth } from '@/lib/api/with-admin-auth'
import { success as apiSuccess } from '@/lib/api/response'
import { ApiError } from '@/lib/api/errors'
import {
  CommentMutationRolloutError,
  moderateCommentWithRollout,
} from '@/lib/data/comment-mutation-rollout'
import { createLogger } from '@/lib/utils/logger'
import { recordAdminLog } from '@/lib/admin/audit-log'
import { isBanned } from '@/lib/moderation/ban-state'

const logger = createLogger('api:admin-moderate')

export const dynamic = 'force-dynamic'

type ModerationAction = 'delete_post' | 'delete_comment' | 'ban_user'

const VALID_ACTIONS: ModerationAction[] = ['delete_post', 'delete_comment', 'ban_user']

export async function POST(req: NextRequest) {
  const handler = withAdminAuth(
    async ({ admin, supabase }) => {
      let body: { action: ModerationAction; targetId: string; reason?: string }
      try {
        body = await req.json()
      } catch {
        throw ApiError.validation('Invalid JSON in request body')
      }
      const { action, targetId, reason } = body

      if (!action || !VALID_ACTIONS.includes(action)) {
        throw ApiError.validation(`Invalid action. Must be one of: ${VALID_ACTIONS.join(', ')}`)
      }

      if (!targetId) {
        throw ApiError.validation('targetId is required')
      }

      switch (action) {
        case 'delete_post': {
          const { error } = await supabase.from('posts').delete().eq('id', targetId)

          if (error) {
            logger.error('Error deleting post', { error, postId: targetId })
            throw ApiError.database('Database operation failed')
          }

          // Log the action
          await recordAdminLog(supabase, {
            admin_id: admin.id,
            action: 'delete_post',
            target_type: 'post',
            target_id: targetId,
            details: { reason: reason || null },
          })

          logger.info('Post deleted', { postId: targetId, adminId: admin.id, reason })
          return apiSuccess({ message: 'Post deleted successfully' })
        }

        case 'delete_comment': {
          try {
            await moderateCommentWithRollout(supabase, {
              commentId: targetId,
              actorId: admin.id,
              action: 'hard_delete',
              reason: reason || null,
            })
          } catch (error) {
            if (error instanceof CommentMutationRolloutError && error.kind === 'not_found') {
              throw ApiError.notFound('Comment not found')
            }
            logger.error('Error deleting comment', {
              commentId: targetId,
              ...(error instanceof CommentMutationRolloutError
                ? { kind: error.kind, code: error.databaseCode, stage: error.stage }
                : {}),
            })
            throw ApiError.database('Database operation failed')
          }

          await recordAdminLog(supabase, {
            admin_id: admin.id,
            action: 'delete_comment',
            target_type: 'comment',
            target_id: targetId,
            details: { reason: reason || null },
          })

          logger.info('Comment deleted', { commentId: targetId, adminId: admin.id, reason })
          return apiSuccess({ message: 'Comment deleted successfully' })
        }

        case 'ban_user': {
          // Check user exists and is not already banned
          const { data: targetUser, error: userError } = await supabase
            .from('user_profiles')
            .select('id, handle, banned_at, is_banned, ban_expires_at')
            .eq('id', targetId)
            .maybeSingle()

          if (userError || !targetUser) {
            throw ApiError.notFound('User not found')
          }

          if (isBanned(targetUser)) {
            throw ApiError.validation('User is already banned')
          }

          if (targetId === admin.id) {
            throw ApiError.validation('Cannot ban yourself')
          }

          const { error: banError } = await supabase
            .from('user_profiles')
            .update({
              banned_at: new Date().toISOString(),
              banned_reason: reason || null,
              banned_by: admin.id,
              // Permanent: clear any expiry left by an earlier temporary ban, or
              // the worker's expiry job would lift this ban.
              ban_expires_at: null,
            })
            .eq('id', targetId)

          if (banError) {
            logger.error('Error banning user', { error: banError, userId: targetId })
            throw ApiError.database(banError.message)
          }

          await recordAdminLog(supabase, {
            admin_id: admin.id,
            action: 'ban_user',
            target_type: 'user',
            target_id: targetId,
            details: { reason: reason || null, handle: targetUser.handle },
          })

          logger.info('User banned via moderate', { userId: targetId, adminId: admin.id, reason })
          return apiSuccess({ message: 'User banned successfully' })
        }

        default:
          throw ApiError.validation('Unknown action')
      }
    },
    { name: 'admin-moderate' }
  )

  return handler(req)
}
