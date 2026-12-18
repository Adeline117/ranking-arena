const mockResolveTrader = jest.fn()
const mockGetSupabaseAdmin = jest.fn()

jest.mock('next/navigation', () => ({
  redirect: jest.fn(),
  notFound: jest.fn(),
}))

jest.mock('@/lib/constants/urls', () => ({
  BASE_URL: 'https://arena.test',
}))

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))

// mockResolveTrader returns an identity, null (not found), or a full resolution.
jest.mock('@/lib/data/trader/resolve-identity', () => ({
  resolveTraderIdentity: async (...args: unknown[]) => {
    const value = await mockResolveTrader(...args)
    if (value && typeof value === 'object' && 'status' in value) return value
    return value ? { status: 'found', identity: value } : { status: 'not_found' }
  },
}))

jest.mock('@/lib/data/verified-traders', () => ({
  getVerifiedTraderKeys: jest.fn(async () => new Set()),
  verifiedTraderKey: jest.fn((source: string, traderKey: string) => `${source}:${traderKey}`),
}))

jest.mock('@/lib/utils/og-verification-proof', () => ({
  createOgVerificationProof: jest.fn(async () => null),
}))

jest.mock('@/lib/constants/platform-labels', () => ({
  platformLabel: (platform: string) => platform,
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn() }),
}))

import { notFound, redirect } from 'next/navigation'
import ShareRankPage, { generateMetadata } from '../page'

function shareProps(trader_key: string) {
  return {
    params: Promise.resolve({ trader_key }),
    searchParams: Promise.resolve({ platform: 'bybit', window: '7d' }),
  }
}

function publicRankedRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'bybit',
    source_trader_id: 'share-rank-authority-id',
    handle: 'Verified Trader',
    rank: 11,
    rank_change: -3,
    roi: 19.75,
    pnl: 1200,
    win_rate: 64,
    arena_score: 86,
    max_drawdown: 12,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    season_id: '7D',
    ...overrides,
  }
}

function publicRankedQuery(result: { data: unknown | null; error: { message: string } | null }) {
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    not: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue(result),
  }
  query.select.mockReturnValue(query)
  query.eq.mockReturnValue(query)
  query.not.mockReturnValue(query)
  return query
}

describe('/share/rank/[trader_key] public rank authority', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('uses the verified public view and does not fabricate a total or percentile', async () => {
    const query = publicRankedQuery({ data: publicRankedRow(), error: null })
    const from = jest.fn((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return query
      throw new Error(`unexpected relation: ${relation}`)
    })
    mockGetSupabaseAdmin.mockReturnValue({ from })
    mockResolveTrader.mockResolvedValueOnce({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Verified Trader',
      avatarUrl: null,
    })

    const metadata = await generateMetadata(shareProps('share-rank-authority'))

    expect(from).toHaveBeenCalledTimes(1)
    expect(from).toHaveBeenCalledWith('public_ranked_leaderboard')
    expect(from).not.toHaveBeenCalledWith('leaderboard_ranks')
    expect(query.select).toHaveBeenCalledWith(
      'rank,rank_change,roi,pnl,pnl_currency,win_rate,arena_score,max_drawdown,source,source_trader_id,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,idle_window,rank_board'
    )
    expect(query.eq).toHaveBeenCalledWith('source', 'bybit')
    expect(query.eq).toHaveBeenCalledWith('source_trader_id', 'share-rank-authority-id')
    expect(query.eq).toHaveBeenCalledWith('season_id', '7D')
    expect(metadata.description).toContain('Ranked 11')
    expect(metadata.description).not.toContain('Top ')
    expect(JSON.stringify(metadata)).not.toContain('total=')
  })

  it('hands the image route only the trader, source and window', async () => {
    const query = publicRankedQuery({ data: publicRankedRow(), error: null })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValueOnce({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Verified Trader',
      avatarUrl: null,
    })

    const metadata = await generateMetadata(shareProps('share-rank-authority'))
    const images = metadata.openGraph?.images as Array<{ url: string }>
    const image = new URL(images[0].url)

    expect(image.pathname).toBe('/api/og/rank')
    expect([...image.searchParams.keys()].sort()).toEqual(['handle', 'platform', 'window'])
    expect(image.searchParams.get('handle')).toBe('share-rank-authority-id')
    expect(image.searchParams.get('platform')).toBe('bybit')
    expect(image.searchParams.get('window')).toBe('7D')
    expect(metadata.twitter?.images).toEqual([images[0].url])
  })

  it('reads the site-wide 90D period when the link names no window (R-13)', async () => {
    const query = publicRankedQuery({ data: publicRankedRow({ season_id: '90D' }), error: null })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValueOnce({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Verified Trader',
      avatarUrl: null,
    })

    await generateMetadata({
      params: Promise.resolve({ trader_key: 'share-rank-authority' }),
      searchParams: Promise.resolve({ platform: 'bybit' }),
    })

    expect(query.eq).toHaveBeenCalledWith('season_id', '90D')
  })

  it('says an idle account had no trading and passes no figure or idle flag to the image', async () => {
    const query = publicRankedQuery({
      data: publicRankedRow({ idle_window: true, arena_score: 0.01, roi: 0, pnl: 0 }),
      error: null,
    })
    const from = jest.fn((relation: string) => {
      if (relation === 'public_ranked_leaderboard') return query
      throw new Error(`unexpected relation: ${relation}`)
    })
    mockGetSupabaseAdmin.mockReturnValue({ from })
    mockResolveTrader.mockResolvedValueOnce({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Idle Trader',
      avatarUrl: null,
    })

    const metadata = await generateMetadata(shareProps('share-rank-authority'))
    const serialized = JSON.stringify(metadata)

    expect(metadata.description).toContain('had no trading in this ranking period')
    expect(metadata.description).not.toContain('Ranked')
    expect(serialized).not.toMatch(/[?&](rank|roi|score|idle|name)=/)
  })

  it('publishes no card metadata and 404s when the row fails the publication check', async () => {
    const query = publicRankedQuery({
      data: publicRankedRow({ max_drawdown: Number.NaN }),
      error: null,
    })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValue({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Nonfinite Trader',
      avatarUrl: null,
    })
    ;(notFound as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error('NEXT_NOT_FOUND')
    })

    const metadata = await generateMetadata(shareProps('share-nonfinite-rank-authority'))

    expect(metadata).toEqual({ title: 'Not Found' })
    await expect(ShareRankPage(shareProps('share-nonfinite-rank-authority'))).rejects.toThrow(
      'NEXT_NOT_FOUND'
    )
    expect(redirect).not.toHaveBeenCalled()
    mockResolveTrader.mockReset()
  })

  it('404s a real trader that is not on the board in this window, with no card metadata', async () => {
    const query = publicRankedQuery({ data: null, error: null })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValue({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Unranked Trader',
      avatarUrl: null,
    })
    ;(notFound as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error('NEXT_NOT_FOUND')
    })

    const metadata = await generateMetadata(shareProps('share-rank-authority-id'))

    expect(metadata).toEqual({ title: 'Not Found' })
    expect(JSON.stringify(metadata)).not.toContain('/api/og/rank')
    await expect(ShareRankPage(shareProps('share-rank-authority-id'))).rejects.toThrow(
      'NEXT_NOT_FOUND'
    )
    expect(redirect).not.toHaveBeenCalled()
    mockResolveTrader.mockReset()
  })

  it('builds no image URL from an unknown key: the audit request has no card', async () => {
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn() })
    mockResolveTrader.mockResolvedValueOnce(null)

    const metadata = await generateMetadata({
      params: Promise.resolve({ trader_key: 'Fake' }),
      searchParams: Promise.resolve({
        platform: 'bybit',
        window: '90d',
        rank: '1',
        roi: '99999',
        score: '100',
      } as { platform?: string; window?: string }),
    })

    expect(metadata).toEqual({ title: 'Not Found' })
    expect(JSON.stringify(metadata)).not.toMatch(/Fake|99999|og\/rank/)
  })

  it('fails as an error, not a 404, when the ranking read errors', async () => {
    const query = publicRankedQuery({ data: null, error: { message: 'statement timeout' } })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValueOnce({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Verified Trader',
      avatarUrl: null,
    })

    await expect(ShareRankPage(shareProps('share-rank-authority-id'))).rejects.toThrow(
      /unavailable/
    )
    expect(notFound).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })

  it('redirects a resolved share link to the trader detail page and sets it as canonical', async () => {
    const query = publicRankedQuery({ data: publicRankedRow(), error: null })
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn(() => query) })
    mockResolveTrader.mockResolvedValue({
      platform: 'bybit',
      traderKey: 'share-rank-authority-id',
      handle: 'Verified Trader',
      avatarUrl: null,
    })

    const metadata = await generateMetadata(shareProps('Verified Trader'))
    await ShareRankPage(shareProps('Verified Trader'))

    expect(metadata.alternates?.canonical).toBe(
      'https://arena.test/trader/share-rank-authority-id?platform=bybit'
    )
    expect(redirect).toHaveBeenCalledWith('/trader/share-rank-authority-id?platform=bybit')
    expect(notFound).not.toHaveBeenCalled()
    mockResolveTrader.mockReset()
  })

  it('returns 404 when the share key cannot be resolved', async () => {
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn() })
    mockResolveTrader.mockResolvedValueOnce(null)
    ;(notFound as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error('NEXT_NOT_FOUND')
    })

    await expect(ShareRankPage(shareProps('missing-trader'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(redirect).not.toHaveBeenCalled()
  })

  it('fails as an error, not a 404, when the identity lookup errors', async () => {
    mockGetSupabaseAdmin.mockReturnValue({ from: jest.fn() })
    mockResolveTrader.mockResolvedValueOnce({ status: 'error' })

    await expect(ShareRankPage(shareProps('flaky-trader'))).rejects.toThrow(/unavailable/)
    expect(notFound).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })
})
