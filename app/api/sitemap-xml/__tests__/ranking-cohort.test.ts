const mockCreateClient = jest.fn()
const mockFrom = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => mockCreateClient(...args),
}))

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

    static json(body: unknown, init?: { status?: number; headers?: HeadersInit }) {
      return new MockNextResponse(body, init)
    }
  }

  return { NextResponse: MockNextResponse }
})

import { GET } from '../route'

type QueryResult = {
  data: unknown[] | null
  error: { message: string } | null
  count?: number | null
}

type QueryMock = Record<string, jest.Mock> & PromiseLike<QueryResult>

function query(result: QueryResult): QueryMock {
  const methods: Record<string, jest.Mock> = {}
  const chain = new Proxy(methods, {
    get(target, property) {
      if (property === 'then') {
        return (resolve: (value: QueryResult) => unknown) => Promise.resolve(result).then(resolve)
      }
      const key = String(property)
      target[key] ??= jest.fn(() => chain)
      return target[key]
    },
  })
  return chain as unknown as QueryMock
}

function publicRankedRow(overrides: Record<string, unknown> = {}) {
  return {
    handle: 'Top Trader',
    source_trader_id: 'trader-1',
    source: 'binance_futures',
    rank: 1,
    computed_at: '2026-08-16T12:00:00.000Z',
    ...overrides,
  }
}

function request(path: string) {
  return { nextUrl: new URL(path) } as never
}

describe('XML trader sitemap public ranking cohort', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCreateClient.mockReturnValue({ from: mockFrom })
  })

  it('filters and orders the public cohort before querying a fixed shard range', async () => {
    const rankingQuery = query({
      data: [
        publicRankedRow(),
        publicRankedRow({ source: 'okx_futures', source_trader_id: 'trader-2' }),
      ],
      error: null,
    })
    // lastmod comes from the source watermark, never computed_at (2026-08-16).
    const watermarkQuery = query({
      data: [{ source: 'binance_futures', source_as_of: '2026-08-01T00:00:00.000Z' }],
      error: null,
    })
    const endQuery = query({ data: [], error: null })
    let rankingPages = 0
    mockFrom.mockImplementation((relation: string) =>
      relation === 'leaderboard_source_freshness'
        ? watermarkQuery
        : rankingPages++ === 0
          ? rankingQuery
          : endQuery
    )

    const response = await GET(request('http://localhost/api/sitemap-xml?shard=2'))
    const xml = await response.text()
    expect(xml).toContain('<lastmod>2026-08-01T00:00:00.000Z</lastmod>')
    expect(xml).not.toContain('2026-08-16T12:00:00.000Z')
    expect(xml.match(/<lastmod>/g)).toHaveLength(1)

    expect(response.status).toBe(200)
    expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
    expect(mockFrom).not.toHaveBeenCalledWith('leaderboard_ranks')
    expect(rankingQuery.eq).toHaveBeenCalledWith('season_id', '90D')
    expect(rankingQuery.not).toHaveBeenCalledWith('rank', 'is', null)
    expect(rankingQuery.order.mock.calls).toEqual([
      ['rank', { ascending: true, nullsFirst: false }],
      ['source', { ascending: true, nullsFirst: false }],
      ['source_trader_id', { ascending: true, nullsFirst: false }],
    ])
    expect(rankingQuery.range).toHaveBeenCalledWith(5000, 9999)
    // The short page is followed by one continuation that returns nothing.
    expect(endQuery.range).toHaveBeenCalledWith(5002, 9999)
    // 'Top Trader' 含空格，不是可读的 ASCII 段：与页面 canonical 一样落到交易所内 id。
    expect(xml).toContain('https://www.arenafi.org/trader/trader-1?platform=binance_futures')
  })

  it('pages past the PostgREST row cap so a shard lists all of its traders', async () => {
    // Production PostgREST returns at most 1000 rows per request; a single
    // 5000-row range used to leave ranks 1001-5000 out of every shard.
    const ROW_CAP = 1000
    const ranges: Array<[number, number]> = []
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'leaderboard_source_freshness') return query({ data: [], error: null })
      const methods: Record<string, jest.Mock> = {}
      let window: [number, number] = [0, -1]
      const chain: QueryMock = new Proxy(methods, {
        get(target, property) {
          if (property === 'then') {
            const [from, to] = window
            const rows = Array.from(
              { length: Math.max(0, Math.min(to, 4999) - from + 1) },
              (_, k) => publicRankedRow({ source_trader_id: `t${from + k}`, rank: from + k + 1 })
            ).slice(0, ROW_CAP)
            return (resolve: (value: QueryResult) => unknown) =>
              Promise.resolve({ data: rows, error: null }).then(resolve)
          }
          const key = String(property)
          target[key] ??= jest.fn((...args: unknown[]) => {
            if (key === 'range') {
              window = [args[0] as number, args[1] as number]
              ranges.push(window)
            }
            return chain
          })
          return target[key]
        },
      }) as unknown as QueryMock
      return chain
    })

    const response = await GET(request('http://localhost/api/sitemap-xml?shard=1'))
    const xml = await response.text()

    expect(xml.match(/<loc>/g)).toHaveLength(5000)
    expect(xml).toContain('/trader/t0?platform=binance_futures')
    expect(xml).toContain('/trader/t4999?platform=binance_futures')
    expect(ranges).toEqual([
      [0, 4999],
      [1000, 4999],
      [2000, 4999],
      [3000, 4999],
      [4000, 4999],
    ])
  })

  it('lists no trader when a later page of the shard fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    let rankingPages = 0
    mockFrom.mockImplementation(() =>
      rankingPages++ === 0
        ? query({ data: [publicRankedRow()], error: null })
        : query({ data: null, error: { message: 'statement timeout' } })
    )

    try {
      const response = await GET(request('http://localhost/api/sitemap-xml?shard=1'))
      const xml = await response.text()

      expect(response.status).toBe(200)
      expect(xml).not.toContain('/trader/')
      expect(consoleError).toHaveBeenCalledWith(
        '[sitemap] public ranked cohort query failed:',
        'statement timeout'
      )
    } finally {
      consoleError.mockRestore()
    }
  })

  it('uses the same public cohort for the shard-count authority', async () => {
    const countQuery = query({ data: null, count: 5001, error: null })
    mockFrom.mockReturnValue(countQuery)

    const response = await GET(request('http://localhost/api/sitemap-xml'))
    const xml = await response.text()

    expect(response.status).toBe(200)
    expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
    expect(mockFrom).not.toHaveBeenCalledWith('leaderboard_ranks')
    expect(countQuery.select).toHaveBeenCalledWith('id', { count: 'exact', head: true })
    expect(countQuery.eq).toHaveBeenCalledWith('season_id', '90D')
    expect(countQuery.not).toHaveBeenCalledWith('rank', 'is', null)
    expect(xml).toContain('sitemap-xml?shard=2')
    expect(xml).not.toContain('sitemap-xml?shard=3')
  })

  it('does not invent a trader shard when the public cohort count is unavailable', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockFrom.mockReturnValue(
      query({ data: null, count: null, error: { message: 'view unavailable' } })
    )

    try {
      const response = await GET(request('http://localhost/api/sitemap-xml'))
      const xml = await response.text()

      expect(response.status).toBe(200)
      expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
      expect(xml).toContain('sitemap-xml?shard=0')
      expect(xml).toContain('sitemap-xml?shard=999')
      expect(xml).not.toContain('sitemap-xml?shard=1</loc>')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('does not emit a partial finite shard when a view row is malformed', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockFrom.mockReturnValue(query({ data: [publicRankedRow({ source: null })], error: null }))

    try {
      const response = await GET(request('http://localhost/api/sitemap-xml?shard=1'))
      const xml = await response.text()

      expect(response.status).toBe(200)
      expect(xml).not.toContain('/trader/')
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('XML stateful sitemap shard (posts, groups, profiles)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCreateClient.mockReturnValue({ from: mockFrom })
  })

  it('pages user profiles past the PostgREST row cap in a stable id order', async () => {
    const TOTAL = 1500
    const ROW_CAP = 1000
    const profileQueries: QueryMock[] = []
    mockFrom.mockImplementation((relation: string) => {
      if (relation !== 'user_profiles') return query({ data: [], error: null })
      const methods: Record<string, jest.Mock> = {}
      let from = 0
      const chain: QueryMock = new Proxy(methods, {
        get(target, property) {
          if (property === 'then') {
            const rows = Array.from(
              { length: Math.max(0, Math.min(TOTAL - from, ROW_CAP)) },
              (_, k) => ({
                id: `u${String(from + k).padStart(5, '0')}`,
                handle: `user${from + k}`,
                updated_at: null,
                deleted_at: null,
                banned_at: null,
                is_banned: false,
                ban_expires_at: null,
                bio: 'trader',
                follower_count: 0,
                verified_trader_id: null,
              })
            )
            return (resolve: (value: QueryResult) => unknown) =>
              Promise.resolve({ data: rows, error: null }).then(resolve)
          }
          const key = String(property)
          target[key] ??= jest.fn((...args: unknown[]) => {
            if (key === 'range') from = args[0] as number
            return chain
          })
          return target[key]
        },
      }) as unknown as QueryMock
      profileQueries.push(chain)
      return chain
    })

    const response = await GET(request('http://localhost/api/sitemap-xml?shard=999'))
    const xml = await response.text()

    expect(xml.match(/\/u\/user/g)).toHaveLength(TOTAL)
    expect(xml).toContain('/u/user1499<')
    expect(profileQueries.map((q) => q.range.mock.calls[0])).toEqual([
      [0, 5999],
      [1000, 5999],
      [1500, 5999],
    ])
    for (const q of profileQueries) {
      expect(q.order).toHaveBeenCalledWith('id', { ascending: true })
    }
  })

  it('lists only profiles with a bio, followers, a claimed trader or a listed post', async () => {
    const base = {
      updated_at: null,
      deleted_at: null,
      banned_at: null,
      is_banned: false,
      ban_expires_at: null,
      bio: null,
      follower_count: 0,
      verified_trader_id: null,
    }
    const profiles = [
      { ...base, id: 'a', handle: 'empty' },
      { ...base, id: 'b', handle: 'blankbio', bio: '   ' },
      { ...base, id: 'c', handle: 'hasbio', bio: 'Swing trader' },
      { ...base, id: 'd', handle: 'followed', follower_count: 3 },
      { ...base, id: 'e', handle: 'claimed', verified_trader_id: '123' },
      { ...base, id: 'f', handle: 'poster' },
    ]
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'posts') {
        return query({
          data: [{ id: 'p1', updated_at: '2026-11-01T00:00:00Z', author_id: 'f' }],
          error: null,
        })
      }
      if (relation === 'user_profiles') {
        let call = 0
        const methods: Record<string, jest.Mock> = {}
        const chain: QueryMock = new Proxy(methods, {
          get(target, property) {
            if (property === 'then') {
              // First page returns every candidate, second ends the paging loop;
              // the author lookup (`.in`) gets the same list and keeps 'f' active.
              const rows = methods.in || call++ === 0 ? profiles : []
              return (resolve: (value: QueryResult) => unknown) =>
                Promise.resolve({ data: rows, error: null }).then(resolve)
            }
            const key = String(property)
            target[key] ??= jest.fn(() => chain)
            return target[key]
          },
        }) as unknown as QueryMock
        return chain
      }
      return query({ data: [], error: null })
    })

    const response = await GET(request('http://localhost/api/sitemap-xml?shard=999'))
    const xml = await response.text()

    expect(xml).toContain('/post/p1<')
    for (const handle of ['hasbio', 'followed', 'claimed', 'poster']) {
      expect(xml).toContain(`/u/${handle}<`)
    }
    expect(xml).not.toContain('/u/empty<')
    expect(xml).not.toContain('/u/blankbio<')
  })

  it('logs a failed candidate query instead of silently listing nothing', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockFrom.mockImplementation((relation: string) =>
      relation === 'groups'
        ? query({ data: null, error: { message: 'groups unavailable' } })
        : query({ data: [], error: null })
    )

    try {
      const response = await GET(request('http://localhost/api/sitemap-xml?shard=999'))

      expect(response.status).toBe(200)
      expect(consoleError).toHaveBeenCalledWith(
        '[sitemap] groups query failed:',
        'groups unavailable'
      )
      expect(consoleError).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })
})
