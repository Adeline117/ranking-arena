import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/lib/api/middleware'
import { socialFeatureGuard } from '@/lib/features'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { createLogger } from '@/lib/utils/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const log = createLogger('api:group-bans')
const LIST_LIMIT = 200
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }
const LOAD_FAILED = 'Failed to load group bans'

const UuidSchema = z.string().uuid()

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS })
}

function readGroupId(requestUrl: string): string | null {
  try {
    const parts = new URL(requestUrl).pathname.split('/')
    const parsed = UuidSchema.safeParse(parts[parts.indexOf('groups') + 1])
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

// Lists who is banned from a group, for that group's owner and admins only.
// group_bans is read with service authority, so the viewer's role in this
// group is verified first and nothing about bans is read before that passes.
export const GET = withAuth(
  async ({ user, request }) => {
    const guard = socialFeatureGuard()
    if (guard) return guard

    const groupId = readGroupId(request.url)
    if (!groupId) return json({ error: 'Invalid group ID' }, 400)

    const admin = getSupabaseAdmin()

    const { data: group, error: groupError } = await admin
      .from('groups')
      .select('id, dissolved_at')
      .eq('id', groupId)
      .maybeSingle()
    if (groupError) {
      log.error('Group bans group lookup failed', { groupId, code: groupError.code })
      return json({ error: LOAD_FAILED }, 500)
    }
    if (!group) return json({ error: 'Group not found' }, 404)
    if (group.dissolved_at) return json({ error: 'Group has been dissolved' }, 409)

    const { data: membership, error: membershipError } = await admin
      .from('group_members')
      .select('role')
      .eq('group_id', groupId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (membershipError) {
      log.error('Group bans membership lookup failed', { groupId, code: membershipError.code })
      return json({ error: LOAD_FAILED }, 500)
    }
    if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) {
      return json({ error: 'Permission denied' }, 403)
    }

    const { data: banRows, error: bansError } = await admin
      .from('group_bans')
      .select('user_id, reason, created_at')
      .eq('group_id', groupId)
      .order('created_at', { ascending: false })
      .order('user_id', { ascending: true })
      .limit(LIST_LIMIT)
    if (bansError) {
      log.error('Group bans list query failed', { groupId, code: bansError.code })
      return json({ error: LOAD_FAILED }, 500)
    }

    const rows = banRows ?? []
    const profileById = new Map<string, { handle: string | null; avatar_url: string | null }>()
    if (rows.length > 0) {
      // Two queries, not a PostgREST embed: group_bans has no declared
      // relationship to user_profiles for an embed to resolve.
      const { data: profiles, error: profilesError } = await admin
        .from('user_profiles')
        .select('id, handle, avatar_url')
        .in(
          'id',
          rows.map((row) => row.user_id)
        )
      if (profilesError) {
        log.error('Group bans profile lookup failed', { groupId, code: profilesError.code })
        return json({ error: LOAD_FAILED }, 500)
      }
      for (const profile of profiles ?? []) {
        profileById.set(profile.id, {
          handle: profile.handle ?? null,
          avatar_url: profile.avatar_url ?? null,
        })
      }
    }

    return json({
      bans: rows.map((row) => ({
        user_id: row.user_id,
        handle: profileById.get(row.user_id)?.handle ?? null,
        avatar_url: profileById.get(row.user_id)?.avatar_url ?? null,
        reason: row.reason,
        created_at: row.created_at,
      })),
    })
  },
  { name: 'group-bans-list', rateLimit: 'read' }
)
