/** @jest-environment node */
const mockGetHeroStats = jest.fn()
const mockGetRankBoardTraderCounts = jest.fn()
jest.mock('@/lib/data/hero-stats', () => ({
  getHeroStats: () => mockGetHeroStats(),
  getRankBoardTraderCounts: () => mockGetRankBoardTraderCounts(),
}))

import { GET } from '../route'

describe('GET /api/hero-stats cache policy', () => {
  it('long-caches real data at the CDN', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 27, traderCount: 9000 })
    const res = await GET()
    expect(res.headers.get('Cache-Control')).toBe(
      'public, s-maxage=3600, stale-while-revalidate=86400'
    )
  })

  it('returns no misnamed exchangeCount alias (#955 R-03)', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 27, traderCount: 9000 })
    const body = await (await GET()).json()
    expect(body).toEqual({ sourceBoardCount: 27, traderCount: 9000 })
  })

  it('keeps fallback defaults out of the long CDN cache', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 28, traderCount: 9600, isDefault: true })
    const res = await GET()
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=30, stale-while-revalidate=30')
    await expect(res.json()).resolves.toMatchObject({ isDefault: true })
  })
})

describe('GET /api/hero-stats?by=rank_board (#728)', () => {
  beforeEach(() => mockGetRankBoardTraderCounts.mockReset())

  it('does not read the per-board counts for the plain request', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 27, traderCount: 9000 })
    const res = await GET(new Request('https://x.test/api/hero-stats'))
    expect(mockGetRankBoardTraderCounts).not.toHaveBeenCalled()
    expect(await res.json()).not.toHaveProperty('traderCountByRankBoard')
  })

  it('adds the per-board counts and long-caches them', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 27, traderCount: 9000 })
    mockGetRankBoardTraderCounts.mockResolvedValue({ usd: 8000, usdx: 1000 })
    const res = await GET(new Request('https://x.test/api/hero-stats?by=rank_board'))
    expect(await res.json()).toMatchObject({ traderCountByRankBoard: { usd: 8000, usdx: 1000 } })
    expect(res.headers.get('Cache-Control')).toBe(
      'public, s-maxage=3600, stale-while-revalidate=86400'
    )
  })

  it('short-caches an unavailable per-board count', async () => {
    mockGetHeroStats.mockResolvedValue({ sourceBoardCount: 27, traderCount: 9000 })
    mockGetRankBoardTraderCounts.mockResolvedValue(null)
    const res = await GET(new Request('https://x.test/api/hero-stats?by=rank_board'))
    expect(await res.json()).toMatchObject({ traderCountByRankBoard: null })
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=30, stale-while-revalidate=30')
  })
})
