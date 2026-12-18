/**
 * Unread direct-message count for the signed-in user.
 * GET: { unread_messages: number }
 *
 * The top-nav badge reads this instead of counting `direct_messages` rows in
 * the browser, so it applies the same rule as GET /api/conversations
 * (see lib/inbox/unread-messages.ts).
 */

import { socialFeatureGuard } from '@/lib/features'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api/middleware'
import { ApiError } from '@/lib/api/errors'
import { countUnreadByConversation, totalUnread } from '@/lib/inbox/unread-messages'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('api:messages-unread-count')

export const dynamic = 'force-dynamic'

/** Bound on rows read from conversations the viewer has cleared. */
const MAX_CLEARED_CONVERSATION_ROWS = 1000

export const GET = withAuth(
  async ({ user, supabase }) => {
    const guard = socialFeatureGuard()
    if (guard) return guard

    // A failed read must not look like "no unread messages".
    const fail = (stage: string, message: string): never => {
      logger.error('Unread message count failed', { stage, error: message })
      throw ApiError.database('Failed to count unread messages')
    }

    const clearedResult = await supabase
      .from('conversation_members')
      .select('conversation_id, cleared_before')
      .eq('user_id', user.id)
      .not('cleared_before', 'is', null)
    if (clearedResult.error) fail('cleared markers', clearedResult.error.message)

    const markers = clearedResult.data ?? []
    const clearedIds = markers.map((marker) => marker.conversation_id)

    // Conversations that were never cleared: every unread, non-deleted
    // message counts, so the database can count them without a row limit.
    let untouchedQuery = supabase
      .from('direct_messages')
      .select('id', { count: 'exact', head: true })
      .eq('receiver_id', user.id)
      .eq('read', false)
      .is('deleted_at', null)
    if (clearedIds.length > 0) {
      untouchedQuery = untouchedQuery.not('conversation_id', 'in', `(${clearedIds.join(',')})`)
    }
    const untouchedResult = await untouchedQuery
    if (untouchedResult.error) fail('uncleared conversations', untouchedResult.error.message)
    if (typeof untouchedResult.count !== 'number') fail('uncleared conversations', 'no count')
    let unreadMessages = untouchedResult.count ?? 0

    // Cleared conversations: clearing does not mark old messages read, so
    // each row is checked against that conversation's clear point. Newest
    // first, so old cleared rows cannot crowd out messages that count.
    if (clearedIds.length > 0) {
      const clearedConversationsResult = await supabase
        .from('direct_messages')
        .select('conversation_id, created_at')
        .eq('receiver_id', user.id)
        .eq('read', false)
        .is('deleted_at', null)
        .in('conversation_id', clearedIds)
        .order('created_at', { ascending: false })
        .limit(MAX_CLEARED_CONVERSATION_ROWS)
      if (clearedConversationsResult.error) {
        fail('cleared conversations', clearedConversationsResult.error.message)
      }
      unreadMessages += totalUnread(
        countUnreadByConversation(clearedConversationsResult.data ?? [], markers)
      )
    }

    return NextResponse.json({ unread_messages: unreadMessages })
  },
  { rateLimit: 'authenticated', name: 'messages-unread-count' }
)
