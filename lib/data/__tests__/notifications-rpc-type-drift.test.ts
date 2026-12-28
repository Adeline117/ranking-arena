import type { SupabaseClient } from '@supabase/supabase-js'

const mockRpc = jest.fn()
const mockFrom = jest.fn()
const mockLogError = jest.fn()

jest.mock('@/lib/logger', () => ({
  logger: { error: (...a: unknown[]) => mockLogError(...a), info: jest.fn(), warn: jest.fn() },
}))
jest.mock('@/lib/utils/logger', () => ({ fireAndForget: jest.fn() }))

import { getUserNotificationsWithCount } from '../notifications'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACTOR_ID = '22222222-2222-4222-8222-222222222222'

function chain(result: unknown) {
  const q: Record<string, jest.Mock> = {}
  for (const m of ['select', 'eq', 'neq', 'order', 'in']) q[m] = jest.fn(() => q)
  q.range = jest.fn().mockResolvedValue(result)
  // count query ends on neq; profile query ends on in
  return q
}

const supabase = {
  rpc: (...args: unknown[]) => mockRpc(...args),
  from: (...args: unknown[]) => mockFrom(...args),
} as unknown as SupabaseClient

describe('notification reader result-type drift (#1708)', () => {
  beforeEach(() => jest.clearAllMocks())

  it('reads the table with the same fence when the RPC reports 42804', async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { code: '42804', message: 'structure of query does not match function result type' },
    })
    const list = chain({
      data: [
        {
          id: 'n1',
          user_id: USER_ID,
          type: 'follow',
          title: 'New follower',
          message: 'm',
          link: null,
          read: false,
          actor_id: ACTOR_ID,
          reference_id: null,
          created_at: '2026-12-27T00:00:00Z',
        },
      ],
      error: null,
    })
    const profiles = { select: jest.fn(), in: jest.fn() }
    profiles.select.mockReturnValue(profiles)
    profiles.in.mockResolvedValue({
      data: [{ id: ACTOR_ID, handle: 'bob', avatar_url: 'https://a/b.png' }],
      error: null,
    })
    const count = { select: jest.fn(), eq: jest.fn(), neq: jest.fn() }
    count.select.mockReturnValue(count)
    count.eq.mockReturnValue(count)
    count.neq.mockResolvedValue({ count: 1, error: null })
    mockFrom.mockReturnValueOnce(list).mockReturnValueOnce(profiles).mockReturnValueOnce(count)

    const result = await getUserNotificationsWithCount(supabase, USER_ID, {
      limit: 20,
      offset: 40,
      unread_only: true,
    })

    expect(result.unreadCount).toBe(1)
    expect(result.notifications).toEqual([
      expect.objectContaining({
        id: 'n1',
        actor_handle: 'bob',
        actor_avatar_url: 'https://a/b.png',
      }),
    ])
    expect(mockFrom).toHaveBeenNthCalledWith(1, 'notifications')
    expect(list.eq).toHaveBeenCalledWith('user_id', USER_ID)
    expect(list.neq).toHaveBeenCalledWith('type', 'ranking_change')
    expect(list.eq).toHaveBeenCalledWith('read', false)
    expect(list.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(list.range).toHaveBeenCalledWith(40, 59)
    expect(profiles.in).toHaveBeenCalledWith('id', [ACTOR_ID])
    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining('result type drift'),
      expect.objectContaining({ code: '42804' })
    )
  })

  it('still throws other RPC errors', async () => {
    const err = { code: '42501', message: 'notification reader requires service role' }
    mockRpc.mockResolvedValue({ data: null, error: err })

    await expect(getUserNotificationsWithCount(supabase, USER_ID)).rejects.toBe(err)
    expect(mockFrom).not.toHaveBeenCalled()
  })
})
