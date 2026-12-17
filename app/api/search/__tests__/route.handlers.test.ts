/**
 * Behaviour of the search route outside the cache-hit path: trending, hot,
 * click tracking, exchange and stats queries, and the Meilisearch fallback.
 * Dependencies are mocked at module level so each branch is driven directly.
 */
jest.mock('next/server', () => {
  class MockNextResponse {
    _body: unknown
    status: number
    constructor(body?: unknown, init: { status?: number } = {}) {
      this._body = body
      this.status = init.status || 200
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
    constructor(url: string) {
      this.url = url
      this.nextUrl = new URL(url)
    }
  }
  return { NextResponse: MockNextResponse, NextRequest: MockNextRequest }
})

const mockCacheGet = jest.fn()
const mockCacheSet = jest.fn()
jest.mock('@/lib/cache', () => ({
  get: (...args: unknown[]) => mockCacheGet(...args),
  set: (...args: unknown[]) => mockCacheSet(...args),
  getOrSetWithLock: (_key: string, factory: () => Promise<unknown>) => factory(),
}))

const mockSearchTraders = jest.fn()
const mockGetSuggestions = jest.fn()
const mockGetLeaderboard = jest.fn()
jest.mock('@/lib/data/unified', () => ({
  searchTraders: (...args: unknown[]) => mockSearchTraders(...args),
  getSearchSuggestions: (...args: unknown[]) => mockGetSuggestions(...args),
  getLeaderboard: (...args: unknown[]) => mockGetLeaderboard(...args),
}))

const mockMaterialize = jest.fn()
const mockNominateByName = jest.fn()
jest.mock('@/lib/data/trader/queries', () => ({
  materializePublicSearchTraders: (...args: unknown[]) => mockMaterialize(...args),
  nominatePublicCohortByName: (...args: unknown[]) => mockNominateByName(...args),
}))

const mockMeiliAvailable = jest.fn()
const mockMeiliSearch = jest.fn()
jest.mock('@/lib/search/meilisearch', () => ({
  isMeilisearchAvailable: () => mockMeiliAvailable(),
  searchTradersMeili: (...args: unknown[]) => mockMeiliSearch(...args),
}))

jest.mock('@/lib/data/service-post-audience', () => ({
  filterServiceReadablePostRows: async (_supabase: unknown, rows: unknown[]) => rows,
}))

type Result = { data: unknown; error: unknown }
const tableResults = new Map<string, Result>()
const inserts: Array<{ table: string; row: Record<string, unknown> }> = []

function chainFor(table: string) {
  const result = tableResults.get(table) ?? { data: [], error: null }
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (resolve: (v: Result) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject)
        }
        if (prop === 'insert') {
          return (row: Record<string, unknown>) => {
            inserts.push({ table, row })
            return proxy
          }
        }
        return () => proxy
      },
    }
  )
  return proxy
}

const rpcResults = new Map<string, Result>()

jest.mock('@/lib/api/middleware', () => ({
  withPublic: (handler: (ctx: unknown) => unknown) => async (req: unknown) =>
    handler({
      supabase: {
        from: (table: string) => chainFor(table),
        rpc: async (name: string) =>
          rpcResults.get(name) ?? { data: null, error: { message: 'no rpc' } },
      },
      request: req,
    }),
}))

function visibleSource(filterSource: string, exchangeName: string, traderCount: number) {
  return {
    registry_slug: filterSource,
    filter_source: filterSource,
    exchange_slug: exchangeName.toLowerCase(),
    exchange_name: exchangeName,
    product_type: 'futures',
    trader_count: traderCount,
    cache_updated_at: '2026-12-02T00:00:00Z',
  }
}

jest.mock('@/lib/api/response', () => ({
  success: (data: unknown) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NextResponse } = require('next/server')
    return NextResponse.json(data)
  },
  badRequest: (message: string) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NextResponse } = require('next/server')
    return NextResponse.json({ error: message }, { status: 400 })
  },
}))

import { NextRequest } from 'next/server'
import { GET } from '../route'

async function call(query: string) {
  const res = await GET(new NextRequest(`http://localhost/api/search?${query}`))
  return { status: res.status, body: await res.json() }
}

const liveCohort = new Map<string, Record<string, unknown>>()

// A trader as both the nominator and the live cohort see it.
function trader(key: string, overrides: Record<string, unknown> = {}) {
  const row = {
    platform: 'binance_futures',
    traderKey: key,
    handle: key,
    avatarUrl: null,
    traderType: null,
    rank: 1,
    roi: 10,
    arenaScore: 50,
    ...overrides,
  }
  liveCohort.set(`${row.platform}:${row.traderKey}`, row)
  return row
}

beforeEach(() => {
  jest.clearAllMocks()
  tableResults.clear()
  rpcResults.clear()
  inserts.length = 0
  mockCacheGet.mockResolvedValue(null)
  mockMeiliAvailable.mockReturnValue(false)
  mockSearchTraders.mockResolvedValue([])
  mockGetSuggestions.mockResolvedValue([])
  mockGetLeaderboard.mockResolvedValue({ traders: [] })
  mockNominateByName.mockResolvedValue([])
  // Nominations carry identity only; metrics come from the live cohort.
  liveCohort.clear()
  mockMaterialize.mockImplementation(
    async (_s: unknown, candidates: Array<{ platform: string; traderKey: string }>) =>
      candidates.flatMap((c) => liveCohort.get(`${c.platform}:${c.traderKey}`) ?? [])
  )
})

describe('parameter validation', () => {
  it('rejects an unknown search type', async () => {
    const { status } = await call('type=bogus')
    expect(status).toBe(400)
  })

  it('rejects an over-long query', async () => {
    const { status } = await call(`q=${'a'.repeat(201)}`)
    expect(status).toBe(400)
  })
})

describe('trending searches', () => {
  function analytics(rows: Array<[string, number]>) {
    tableResults.set('search_analytics', {
      data: rows.map(([query, result_count]) => ({ query, result_count, created_at: '' })),
      error: null,
    })
  }

  it('ranks queries searched at least three times and categorises them', async () => {
    const repeated = (query: string, times: number) =>
      Array.from({ length: times }, () => [query, 5] as [string, number])
    analytics([
      ...repeated('BTC', 6),
      ...repeated('binance whale', 5),
      ...repeated('long term', 4),
      ...repeated('eth', 3),
      ...repeated('sol', 3),
      ...repeated('rare', 2),
      ...repeated("' or 1=1 --", 9),
    ])

    const { body } = await call('type=trending')

    expect(body.trending.map((item: { query: string }) => item.query)).toEqual([
      'btc',
      'binance whale',
      'long term',
      'eth',
      'sol',
    ])
    expect(body.trending[0]).toMatchObject({ rank: 1, searchCount: 6, category: 'token' })
    expect(body.trending[1].category).toBe('trader')
    expect(body.trending[2].category).toBe('general')
    // Fallback pills are reachable exchange names, never unpublished token tickers.
    expect(body.fallback).not.toContain('BTC')
  })

  // #874: "hyperliquid" stayed among the pills after its board left the leaderboard.
  it('drops a trending exchange name whose board is not published', async () => {
    const repeated = (query: string, times: number) =>
      Array.from({ length: times }, () => [query, 5] as [string, number])
    rpcResults.set('arena_visible_sources', {
      data: [visibleSource('binance_futures', 'Binance', 1000)],
      error: null,
    })
    analytics([
      ...repeated('btc', 9),
      ...repeated('binance', 8),
      ...repeated('hyperliquid', 7),
      ...repeated('alpha', 6),
      ...repeated('HL', 5),
      ...repeated('eth', 4),
      ...repeated('hyperliquid whale', 3),
    ])

    const { body } = await call('type=trending')

    expect(body.trending.map((item: { query: string }) => item.query)).toEqual([
      'btc',
      'binance',
      'alpha',
      'eth',
      // A longer query that merely mentions the exchange is a real search.
      'hyperliquid whale',
    ])
  })

  it('leaves exchange names out of trending when the published sources cannot be read', async () => {
    const repeated = (query: string, times: number) =>
      Array.from({ length: times }, () => [query, 5] as [string, number])
    analytics([
      ...repeated('btc', 9),
      ...repeated('binance', 8),
      ...repeated('alpha', 6),
      ...repeated('eth', 5),
      ...repeated('sol', 4),
      ...repeated('doge', 3),
    ])

    const { body } = await call('type=trending')

    expect(body.trending.map((item: { query: string }) => item.query)).toEqual([
      'btc',
      'alpha',
      'eth',
      'sol',
      'doge',
    ])
  })

  it('derives fallback pills from published source boards that the exchange matcher resolves', async () => {
    rpcResults.set('arena_visible_sources', {
      data: [
        visibleSource('gmx', 'GMX', 900),
        visibleSource('binance_futures', 'Binance', 1000),
        visibleSource('binance_spot', 'Binance', 1000),
        // "Bitget" resolves to bitget_futures, which is not published here.
        visibleSource('bitget_cfd', 'Bitget', 950),
        visibleSource('gateio', 'Gate', 500),
      ],
      error: null,
    })

    const { body } = await call('type=trending')

    expect(body.fallback).toEqual(['Binance', 'GMX', 'Gate'])
    expect(body.fallback).not.toContain('Hyperliquid')
    expect(body.fallback).not.toContain('MEXC')
  })

  it('orders fallback pills by active ranked traders, not published rows (#955 R-03)', async () => {
    rpcResults.set('arena_visible_sources', {
      data: [visibleSource('binance_futures', 'Binance', 1000), visibleSource('gmx', 'GMX', 900)],
      error: null,
    })
    const sealed = (source: string, published: number, idle: number) => ({
      source,
      published_rank_count: published,
      idle_rank_count: idle,
      active_rank_count: published - idle,
      recorded_at: '2026-12-01T00:00:00Z',
    })
    rpcResults.set('arena_published_source_rank_counts', {
      // Binance publishes more rows, but most of them are idle-window rows.
      data: [sealed('binance_futures', 1000, 800), sealed('gmx', 900, 100)],
      error: null,
    })

    const { body } = await call('type=trending')

    expect(body.fallback).toEqual(['GMX', 'Binance'])
  })

  it('offers no fallback pills when the published sources cannot be read', async () => {
    const { body } = await call('type=trending')
    expect(body.fallback).toEqual([])
  })

  it('returns only the fallback when fewer than five queries qualify', async () => {
    rpcResults.set('arena_visible_sources', {
      data: [visibleSource('binance_futures', 'Binance', 1000)],
      error: null,
    })
    analytics([
      ['btc', 1],
      ['btc', 1],
      ['btc', 1],
    ])
    const { body } = await call('type=trending')
    expect(body.trending).toEqual([])
    expect(body.fallback.length).toBeGreaterThan(0)
  })

  it('returns only the fallback when analytics cannot be read', async () => {
    tableResults.set('search_analytics', { data: null, error: { message: 'boom' } })
    const { body } = await call('type=trending')
    expect(body.trending).toEqual([])
  })
})

describe('click tracking', () => {
  it('records nothing without a query and result id', async () => {
    const { body } = await call('type=click&q=btc')
    expect(body).toEqual({ ok: true })
    expect(inserts).toEqual([])
  })

  it('records the click', async () => {
    const { body } = await call('type=click&q=%20btc%20&id=binance:abc&rtype=trader')
    expect(body).toEqual({ ok: true })
    expect(inserts).toEqual([
      {
        table: 'search_analytics',
        row: {
          query: 'btc',
          result_count: 1,
          source: 'click',
          clicked_result_id: 'binance:abc',
          clicked_result_type: 'trader',
        },
      },
    ])
  })
})

describe('unified search', () => {
  it('nominates a source with only a 30D board from that board, labelling the window (#1432)', async () => {
    mockGetLeaderboard.mockImplementation(async (_client: unknown, opts: { period: string }) => ({
      traders: opts.period === '30D' ? [trader('k1', { rank: 12, period: '30D' })] : [],
    }))

    const { body } = await call('q=binance')

    expect(mockGetLeaderboard.mock.calls.map((c) => (c[1] as { period: string }).period)).toEqual([
      '90D',
      '30D',
    ])
    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual(['binance_futures:k1'])
    expect(body.results.traders[0].subtitle).toContain('#12 (30D)')
  })

  it('treats an exchange name as a ranking intent, falling back to the leaderboard', async () => {
    mockGetLeaderboard.mockResolvedValue({
      traders: [trader('low', { arenaScore: 10, rank: 2 }), trader('high', { arenaScore: 90 })],
    })

    const { body } = await call('q=binance')

    expect(mockSearchTraders).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ query: '', platform: 'binance_futures', limit: 10 })
    )
    expect(mockGetLeaderboard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ platform: 'binance_futures', period: '90D' })
    )
    expect(body.matchedExchange).toBe('binance_futures')
    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual([
      'binance_futures:high',
      'binance_futures:low',
    ])
    expect(body.suggestions).toBeUndefined()
  })

  it('treats the Chinese exchange name 币安 as the Binance ranking intent (#1401)', async () => {
    mockGetLeaderboard.mockResolvedValue({ traders: [trader('high', { arenaScore: 90 })] })

    const { body } = await call(`q=${encodeURIComponent('币安')}`)

    expect(mockGetLeaderboard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ platform: 'binance_futures', period: '90D' })
    )
    expect(body.matchedExchange).toBe('binance_futures')
  })

  it('keeps a longer query that only mentions 币安 a plain search', async () => {
    const { body } = await call(`q=${encodeURIComponent('币安大户')}`)

    expect(body.matchedExchange).toBeFalsy()
  })

  it('nominates the leaderboard for an exchange name even when the index found unranked text hits', async () => {
    mockMeiliAvailable.mockReturnValue(true)
    mockMeiliSearch.mockResolvedValue({
      hits: [
        {
          id: 'binance_futures--binancefan--90D',
          handle: 'binancefan',
          platform: 'binance_futures',
        },
      ],
    })
    trader('binancefan', { rank: null, arenaScore: null })
    mockGetLeaderboard.mockResolvedValue({ traders: [trader('top', { arenaScore: 88 })] })

    const { body } = await call('q=binance')

    expect(mockGetLeaderboard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ platform: 'binance_futures', period: '90D' })
    )
    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual(['binance_futures:top'])
  })

  it('caps a merged exchange search at the result limit, keeping the top of the ranked order', async () => {
    mockMeiliAvailable.mockReturnValue(true)
    mockMeiliSearch.mockResolvedValue({
      hits: Array.from({ length: 5 }, (_, i) => {
        trader(`idx${i}`, { arenaScore: 5 + i, rank: 100 + i })
        return {
          id: `binance_futures--idx${i}--90D`,
          handle: `idx${i}`,
          platform: 'binance_futures',
        }
      }),
    })
    mockGetLeaderboard.mockResolvedValue({
      traders: Array.from({ length: 10 }, (_, i) =>
        trader(`lb${i}`, { arenaScore: 90 - i, rank: i + 1 })
      ),
    })

    const { body } = await call('q=binance')

    const ids = body.results.traders.map((t: { id: string }) => t.id)
    expect(ids).toHaveLength(10)
    expect(ids).toEqual(Array.from({ length: 10 }, (_, i) => `binance_futures:lb${i}`))
  })

  it('applies an ROI threshold and drops unranked traders', async () => {
    mockSearchTraders.mockResolvedValue([
      trader('small', { roi: 50 }),
      trader('big', { roi: 500 }),
      trader('bigger', { roi: 900 }),
      trader('unranked', { roi: 999, rank: null }),
    ])

    const { body } = await call('q=roi%20%3E%20100')

    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual([
      'binance_futures:bigger',
      'binance_futures:big',
    ])
  })

  it('orders identity matches exact, then prefix, then contains', async () => {
    mockSearchTraders.mockResolvedValue([
      trader('the-whale'),
      trader('whale-hunter'),
      trader('whale'),
    ])

    const { body } = await call('q=whale')

    expect(body.results.traders.map((t: { title: string }) => t.title)).toEqual([
      'whale',
      'whale-hunter',
      'the-whale',
    ])
  })

  it('titles an exchange-masked e-mail the way the rankings show it (#1512)', async () => {
    mockSearchTraders.mockResolvedValue([
      trader('1020034', { platform: 'kucoin', handle: 'ama***@gmail.com' }),
    ])

    const { body } = await call('q=kucoin')

    expect(body.results.traders[0].title).toBe('KuCoin #020034')
  })

  it('formats trader subtitles and keeps posts, users and groups', async () => {
    mockSearchTraders.mockResolvedValue([trader('k', { roi: 1500, rank: 3, arenaScore: 72.4 })])
    tableResults.set('posts', {
      data: [{ id: 'p', title: null, author_handle: 'amy', view_count: 4 }],
      error: null,
    })
    tableResults.set('public_user_profiles', {
      data: [{ id: 'u', handle: 'kay', avatar_url: null, bio: null }],
      error: null,
    })
    tableResults.set('groups', {
      data: [{ id: 'g', name: 'k club', member_count: 3, description: null }],
      error: null,
    })

    const { body } = await call('q=k')

    expect(body.results.traders[0].subtitle).toBe('Binance · #3 · +1,500% · Score 72')
    expect(body.results.posts).toEqual([
      expect.objectContaining({ title: 'Untitled', subtitle: '@amy', href: '/post/p' }),
    ])
    expect(body.results.traders[0].title).toBe('k')
    expect(body.results.users).toEqual([expect.objectContaining({ title: '@kay', href: '/u/kay' })])
    expect(body.total).toBe(4)
    expect(inserts).toEqual([
      { table: 'search_analytics', row: { query: 'k', result_count: 4, source: 'unified' } },
    ])
  })

  it('offers suggestions when few results are found', async () => {
    mockGetSuggestions.mockResolvedValue(['whalers'])
    const { body } = await call('q=whaler')
    expect(body.suggestions).toEqual(['whalers'])
    expect(body.total).toBe(0)
  })

  it('does not record analytics for a malicious query', async () => {
    await call(`q=${encodeURIComponent("' or 1=1 --")}`)
    expect(inserts.filter((entry) => entry.row.source === 'unified')).toEqual([])
  })

  it('falls back to Supabase and marks the response degraded when Meilisearch fails', async () => {
    mockMeiliAvailable.mockReturnValue(true)
    mockMeiliSearch.mockRejectedValue(new Error('down'))
    mockSearchTraders.mockResolvedValue([trader('whale')])

    const { body } = await call('q=whale')

    expect(body.degraded).toBe(true)
    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual(['binance_futures:whale'])
  })

  it('finds a ranked trader by name when every index nomination is unpublished', async () => {
    // A lagging Meilisearch index nominates only an identity that is not in the
    // public cohort; the cohort itself must still answer the name query.
    mockMeiliAvailable.mockReturnValue(true)
    mockMeiliSearch.mockResolvedValue({
      hits: [{ id: 'bybit--damorold--90D', handle: 'damorold', platform: 'bybit' }],
    })
    trader('damorne')
    mockNominateByName.mockResolvedValue([
      { platform: 'binance_futures', traderKey: 'damorne', handle: 'damorne', avatarUrl: null },
    ])

    const { body } = await call('q=damor')

    expect(mockNominateByName).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ query: 'damor' })
    )
    expect(body.results.traders.map((t: { id: string }) => t.id)).toEqual([
      'binance_futures:damorne',
    ])
  })

  it('skips the cohort name lookup when the index already filled the results', async () => {
    mockMeiliAvailable.mockReturnValue(true)
    const hits = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'].map((key) => {
      trader(key)
      return { id: `binance_futures--${key}--90D`, handle: key, platform: 'binance_futures' }
    })
    mockMeiliSearch.mockResolvedValue({ hits })

    await call('q=a1&limit=5')

    expect(mockNominateByName).not.toHaveBeenCalled()
  })

  it('uses Meilisearch nominations and facets when available', async () => {
    mockMeiliAvailable.mockReturnValue(true)
    trader('abc')
    mockMeiliSearch.mockResolvedValue({
      hits: [{ id: 'binance_futures--abc--90D', handle: 'abc', platform: 'binance_futures' }],
      facetDistribution: { platform: { binance_futures: 1 } },
    })

    const { body } = await call('q=abc')

    expect(mockSearchTraders).not.toHaveBeenCalled()
    expect(body.results.traders[0].id).toBe('binance_futures:abc')
    expect(body.facetDistribution).toEqual({ platform: { binance_futures: 1 } })
  })
})
