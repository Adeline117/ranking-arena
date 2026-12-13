/**
 * Unread direct-message count for the signed-in user.
 * GET: { unread_messages: number }
 *
 * The top-nav badge reads this instead of counting `direct_messages` rows in
 * the browser, so it applies the same rule as GET /api/conversations
 * (see lib/inbox/unread-messages.ts).
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api/middleware'
import { countUnreadByConversation, totalUnread } from '@/lib/inbox/unread-messages'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('api:messages-unread-count')

export const dynamic = 'force-dynamic'

/** The badge caps its display far below this; the bound keeps the read small. */
const MAX_UNREAD_ROWS = 1000

export const GET = withAuth(
  async ({ user, supabase }) => {
    const [unreadResult, clearedResult] = await Promise.all([
      supabase
        .from('direct_messages')
        .select('conversation_id, created_at')
        .eq('receiver_id', user.id)
        .eq('read', false)
        .is('deleted_at', null)
        .limit(MAX_UNREAD_ROWS),
      supabase
        .from('conversation_members')
        .select('conversation_id, cleared_before')
        .eq('user_id', user.id)
        .not('cleared_before', 'is', null),
    ])

    if (unreadResult.error || clearedResult.error) {
      // A failed read must not look like "no unread messages".
      logger.error('Unread message count failed', {
        unread: unreadResult.error?.message,
        cleared: clearedResult.error?.message,
      })
      return NextResponse.json({ error: 'Failed to count unread messages' }, { status: 500 })
    }

    const counts = countUnreadByConversation(unreadResult.data ?? [], clearedResult.data ?? [])
    return NextResponse.json({ unread_messages: totalUnread(counts) })
  },
  { rateLimit: 'authenticated', name: 'messages-unread-count' }
)
