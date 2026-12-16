const mockFrom = jest.fn()
const mockCacheGet = jest.fn()
const mockCacheSet = jest.fn()
const mockReadSharedCacheWriteFence = jest.fn()
const mockAttachAvatarMirrors = jest.fn(async (_supabase: unknown, traders: unknown[]) => traders)

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({ from: mockFrom }),
}))

const mockClaimedKeys = jest.fn(async () => new Set<string>())
jest.mock('@/lib/data/claimed-trader-badges', () => ({
  ...jest.requireActual('@/lib/data/claimed-trader-badges'),
  getClaimedTraderBadgeKeys: () => mockClaimedKeys(),
}))

jest.mock('@/lib/data/avatar-mirrors', () => ({
  attachAvatarMirrors: (...args: unknown[]) => mockAttachAvatarMirrors(...args),
}))

jest.mock('@/lib/cache', () => ({
  get: (...args: unknown[]) => mockCacheGet(...args),
  set: (...args: unknown[]) => mockCacheSet(...args),
  readSharedCacheWriteFence: (...args: unknown[]) => mockReadSharedCacheWriteFence(...args),
  // One atomic round trip in production; modelled here as fence then each key.
  readSharedCacheWriteFenceWithEntries: async (fenceKey: string, keys: string[]) => {
    const fence = await mockReadSharedCacheWriteFence(fenceKey)
    const entries: unknown[] = []
    for (const key of keys) entries.push(await mockCacheGet(key, { skipMemory: true }))
    return { fence, entries }
  },
}))

const mockCapabilitiesWithin = jest.fn()
jest.mock('@/lib/data/serving/cached-capabilities', () => ({
  getCachedSourceCapabilitiesWithin: (...args: unknown[]) => mockCapabilitiesWithin(...args),
}))

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  fireAndForget: jest.fn(),
}))

type QueryProxy = Record<string, jest.Mock>

function resultQuery(data: unknown[], error: unknown = null): QueryProxy {
  const methods: QueryProxy = {}
  const proxy = new Proxy<Record<string, unknown>>(
    {},
    {
      get(_target, property) {
        if (property === 'then') {
          return (
            resolve: (value: { data: unknown[]; error: unknown }) => unknown,
            reject: (reason: unknown) => unknown
          ) => Promise.resolve({ data, error }).then(resolve, reject)
        }
        const key = String(property)
        methods[key] ??= jest.fn(() => proxy)
        return methods[key]
      },
    }
  )
  return Object.assign(proxy, methods) as unknown as QueryProxy
}

/**
 * The relation is the already-filtered security-barrier view. This mock still
 * records the inclusive range so the test catches a regression back to
 * application filtering or a page-length-only pagination claim.
 */
function cohortQuery(rows: Array<Record<string, unknown>>, error: unknown = null): QueryProxy {
  let range: [number, number] | null = null
  const methods: QueryProxy = {}
  const proxy = new Proxy<Record<string, unknown>>(
    {},
    {
      get(_target, property) {
        if (property === 'then') {
          const page = range ? rows.slice(range[0], range[1] + 1) : rows
          return (
            resolve: (value: { data: unknown[]; error: unknown }) => unknown,
            reject: (reason: unknown) => unknown
          ) => Promise.resolve({ data: page, error }).then(resolve, reject)
        }
        const key = String(property)
        if (key === 'range') {
          methods.range ??= jest.fn((from: number, to: number) => {
            range = [from, to]
            return proxy
          })
          return methods.range
        }
        methods[key] ??= jest.fn(() => proxy)
        return methods[key]
      },
    }
  )
  return Object.assign(proxy, methods) as unknown as QueryProxy
}

/** A cache hit may read only row membership in the live view, nothing else. */
function membershipOnly(ids: string[]) {
  mockFrom.mockImplementation((relation: string) => {
    if (relation === 'public_ranked_leaderboard') {
      const query = resultQuery(
        ids.map((id) => ({ source: 'binance_futures', source_trader_id: id }))
      )
      return query
    }
    throw new Error('a valid primary cache hit must avoid database work')
  })
}

function cohortRow(
  sourceTraderId: string,
  rank: number,
  source = 'binance_futures'
): Record<string, unknown> {
  return {
    source,
    source_trader_id: sourceTraderId,
    source_type: 'futures',
    handle: `Trader ${sourceTraderId}`,
    roi: 12.5,
    pnl: 1234.5,
    win_rate: 55,
    max_drawdown: 12,
    trades_count: 20,
    followers: 7,
    arena_score: 80,
    rank,
    computed_at: '2026-07-24T11:55:00.000Z',
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    season_id: '90D',
  }
}

function cachedTrader(id: string) {
  return {
    id,
    handle: `Cached ${id}`,
    rank: 1,
    roi: 12.5,
    pnl: 1234.5,
    win_rate: 55,
    max_drawdown: 12,
    followers: 7,
    source: 'binance_futures',
    source_type: 'futures' as const,
    avatar_url: null,
    avatar_url_mirror: null,
    arena_score: 80,
    sharpe: null,
    trades_count: 20,
    score_confidence: 'full' as const,
    source_trader_id: id,
    season_id: '90D' as const,
    score_completeness: 'full' as const,
    metrics_estimated: false as const,
    computed_at: '2026-07-24T11:55:00.000Z',
    is_outlier: false as const,
  }
}

function validCachedResult(id: string) {
  return {
    traders: [cachedTrader(id)],
    lastUpdated: '2026-07-24T11:00:00.000Z',
    isStale: false,
    totalCount: null,
    totalCountIsExact: false,
    hasMore: true,
    categoryCounts: { all: null, futures: null, spot: null, onchain: null },
    categoryCountsAreExact: false,
    sourceFreshness: [{ source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' }],
  }
}

import {
  fetchLeaderboardFromDB,
  getInitialTraders,
  homeInitialTradersCacheKeys,
} from '../getInitialTraders'
import { PUBLIC_COHORT_MIN_ARENA_SCORE_EXCLUSIVE } from '@/lib/rankings/public-cohort'

describe('SSR public ranking cohort', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCacheGet.mockResolvedValue(null)
    mockCacheSet.mockResolvedValue(true)
    mockCapabilitiesWithin.mockResolvedValue({})
    mockReadSharedCacheWriteFence.mockResolvedValue({
      key: 'public-rankings:write-fence:v1',
      token: '7',
    })
    jest.useFakeTimers().setSystemTime(new Date('2026-07-24T12:00:00.000Z'))
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('queries the verified cohort before an inclusive lookahead range and never reads raw ranks/count cache', async () => {
    const cohort = cohortQuery([
      cohortRow('safe-1', 1),
      cohortRow('safe-2', 2),
      cohortRow('safe-3', 3),
    ])
    const freshness = resultQuery([
      { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
    ])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') return freshness
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 2, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['safe-1', 'safe-2'])
    expect(result.hasMore).toBe(true)
    expect(result.totalCount).toBeNull()
    expect(result.totalCountIsExact).toBe(false)
    expect(result.categoryCounts).toEqual({ all: null, futures: null, spot: null, onchain: null })
    expect(result.categoryCountsAreExact).toBe(false)
    expect(mockFrom.mock.calls.map(([relation]) => relation)).toEqual([
      'public_ranked_leaderboard',
      'leaderboard_source_freshness',
    ])
    expect(cohort.range).toHaveBeenCalledWith(0, 2)
    expect((cohort.eq as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (cohort.range as jest.Mock).mock.invocationCallOrder[0]
    )
    expect(freshness.in).toHaveBeenCalledWith('source', ['binance_futures'])
    // Same cohort as /api/traders (which serves every page after hydration):
    // only the shared public-cohort floor (lib/rankings/public-cohort.ts), no
    // extra SSR-only arena_score floor, or server page N and client page N differ.
    const scoreFloorCalls = ((cohort.gt as jest.Mock | undefined)?.mock.calls ?? []).filter(
      ([column]) => column === 'arena_score'
    )
    expect(scoreFloorCalls).toEqual([['arena_score', PUBLIC_COHORT_MIN_ARENA_SCORE_EXCLUSIVE]])
  })

  it('carries the same claimed / verified-data badges as /api/traders on the SSR rows', async () => {
    mockClaimedKeys.mockResolvedValueOnce(new Set(['binance_futures|safe-2']))
    const cohort = cohortQuery([cohortRow('safe-1', 1), cohortRow('safe-2', 2)])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 2, 0)

    expect(
      result.traders.map(({ id, is_verified, is_verified_data }) => ({
        id,
        is_verified,
        is_verified_data,
      }))
    ).toEqual([
      { id: 'safe-1', is_verified: false, is_verified_data: false },
      { id: 'safe-2', is_verified: true, is_verified_data: false },
    ])
  })

  it('keeps totals unknown even on terminal pages until a same-predicate count authority exists', async () => {
    const cohort = cohortQuery([
      cohortRow('safe-1', 1),
      cohortRow('safe-2', 2),
      cohortRow('safe-3', 3),
    ])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const terminal = await fetchLeaderboardFromDB('90D', 2, 1)
    expect(terminal.traders.map((trader) => trader.id)).toEqual(['safe-3'])
    expect(terminal.hasMore).toBe(false)
    expect(terminal.totalCount).toBeNull()
    expect(terminal.totalCountIsExact).toBe(false)

    const pastEnd = await fetchLeaderboardFromDB('90D', 2, 3)
    expect(pastEnd.traders).toEqual([])
    expect(pastEnd.hasMore).toBe(false)
    expect(pastEnd.totalCount).toBeNull()
    expect(pastEnd.totalCountIsExact).toBe(false)
  })

  it('revalidates cached proof and never lets a partial row retain a ranked slot', async () => {
    const partial = {
      ...validCachedResult('partial-cache'),
      traders: [{ ...cachedTrader('partial-cache'), pnl: null }],
      totalCount: 999,
      totalCountIsExact: true,
      hasMore: true,
    }
    mockCacheGet.mockResolvedValueOnce(partial)
    const cohort = cohortQuery([cohortRow('safe-after-cache', 1)])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 2, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['safe-after-cache'])
    expect(result.totalCount).toBeNull()
    expect(result.totalCountIsExact).toBe(false)
    expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
  })

  it('does not reuse a cached hasMore claim after its SQL look-ahead witness was discarded', async () => {
    mockCacheGet.mockResolvedValueOnce(validCachedResult('cached-visible-row'))
    membershipOnly(['cached-visible-row'])

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['cached-visible-row'])
    // The cache contains the visible rows only. `hasMore` is a claim about an
    // omitted look-ahead row, so it must be reproved by a fresh cohort query
    // rather than survive the cache TTL by itself.
    expect(result.hasMore).toBe(false)
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  it('re-proves a cached hasMore from the stored look-ahead witness', async () => {
    mockCacheGet.mockResolvedValueOnce({
      ...validCachedResult('cached-visible-row'),
      lookaheadWitness: { ...cachedTrader('witness-row'), rank: 2 },
    })
    membershipOnly(['cached-visible-row'])

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['cached-visible-row'])
    expect(result.hasMore).toBe(true)
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['partial witness', { pnl: null }],
    // Same shared public-cohort predicate as the visible rows (lib/rankings/public-cohort).
    ['witness outside the 48h public cohort window', { computed_at: '2026-07-22T11:00:00.000Z' }],
    ['witness without a positive score', { arena_score: 0 }],
    ['witness beyond the |roi| anomaly bound', { roi: 50_001 }],
    ['witness not after the last visible rank', { rank: 1 }],
    ['witness from a source without a cached watermark', { source: 'bybit' }],
  ])(
    'fails closed on a cache hit with an invalid look-ahead witness (%s)',
    async (_label, patch) => {
      mockCacheGet.mockResolvedValueOnce({
        ...validCachedResult('cached-visible-row'),
        lookaheadWitness: { ...cachedTrader('witness-row'), rank: 2, ...patch },
      })
      membershipOnly(['cached-visible-row'])

      const result = await getInitialTraders('90D', 20, 0)

      expect(result.traders.map((trader) => trader.id)).toEqual(['cached-visible-row'])
      expect(result.hasMore).toBe(false)
    }
  )

  it('stores the SQL look-ahead row and its source watermark with a fresh page', async () => {
    const cohort = cohortQuery([
      cohortRow('safe-1', 1),
      cohortRow('safe-2', 2),
      cohortRow('next-3', 3, 'bybit'),
    ])
    const freshness = resultQuery([
      { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
      { source: 'bybit', source_as_of: '2026-07-24T11:00:00.000Z' },
    ])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') return freshness
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 2, 0)

    expect(result.hasMore).toBe(true)
    expect(result.lookaheadWitness?.id).toBe('next-3')
    expect(freshness.in).toHaveBeenCalledWith('source', ['binance_futures', 'bybit'])
  })

  it('has no stale fallback tier: a DB failure is the explicit unknown state', async () => {
    mockCacheGet
    mockFrom.mockImplementation(() => {
      throw new Error('database unavailable')
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders).toEqual([])
    expect(result.isStale).toBe(true)
    expect(result.totalCount).toBeNull()
    expect(mockCacheGet).toHaveBeenCalledTimes(1)
  })

  it('reloads from the DB when a cached row has been withdrawn from the live view', async () => {
    mockCacheGet.mockResolvedValueOnce(validCachedResult('withdrawn-row'))
    const membership = resultQuery([])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') {
        // first read = membership (row gone), then the page reload
        return mockFrom.mock.calls.length === 1
          ? membership
          : cohortQuery([cohortRow('live-row', 1)])
      }
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(membership.in).toHaveBeenCalledWith('source_trader_id', ['withdrawn-row'])
    expect(result.traders.map((trader) => trader.id)).toEqual(['live-row'])
  })

  it('reads fresh DB rows on a primary miss and caches them for 300s', async () => {
    mockCacheGet.mockResolvedValueOnce(null)
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohortQuery([cohortRow('db-row', 1)])
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['db-row'])
    expect(mockCacheSet).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ ttl: 300 })
    )
  })

  it('rechecks cached rows against the shared 48-hour cohort window and source watermarks', async () => {
    const staleByHomepageWindow = {
      ...validCachedResult('beyond-48-hours'),
      traders: [
        {
          ...cachedTrader('beyond-48-hours'),
          computed_at: '2026-07-22T11:59:59.999Z',
        },
      ],
    }
    mockCacheGet.mockResolvedValueOnce(staleByHomepageWindow)
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard')
        return cohortQuery([cohortRow('fresh-after-cache', 1)])
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['fresh-after-cache'])
    expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
  })

  it('does not let a cache entry retain ranks after its upstream source watermark expires', async () => {
    const staleSourceCache = {
      ...validCachedResult('source-expired'),
      sourceFreshness: [{ source: 'binance_futures', source_as_of: '2026-07-22T11:59:59.999Z' }],
    }
    mockCacheGet.mockResolvedValueOnce(staleSourceCache)
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard')
        return cohortQuery([cohortRow('fresh-after-source', 1)])
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['fresh-after-source'])
    expect(mockFrom).toHaveBeenCalledWith('public_ranked_leaderboard')
  })

  it('returns explicit unknown state rather than zero totals after a cohort failure', async () => {
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard')
        return cohortQuery([], { message: 'view unavailable' })
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await getInitialTraders('90D', 20, 0)

    expect(result).toEqual({
      traders: [],
      lastUpdated: null,
      isStale: true,
      totalCount: null,
      totalCountIsExact: false,
      hasMore: false,
      categoryCounts: { all: null, futures: null, spot: null, onchain: null },
      categoryCountsAreExact: false,
      sourceFreshness: [],
    })
  })

  it.each([
    ['partial completeness', { score_completeness: 'partial' }],
    ['estimated metrics', { metrics_estimated: true }],
    ['outlier flag', { is_outlier: true }],
    ['unknown ROI', { roi: null }],
    ['unknown PnL', { pnl: null }],
    ['unknown win rate', { win_rate: null }],
    ['unknown drawdown', { max_drawdown: null }],
  ])('fails closed if the view transport unexpectedly returns %s', async (_label, override) => {
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') {
        return cohortQuery([{ ...cohortRow('unexpected-row', 1), ...override }])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 20, 0)

    expect(result.traders).toEqual([])
    expect(result.totalCount).toBeNull()
    expect(result.totalCountIsExact).toBe(false)
    expect(result.hasMore).toBe(false)
  })

  // The relaxed row policy: a row may lack win rate and/or drawdown as long as
  // its completeness says exactly that. One such row used to fail the whole
  // server-rendered page.
  it.each([
    ['no win rate', { win_rate: null, score_completeness: 'partial' }],
    ['no drawdown', { max_drawdown: null, score_completeness: 'partial' }],
    ['neither', { win_rate: null, max_drawdown: null, score_completeness: 'minimal' }],
  ])('keeps a published row with %s and shows the metric as unknown', async (_label, override) => {
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') {
        return cohortQuery([
          cohortRow('complete-row', 1),
          { ...cohortRow('missing-metrics-row', 2), ...override },
        ])
      }
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual([
      'complete-row',
      'missing-metrics-row',
    ])
    const row = result.traders[1]
    expect(row.score_completeness).toBe(override.score_completeness)
    if ('win_rate' in override) expect(row.win_rate).toBeNull()
    if ('max_drawdown' in override) expect(row.max_drawdown).toBeNull()
  })

  it('drops only the row that fails the proof instead of failing the whole page', async () => {
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') {
        return cohortQuery([
          cohortRow('first', 1),
          { ...cohortRow('estimated', 2), metrics_estimated: true },
          { ...cohortRow('unknown-completeness', 3), score_completeness: 'weird' },
          cohortRow('last', 4),
        ])
      }
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['first', 'last'])
  })

  it('maps a page of complete rows exactly as before the policy was relaxed', async () => {
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') {
        return cohortQuery([cohortRow('a', 1), cohortRow('b', 2), cohortRow('c', 3)])
      }
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 20, 0)

    expect(result.traders.map((trader) => trader.id)).toEqual(['a', 'b', 'c'])
    for (const trader of result.traders) {
      expect(trader).toMatchObject({
        score_completeness: 'full',
        win_rate: 55,
        max_drawdown: 12,
        metrics_estimated: false,
        is_outlier: false,
      })
    }
  })

  it("carries each row's own data time to the first screen, null when unknown (#1199)", async () => {
    const cohort = cohortQuery([
      { ...cohortRow('own', 1), data_as_of: '2026-07-23T08:00:00+00:00' },
      { ...cohortRow('null', 2), data_as_of: null },
      { ...cohortRow('bad', 3), data_as_of: 'garbage' },
    ])
    mockFrom.mockImplementation((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return cohort
      if (relation === 'leaderboard_source_freshness') {
        return resultQuery([
          { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
        ])
      }
      throw new Error(`unexpected relation ${relation}`)
    })

    const result = await fetchLeaderboardFromDB('90D', 20, 0)

    expect(cohort.select).toHaveBeenCalledWith(expect.stringContaining('data_as_of'))
    expect(
      Object.fromEntries(result.traders.map((trader) => [trader.id, trader.data_as_of]))
    ).toEqual({ own: '2026-07-23T08:00:00.000Z', null: null, bad: null })
    // The page-level time is still the source watermark.
    expect(result.lastUpdated).toBe('2026-07-24T11:00:00.000Z')
  })

  describe('derived-period flag (#1344)', () => {
    const capabilities = {
      btcc_futures: {
        timeframes: { '7': 'derived', '30': 'native', '90': 'derived' },
        publicSource: 'btcc',
      },
      binance_futures: {
        timeframes: { '7': 'native', '30': 'native', '90': 'native' },
        publicSource: 'binance_futures',
      },
    }

    function mockFreshPage() {
      mockFrom.mockImplementation((relation: string) => {
        if (relation === 'public_ranked_leaderboard') {
          return cohortQuery([cohortRow('derived', 1, 'btcc'), cohortRow('native', 2)])
        }
        if (relation === 'leaderboard_source_freshness') {
          return resultQuery([
            { source: 'btcc', source_as_of: '2026-07-24T11:00:00.000Z' },
            { source: 'binance_futures', source_as_of: '2026-07-24T11:00:00.000Z' },
          ])
        }
        throw new Error(`unexpected relation ${relation}`)
      })
    }

    const flags = (result: Awaited<ReturnType<typeof getInitialTraders>>) =>
      Object.fromEntries(result.traders.map((trader) => [trader.id, trader.period_derived]))

    it('marks first-screen rows whose source is derived for the window', async () => {
      mockCapabilitiesWithin.mockResolvedValue(capabilities)
      mockFreshPage()

      const result = await getInitialTraders('90D', 20, 0)

      expect(flags(result)).toEqual({ derived: true, native: false })
      // The flag is attached per request, not stored in the Redis entry.
      const stored = mockCacheSet.mock.calls[0][1] as { traders: Record<string, unknown>[] }
      expect(stored.traders.every((trader) => !('period_derived' in trader))).toBe(true)
    })

    it('marks a cache hit from the current capability matrix', async () => {
      mockCapabilitiesWithin.mockResolvedValue({
        x: {
          timeframes: { '7': 'native', '30': 'native', '90': 'derived' },
          publicSource: 'binance_futures',
        },
      })
      mockCacheGet.mockResolvedValueOnce(validCachedResult('cached'))
      membershipOnly(['cached'])

      expect(flags(await getInitialTraders('90D', 20, 0))).toEqual({ cached: true })
    })

    it('marks no row when the capability matrix is unavailable', async () => {
      mockCapabilitiesWithin.mockResolvedValue({})
      mockFreshPage()

      const result = await getInitialTraders('90D', 20, 0)

      expect(result.traders).toHaveLength(2)
      expect(flags(result)).toEqual({ derived: false, native: false })
    })
  })

  it('epochs cache entries that lack the view proof fields', () => {
    expect(homeInitialTradersCacheKeys('90D', 2)).toEqual({
      cacheKey: 'public-rank-policy-v7:home-initial-traders-v9:90D:n50:p2',
    })
  })

  it('keeps cache pages isolated by their normalized page size', () => {
    expect(homeInitialTradersCacheKeys('90D', 2, 20)).toEqual({
      cacheKey: 'public-rank-policy-v7:home-initial-traders-v9:90D:n20:p2',
    })
  })
})
