/**
 * /api/follow route tests
 *
 * Tests authentication, input validation, follow/unfollow actions,
 * and error handling for the follow API.
 */

// --- Mocks ---

jest.mock('next/server', () => {
  class MockNextResponse {
    _body: unknown
    status: number
    headers: Map<string, string>
    cookies: { get: jest.Mock }
    constructor(body?: unknown, init: { status?: number } = {}) {
      this._body = body
      this.status = init.status || 200
      this.headers = new Map()
      this.cookies = { get: jest.fn() }
    }
    async json() {
      return this._body
    }
    static json(data: unknown, init?: { status?: number }) {
      return new MockNextResponse(data, init)
    }
  }

  class MockNextRequest {
    url: string
    nextUrl: URL
    headers: Map<string, string>
    method: string
    cookies: { get: jest.Mock }
    _body: unknown
    constructor(
      url: string,
      opts?: { headers?: Record<string, string>; method?: string; body?: unknown }
    ) {
      this.url = url
      this.nextUrl = new URL(url)
      this.headers = new Map(
        Object.entries({ 'user-agent': 'Mozilla/5.0 (Test)', ...(opts?.headers || {}) })
      )
      this.method = opts?.method || 'GET'
      this.cookies = { get: jest.fn() }
      this._body = opts?.body
    }
    async json() {
      return this._body
    }
  }

  return { NextResponse: MockNextResponse, NextRequest: MockNextRequest }
})

const mockGetAuthUser = jest.fn()
const mockGetSupabaseAdmin = jest.fn()
let mockSupabaseResult: { data: unknown; error: unknown } = { data: null, error: null }

jest.mock('@/lib/supabase/server', () => ({
  getAuthUser: (...args: unknown[]) => mockGetAuthUser(...args),
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))

jest.mock('@/lib/utils/rate-limit', () => ({
  checkRateLimit: jest.fn().mockResolvedValue({ response: null, meta: null }),
  checkRateLimitFull: jest.fn().mockResolvedValue({ response: null, meta: null }),
  addRateLimitHeaders: jest.fn(),
  RateLimitPresets: { read: {}, write: {}, authenticated: {}, public: {}, sensitive: {} },
}))

jest.mock('@/lib/utils/logger', () => {
  const inst = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  return {
    createLogger: jest.fn(() => inst),
    fireAndForget: jest.fn(),
  }
})

jest.mock('@/lib/utils/csrf', () => ({
  validateCsrfToken: jest.fn().mockReturnValue(true),
  CSRF_COOKIE_NAME: 'csrf',
  CSRF_HEADER_NAME: 'x-csrf-token',
}))

jest.mock('@/lib/api/versioning', () => ({
  parseApiVersion: jest.fn().mockReturnValue({ version: 'v1', deprecated: false }),
  addVersionHeaders: jest.fn(),
  addDeprecationHeaders: jest.fn(),
}))

jest.mock('@/lib/api/correlation', () => ({
  getOrCreateCorrelationId: jest.fn().mockReturnValue('test-cid'),
  runWithCorrelationId: jest.fn((_id: string, fn: () => unknown) => fn()),
}))

jest.mock('@/app/api/following/route', () => ({
  invalidateFollowingCache: jest.fn().mockResolvedValue(undefined),
}))

// Registry slug → public name. Sources not listed keep one spelling.
const mockPublicNames: Record<string, string> = { gate_futures: 'gateio' }
jest.mock('@/lib/sources/public-source-name', () => ({
  resolveSourceNameForms: jest.fn(async (_supabase: unknown, source: string) => {
    const publicName = mockPublicNames[source] ?? source
    const registry = Object.keys(mockPublicNames).filter((k) => mockPublicNames[k] === publicName)
    return { publicName, forms: [...new Set([publicName, ...registry, source])] }
  }),
}))

import { NextRequest } from 'next/server'
import { GET, POST } from '../route'

describe('/api/follow', () => {
  const mockUser = { id: 'user-123', email: 'test@example.com' }

  function createMockSupabase(
    result: { data: unknown; error: unknown } = { data: null, error: null }
  ) {
    const handler: ProxyHandler<object> = {
      get(_target, prop) {
        if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result)
        if (prop === 'catch' || prop === 'finally') return undefined
        return jest.fn(() => new Proxy({}, handler))
      },
    }
    return { from: jest.fn(() => new Proxy({}, handler)) }
  }

  function createStatefulUnfollowSupabase(
    rows: Array<{ user_id: string; trader_id: string; source: string | null }>
  ) {
    const from = jest.fn(() => {
      let deleting = false
      const filters: Array<{ kind: 'eq' | 'is' | 'in' | 'ilike'; field: string; value: unknown }> =
        []
      const chain = {
        delete: jest.fn(() => {
          deleting = true
          return chain
        }),
        in: jest.fn((field: string, value: unknown) => {
          filters.push({ kind: 'in', field, value })
          return chain
        }),
        eq: jest.fn((field: string, value: unknown) => {
          filters.push({ kind: 'eq', field, value })
          return chain
        }),
        is: jest.fn((field: string, value: unknown) => {
          filters.push({ kind: 'is', field, value })
          return chain
        }),
        ilike: jest.fn((field: string, value: unknown) => {
          filters.push({ kind: 'ilike', field, value })
          return chain
        }),
        then: (resolve: (value: { data: null; error: null }) => void) => {
          if (deleting) {
            for (let index = rows.length - 1; index >= 0; index--) {
              const row = rows[index] as Record<string, unknown>
              const matches = filters.every(({ kind, field, value }) =>
                kind === 'is'
                  ? row[field] === null && value === null
                  : kind === 'in'
                    ? Array.isArray(value) && value.includes(row[field])
                    : kind === 'ilike'
                      ? typeof row[field] === 'string' &&
                        String(row[field]).toLowerCase() === String(value).toLowerCase()
                      : row[field] === value
              )
              if (matches) rows.splice(index, 1)
            }
          }
          resolve({ data: null, error: null })
        },
      }
      return chain
    })
    return { from }
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockGetAuthUser.mockResolvedValue(null)
    mockSupabaseResult = { data: null, error: null }
    mockGetSupabaseAdmin.mockReturnValue(createMockSupabase(mockSupabaseResult))
  })

  // --- GET: Check Follow Status ---

  describe('GET /api/follow', () => {
    it('returns 401 when not authenticated', async () => {
      mockGetAuthUser.mockResolvedValue(null)

      const req = new NextRequest('http://localhost/api/follow?traderId=t1')
      const res = await GET(req)
      const body = await res.json()

      expect(res.status).toBe(401)
      expect(body.success).toBe(false)
    })

    it('returns 400 when traderId is missing', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow')
      const res = await GET(req)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.success).toBe(false)
    })

    it('returns 400 when source is missing', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow?traderId=trader-abc')
      const res = await GET(req)

      expect(res.status).toBe(400)
    })

    it('returns following: false when not following', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow?traderId=trader-abc&source=bybit')
      const res = await GET(req)
      const body = await res.json()

      expect(res.status).toBe(200)
      // withApiMiddleware wraps result as { success: true, data: { following: false } }
      const following = body.data?.following ?? body.following
      expect(following).toBe(false)
    })

    it('returns following: true when already following', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(
        createMockSupabase({ data: [{ id: 'follow-1' }], error: null })
      )

      const req = new NextRequest('http://localhost/api/follow?traderId=trader-abc&source=bybit')
      const res = await GET(req)
      const body = await res.json()

      expect(res.status).toBe(200)
      const following = body.data?.following ?? body.following
      expect(following).toBe(true)
    })
  })

  // --- POST: Follow/Unfollow ---

  describe('POST /api/follow', () => {
    it('returns 401 when not authenticated', async () => {
      mockGetAuthUser.mockResolvedValue(null)

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'follow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(401)
      expect(body.success).toBe(false)
    })

    it('returns 400 when traderId is missing', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { action: 'follow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toBeDefined()
    })

    it('returns 400 when action is invalid', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'block' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(400)
      expect(body.error).toBeDefined()
    })

    it('successfully follows a trader', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'follow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(200)
      const followResult = body.data?.following ?? body.following
      expect(followResult).toBe(true)
    })

    it('fails closed instead of skipping the follow limit when the lookup errors', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const supabase = createMockSupabase({ data: null, error: { message: 'db down' } })
      mockGetSupabaseAdmin.mockReturnValue(supabase)

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'follow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(500)
      // Only the two limit lookups ran; no insert was attempted.
      expect(supabase.from).toHaveBeenCalledTimes(2)
    })

    it('maps the database hard-cap rejection to 429 instead of a 500', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      // Lookups pass (a concurrent request is about to fill the last slot); the
      // insert then hits the BEFORE INSERT cap trigger.
      const results = [
        { data: null, error: null, count: 99 },
        { data: { tier: 'pro' }, error: null },
        { data: null, error: { code: '23514', message: 'FOLLOW_LIMIT' } },
      ]
      let call = 0
      const from = jest.fn(() => {
        const result = results[Math.min(call++, results.length - 1)]
        const handler: ProxyHandler<object> = {
          get(_target, prop) {
            if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result)
            if (prop === 'catch' || prop === 'finally') return undefined
            return jest.fn(() => new Proxy({}, handler))
          },
        }
        return new Proxy({}, handler)
      })
      mockGetSupabaseAdmin.mockReturnValue({ from })

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'follow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(429)
      expect(body.code).toBe('FOLLOW_LIMIT')
    })

    it('successfully unfollows a trader', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'trader-abc', source: 'bybit', action: 'unfollow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(200)
      const unfollowResult = body.data?.following ?? body.following
      expect(unfollowResult).toBe(false)
    })

    it('rejects a follow or unfollow that omits the account source', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      mockGetSupabaseAdmin.mockReturnValue(createMockSupabase({ data: null, error: null }))

      for (const action of ['follow', 'unfollow'] as const) {
        const req = new NextRequest('http://localhost/api/follow', {
          method: 'POST',
          body: { traderId: 'shared-id', action },
        })
        const res = await POST(req)
        expect(res.status).toBe(400)
      }
    })

    it('unfollows only the requested source when two exchanges reuse the same trader id', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const rows = [
        { user_id: mockUser.id, trader_id: 'shared-id', source: 'bybit' },
        { user_id: mockUser.id, trader_id: 'shared-id', source: 'binance_futures' },
      ]
      mockGetSupabaseAdmin.mockReturnValue(createStatefulUnfollowSupabase(rows))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'shared-id', source: 'bybit', action: 'unfollow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(rows).toEqual([
        { user_id: mockUser.id, trader_id: 'shared-id', source: 'binance_futures' },
      ])
    })

    it('unfollow removes the edge whichever spelling of the board it was stored under', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const rows = [
        { user_id: mockUser.id, trader_id: 't1', source: 'gate_futures' },
        { user_id: mockUser.id, trader_id: 't1', source: 'gateio' },
        { user_id: mockUser.id, trader_id: 't1', source: 'bybit' },
      ]
      mockGetSupabaseAdmin.mockReturnValue(createStatefulUnfollowSupabase(rows))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 't1', source: 'gateio', action: 'unfollow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(rows).toEqual([{ user_id: mockUser.id, trader_id: 't1', source: 'bybit' }])
    })

    it('stores a follow sent with the registry slug under the public source name', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const inserted: unknown[] = []
      const handler: ProxyHandler<object> = {
        get(_target, prop) {
          if (prop === 'then')
            return (resolve: (v: unknown) => void) => resolve({ data: [], error: null, count: 0 })
          if (prop === 'catch' || prop === 'finally') return undefined
          if (prop === 'insert')
            return jest.fn((row: unknown) => {
              inserted.push(row)
              return new Proxy({}, handler)
            })
          return jest.fn(() => new Proxy({}, handler))
        },
      }
      mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => new Proxy({}, handler)) })

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 't1', source: 'gate_futures', action: 'follow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(inserted).toEqual([{ user_id: mockUser.id, trader_id: 't1', source: 'gateio' }])
    })

    it('does not add a second edge when the trader is already followed under the other spelling', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const inserted: unknown[] = []
      const handler: ProxyHandler<object> = {
        get(_target, prop) {
          if (prop === 'then')
            return (resolve: (v: unknown) => void) =>
              resolve({ data: [{ id: 'existing' }], error: null, count: 1 })
          if (prop === 'catch' || prop === 'finally') return undefined
          if (prop === 'insert')
            return jest.fn((row: unknown) => {
              inserted.push(row)
              return new Proxy({}, handler)
            })
          return jest.fn(() => new Proxy({}, handler))
        },
      }
      mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => new Proxy({}, handler)) })

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 't1', source: 'gate_futures', action: 'follow' },
      })
      const res = await POST(req)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.data?.following ?? body.following).toBe(true)
      expect(inserted).toEqual([])
    })

    const MIXED_CASE_ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'

    it('stores an EVM address follow in the spelling the source publishes', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const inserted: unknown[] = []
      const handler: ProxyHandler<object> = {
        get(_target, prop) {
          if (prop === 'then')
            return (resolve: (v: unknown) => void) => resolve({ data: [], error: null, count: 0 })
          if (prop === 'catch' || prop === 'finally') return undefined
          if (prop === 'insert')
            return jest.fn((row: unknown) => {
              inserted.push(row)
              return new Proxy({}, handler)
            })
          return jest.fn(() => new Proxy({}, handler))
        },
      }
      mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => new Proxy({}, handler)) })

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: MIXED_CASE_ADDRESS, source: 'hyperliquid', action: 'follow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(inserted).toEqual([
        {
          user_id: mockUser.id,
          trader_id: MIXED_CASE_ADDRESS,
          source: 'hyperliquid',
        },
      ])
    })

    it('unfollow removes an edge stored under another letter case of the same address', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const rows = [
        {
          user_id: mockUser.id,
          trader_id: MIXED_CASE_ADDRESS.toLowerCase(),
          source: 'hyperliquid',
        },
        { user_id: mockUser.id, trader_id: 't1', source: 'hyperliquid' },
      ]
      mockGetSupabaseAdmin.mockReturnValue(createStatefulUnfollowSupabase(rows))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: MIXED_CASE_ADDRESS, source: 'hyperliquid', action: 'unfollow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(rows).toEqual([{ user_id: mockUser.id, trader_id: 't1', source: 'hyperliquid' }])
    })

    it('uses explicit IS NULL semantics for a legacy unfollow', async () => {
      mockGetAuthUser.mockResolvedValue(mockUser)
      const rows = [
        { user_id: mockUser.id, trader_id: 'shared-id', source: null },
        { user_id: mockUser.id, trader_id: 'shared-id', source: 'bybit' },
      ]
      mockGetSupabaseAdmin.mockReturnValue(createStatefulUnfollowSupabase(rows))

      const req = new NextRequest('http://localhost/api/follow', {
        method: 'POST',
        body: { traderId: 'shared-id', source: null, action: 'unfollow' },
      })
      const res = await POST(req)

      expect(res.status).toBe(200)
      expect(rows).toEqual([{ user_id: mockUser.id, trader_id: 'shared-id', source: 'bybit' }])
    })
  })
})
