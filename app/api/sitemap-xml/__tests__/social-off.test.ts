/**
 * Launch scope (#1594): with the social flag off, /hot, /groups, post pages
 * and group pages answer 404, so the sitemap must not offer them to crawlers.
 */

const mockCreateClient = jest.fn()
const mockFrom = jest.fn()
const mockReadCounts = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => mockCreateClient(...args),
}))
jest.mock('@/lib/rankings/published-source-counts', () => ({
  readPublishedActiveRankCounts: (...args: unknown[]) => mockReadCounts(...args),
}))
jest.mock('@/lib/features', () => ({ features: { social: false } }))

jest.mock('next/server', () => {
  class MockNextResponse {
    readonly body: unknown
    readonly status: number
    readonly headers: Headers

    constructor(body: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
      this.body = body
      this.status = init.status ?? 200
      this.headers = new Headers(init.headers)
    }

    async text() {
      return typeof this.body === 'string' ? this.body : JSON.stringify(this.body)
    }
  }

  return { NextResponse: MockNextResponse }
})

import { GET } from '../route'

type QueryResult = { data: unknown[] | null; error: { message: string } | null }

function query(result: QueryResult) {
  const methods: Record<string, jest.Mock> = {}
  const chain: Record<string, jest.Mock> = new Proxy(methods, {
    get(target, property) {
      if (property === 'then') {
        return (resolve: (value: QueryResult) => unknown) => Promise.resolve(result).then(resolve)
      }
      const key = String(property)
      target[key] ??= jest.fn(() => chain)
      return target[key]
    },
  })
  return chain
}

function request(path: string) {
  return { nextUrl: new URL(path) } as never
}

describe('sitemap with social features off', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCreateClient.mockReturnValue({ from: mockFrom })
    mockReadCounts.mockResolvedValue(null)
  })

  it('leaves /hot and /groups out of the static shard', async () => {
    mockFrom.mockImplementation(() => query({ data: [], error: null }))

    const xml = await (await GET(request('http://localhost/api/sitemap-xml?shard=0'))).text()

    expect(xml).toContain('<loc>https://www.arenafi.org/market</loc>')
    expect(xml).not.toContain('/hot<')
    expect(xml).not.toContain('/groups<')
  })

  it('emits no post or group URL and does not read either table', async () => {
    const profile = {
      id: 'u1',
      handle: 'alice',
      updated_at: null,
      deleted_at: null,
      banned_at: null,
      is_banned: false,
      ban_expires_at: null,
      bio: 'Swing trader',
      follower_count: 0,
      verified_trader_id: null,
    }
    let profilePages = 0
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'posts') return query({ data: [{ id: 'p1', author_id: 'u1' }], error: null })
      if (relation === 'groups') return query({ data: [{ id: 'g1' }], error: null })
      if (relation === 'user_profiles') {
        profilePages += 1
        return query({ data: profilePages === 1 ? [profile] : [], error: null })
      }
      return query({ data: [], error: null })
    })

    const xml = await (await GET(request('http://localhost/api/sitemap-xml?shard=999'))).text()

    expect(xml).not.toContain('/post/')
    expect(xml).not.toContain('/groups/')
    expect(xml).toContain('/u/alice<')
    const relations = mockFrom.mock.calls.map(([relation]) => relation)
    expect(relations).not.toContain('posts')
    expect(relations).not.toContain('groups')
  })
})
