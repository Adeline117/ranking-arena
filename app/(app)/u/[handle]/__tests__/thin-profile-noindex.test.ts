jest.mock('../UserProfileClient', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/(app)/trader/[handle]/TraderProfileClient', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/lib/supabase/read-replica', () => ({ getReadReplica: jest.fn() }))
jest.mock('@/lib/data/trader/public-profile-ranking', () => ({
  fetchPublicProfileRankingRows: jest.fn().mockResolvedValue({ rows: [] }),
}))
const mockLogError = jest.fn()
jest.mock('@/lib/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLogError(...args),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}))

type Result = { data: unknown; error: unknown }
let profileRow: Record<string, unknown> | null = null
let postsResult: Result = { data: [], error: null }
const mockFrom = jest.fn()

function chain(result: Result) {
  const builder: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'is', 'limit']) builder[m] = jest.fn(() => builder)
  builder.maybeSingle = jest.fn(() => Promise.resolve(result))
  builder.then = (resolve: (v: Result) => unknown) => Promise.resolve(result).then(resolve)
  return builder
}

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      mockFrom(table)
      return table === 'user_profiles'
        ? chain({ data: profileRow, error: null })
        : chain(postsResult)
    },
  }),
}))

import { generateMetadata } from '../page'

const base = {
  id: 'u1',
  handle: 'someone',
  avatar_url: null,
  bio: null,
  follower_count: 0,
  verified_trader_source: null,
  verified_trader_id: null,
  deleted_at: null,
  banned_at: null,
  is_banned: false,
  ban_expires_at: null,
}

async function metadata() {
  return generateMetadata({ params: Promise.resolve({ handle: 'someone' }) })
}

describe('user profile metadata for empty profiles', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    postsResult = { data: [], error: null }
  })

  it('marks an empty profile noindex but keeps links followed', async () => {
    profileRow = { ...base }
    const meta = await metadata()
    expect(meta.robots).toEqual({ index: false, follow: true })
    expect(mockFrom).toHaveBeenCalledWith('posts')
  })

  it('keeps a profile with a public post indexable', async () => {
    profileRow = { ...base }
    postsResult = { data: [{ id: 'p1' }], error: null }
    expect((await metadata()).robots).toBeUndefined()
  })

  it.each([
    ['a bio', { bio: 'Swing trader' }],
    ['followers', { follower_count: 2 }],
    ['a claimed trader', { verified_trader_source: 'bybit', verified_trader_id: '123' }],
  ])('keeps a profile with %s indexable without a post lookup', async (_label, extra) => {
    profileRow = { ...base, ...extra }
    expect((await metadata()).robots).toBeUndefined()
    expect(mockFrom).not.toHaveBeenCalledWith('posts')
  })

  it('logs a failed post lookup and does not conclude the profile is empty', async () => {
    profileRow = { ...base }
    postsResult = { data: null, error: { message: 'posts unavailable' } }
    expect((await metadata()).robots).toBeUndefined()
    expect(mockLogError).toHaveBeenCalledWith('[profile] public post lookup failed', {
      error: 'posts unavailable',
    })
  })
})
