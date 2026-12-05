import type { SupabaseClient } from '@supabase/supabase-js'

const mockLoggerError = jest.fn()
jest.mock('@/lib/logger', () => ({
  logger: { error: (...a: unknown[]) => mockLoggerError(...a), info: jest.fn(), warn: jest.fn() },
}))
jest.mock('@/lib/utils/logger', () => ({ fireAndForget: jest.fn() }))

import { createNotificationDeduped } from '../notifications'
import {
  NOTIFICATION_PREFERENCE_FIELDS,
  NOTIFICATION_TYPE_PREFERENCE_FIELD,
} from '@/lib/profile/notification-preferences'
import { PERSISTED_NOTIFICATION_TYPES } from '@/lib/types/notification'

const USER_ID = '11111111-1111-4111-8111-111111111111'

/**
 * A client whose `user_profiles` read resolves to `profile`, and whose
 * `notifications` table records inserts. No dedup row ever exists.
 */
function client(profile: { data: unknown; error: unknown }) {
  const insert = jest.fn().mockResolvedValue({ error: null })
  const profileSelect = jest.fn()
  const from = jest.fn((table: string) => {
    if (table === 'user_profiles') {
      return {
        select: (columns: string) => {
          profileSelect(columns)
          return { eq: () => ({ maybeSingle: async () => profile }) }
        },
      }
    }
    if (table === 'notifications') return { insert }
    throw new Error(`unexpected table ${table}`)
  })
  return { supabase: { from } as unknown as SupabaseClient, insert, profileSelect }
}

function like() {
  return { user_id: USER_ID, type: 'like' as const, title: 't', message: 'm' }
}

describe('createNotificationDeduped honours recipient preferences', () => {
  beforeEach(() => mockLoggerError.mockClear())

  it('skips the insert when the recipient switched the type off', async () => {
    const { supabase, insert, profileSelect } = client({
      data: { notify_like: false },
      error: null,
    })
    await createNotificationDeduped(supabase, like())
    expect(profileSelect).toHaveBeenCalledWith('notify_like')
    expect(insert).not.toHaveBeenCalled()
  })

  it('delivers when the switch is on', async () => {
    const { supabase, insert } = client({ data: { notify_like: true }, error: null })
    await createNotificationDeduped(supabase, like())
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it('treats an unset switch (null) and a missing profile as enabled', async () => {
    const unset = client({ data: { notify_like: null }, error: null })
    await createNotificationDeduped(unset.supabase, like())
    expect(unset.insert).toHaveBeenCalledTimes(1)

    const missing = client({ data: null, error: null })
    await createNotificationDeduped(missing.supabase, like())
    expect(missing.insert).toHaveBeenCalledTimes(1)
  })

  it('delivers and logs when the preference read fails', async () => {
    const { supabase, insert } = client({ data: null, error: { message: 'boom' } })
    await createNotificationDeduped(supabase, like())
    expect(insert).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).toHaveBeenCalledTimes(1)
  })

  it('never reads preferences for a type no switch governs', async () => {
    const { supabase, insert, profileSelect } = client({
      data: { notify_like: false },
      error: null,
    })
    await createNotificationDeduped(supabase, {
      user_id: USER_ID,
      type: 'system',
      title: 't',
      message: 'm',
    })
    expect(profileSelect).not.toHaveBeenCalled()
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it('maps each social type to the switch shown in settings', () => {
    expect(NOTIFICATION_TYPE_PREFERENCE_FIELD).toEqual({
      follow: 'notify_follow',
      new_follower: 'notify_follow',
      like: 'notify_like',
      reaction: 'notify_like',
      comment: 'notify_comment',
      post_reply: 'notify_comment',
      mention: 'notify_mention',
      message: 'notify_message',
    })
    for (const [type, field] of Object.entries(NOTIFICATION_TYPE_PREFERENCE_FIELD)) {
      expect(PERSISTED_NOTIFICATION_TYPES).toContain(type)
      expect(NOTIFICATION_PREFERENCE_FIELDS).toContain(field)
    }
  })
})
