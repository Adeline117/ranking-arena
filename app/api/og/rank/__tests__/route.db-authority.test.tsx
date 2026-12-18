/**
 * The rank card draws what the public leaderboard publishes about a trader,
 * and nothing a caller writes into the URL.
 *
 * Before this, the route painted `name`, `rank`, `roi` and `score` straight
 * from query parameters, so anyone could mint an arenafi.org image of a rank-1
 * trader with a 99999% return. These tests run the route with the REAL reader
 * (lib/data/trader/share-rank.ts), the REAL publication policy and the REAL
 * cache headers; only identity resolution, the database client and the image
 * renderer are faked.
 */
import React from 'react'

let mockImageTree: React.ReactNode = null
const mockFrom = jest.fn()
const mockResolveIdentity = jest.fn()
const mockVerifyProof = jest.fn(async (..._args: unknown[]) => false)

jest.mock('next/og', () => ({
  ImageResponse: jest.fn().mockImplementation((element: React.ReactNode, init: unknown) => {
    mockImageTree = element
    return { element, init, status: 200 }
  }),
}))

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({ from: mockFrom }),
}))

jest.mock('@/lib/data/trader/resolve-identity', () => ({
  resolveTraderIdentity: (...args: unknown[]) => mockResolveIdentity(...args),
}))

jest.mock('@/lib/utils/og-verification-proof', () => ({
  verifyOgVerificationProof: (...args: unknown[]) => mockVerifyProof(...args),
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn() }),
}))

import { ImageResponse } from 'next/og'
import { GET } from '../route'
import { formatROI } from '@/lib/utils/format'
import {
  PUBLIC_RANKING_RESPONSE_CACHE_EPOCH,
  PUBLIC_RANKING_RESPONSE_CACHE_PARAM,
} from '@/lib/rankings/public-response-cache'

const IDENTITY = {
  platform: 'binance_futures',
  traderKey: 'trader-1',
  handle: 'Real Trader',
  avatarUrl: null,
}

/** A row of public_ranked_leaderboard as the view serves it. */
function viewRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    season_id: '90D',
    source: 'binance_futures',
    source_trader_id: 'trader-1',
    rank: 3,
    rank_change: 0,
    arena_score: 91.5,
    roi: 12.5,
    pnl: 4321.5,
    pnl_currency: null,
    win_rate: 68,
    max_drawdown: 14.2,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    idle_window: false,
    rank_board: null,
    ...overrides,
  }
}

interface QueryCall {
  method: string
  args: unknown[]
}

function viewQuery(result: { data: unknown; error: { message: string } | null }) {
  const calls: QueryCall[] = []
  const chain: Record<string, jest.Mock> = {}
  for (const method of ['select', 'eq', 'not']) {
    chain[method] = jest.fn((...args: unknown[]) => {
      calls.push({ method, args })
      return chain
    })
  }
  chain.maybeSingle = jest.fn().mockResolvedValue(result)
  return { chain, calls }
}

type ElementProps = { children?: React.ReactNode }

function collectText(node: React.ReactNode, found: string[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, found)
    return found
  }
  if (typeof node === 'string' || typeof node === 'number') {
    found.push(String(node))
    return found
  }
  if (React.isValidElement(node)) collectText((node.props as ElementProps).children, found)
  return found
}

/** Request the route at the current cache epoch, as a followed redirect would. */
function get(query: string) {
  const epoch = `${PUBLIC_RANKING_RESPONSE_CACHE_PARAM}=${PUBLIC_RANKING_RESPONSE_CACHE_EPOCH}`
  return GET({
    url: `https://arenafi.org/api/og/rank?${query}${query ? '&' : ''}${epoch}`,
  } as never) as Promise<Response>
}

const FORGED = 'name=Fake&rank=1&roi=99999&score=100'

describe('/api/og/rank reads the published row, not the URL', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockImageTree = null
    mockResolveIdentity.mockResolvedValue({ status: 'found', identity: IDENTITY })
  })

  it('audit request (fake name, rank=1, roi=99999, score=100) gets 404 and no image', async () => {
    const response = await get(FORGED)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
    expect(mockFrom).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('audit request naming a trader the database does not know gets 404 and no image', async () => {
    mockResolveIdentity.mockResolvedValue({ status: 'not_found' })

    const response = await get(`${FORGED}&handle=Fake&platform=binance_futures&window=90d`)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockFrom).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('a real trader that is not on the board in this window gets 404 and no image', async () => {
    const { chain } = viewQuery({ data: null, error: null })
    mockFrom.mockReturnValue(chain)

    const response = await get(`${FORGED}&handle=trader-1&platform=binance_futures&window=7d`)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it('an ambiguous nickname gets 404 and no image', async () => {
    mockResolveIdentity.mockResolvedValue({ status: 'ambiguous' })

    const response = await get('handle=Shared%20Name&window=90d')

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it('draws the database figures when the URL also carries forged ones', async () => {
    const { chain, calls } = viewQuery({ data: viewRow(), error: null })
    mockFrom.mockReturnValue(chain)

    const response = await get(
      `${FORGED}&winRate=100&pnl=9000000&pnlCurrency=USDT&total=5&rankChange=500&board=usdx&idle=1` +
        '&handle=trader-1&platform=binance_futures&window=90d'
    )

    expect(response.status).toBe(200)
    expect(mockResolveIdentity).toHaveBeenCalledWith(expect.anything(), {
      handle: 'trader-1',
      platform: 'binance_futures',
    })
    expect(mockFrom.mock.calls.map(([relation]) => relation)).toEqual(['public_ranked_leaderboard'])
    expect(calls).toEqual(
      expect.arrayContaining([
        { method: 'eq', args: ['source', 'binance_futures'] },
        { method: 'eq', args: ['source_trader_id', 'trader-1'] },
        { method: 'eq', args: ['season_id', '90D'] },
        { method: 'not', args: ['rank', 'is', null] },
      ])
    )

    const text = collectText(mockImageTree)
    expect(text).toContain('Real Trader')
    expect(text).toContain('3') // rank
    expect(text).toContain('92') // arena score 91.5, rounded
    expect(text).toContain(formatROI(12.5))
    expect(text).toContain('68%')
    expect(text).toContain('90D')
    expect(text).toContain('RANKED')

    const joined = text.join('|')
    expect(text).not.toContain('Fake')
    expect(text).not.toContain('1') // forged rank
    expect(text).not.toContain('100') // forged score
    expect(text).not.toContain(formatROI(99999))
    expect(text).not.toContain('100%') // forged win rate
    expect(joined).not.toContain('USDT') // forged PnL: the row has no verified currency
    expect(joined).not.toContain('traders') // forged total
    expect(joined).not.toContain('places') // forged rank change
    expect(joined).not.toContain('USDx') // forged board
    expect(joined).not.toContain('No trading this period') // forged idle flag
  })

  it('draws PnL from the row, and only with the row’s verified currency', async () => {
    const { chain } = viewQuery({
      data: viewRow({ pnl: 82200, pnl_currency: 'USDT' }),
      error: null,
    })
    mockFrom.mockReturnValue(chain)

    await get('handle=trader-1&platform=binance_futures&window=90d&pnl=1&pnlCurrency=USDC')

    const text = collectText(mockImageTree)
    expect(text).toContain('+82.2K USDT')
    expect(text.join('|')).not.toContain('USDC')
  })

  it('answers 503, not a URL-built image, when the ranking read fails', async () => {
    const { chain } = viewQuery({ data: null, error: { message: 'canceling statement' } })
    mockFrom.mockReturnValue(chain)

    const response = await get(`${FORGED}&handle=trader-1&platform=binance_futures&window=90d`)

    expect(response.status).toBe(503)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('answers 503 when identity resolution fails', async () => {
    mockResolveIdentity.mockResolvedValue({ status: 'error' })

    const response = await get(`${FORGED}&handle=trader-1&platform=binance_futures&window=90d`)

    expect(response.status).toBe(503)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it.each(['1y', 'all', '90', '7d;drop'])('rejects window=%s with 400', async (window) => {
    const response = await get(
      `handle=trader-1&platform=binance_futures&window=${encodeURIComponent(window)}`
    )

    expect(response.status).toBe(400)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
  })

  it('reads the site-wide 90D period when the link names no window', async () => {
    const { chain, calls } = viewQuery({ data: viewRow(), error: null })
    mockFrom.mockReturnValue(chain)

    const response = await get('handle=trader-1&platform=binance_futures')

    expect(response.status).toBe(200)
    expect(calls).toContainEqual({ method: 'eq', args: ['season_id', '90D'] })
  })

  it('rejects a source the public ranking does not publish', async () => {
    const response = await get('handle=trader-1&platform=not_a_source&window=90d')

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
  })

  it('an idle-window row gets a card that says so, with no rank, return or score', async () => {
    const { chain } = viewQuery({
      data: viewRow({ idle_window: true, rank: 4012, arena_score: 0.01, roi: 0, pnl: 0 }),
      error: null,
    })
    mockFrom.mockReturnValue(chain)

    const response = await get(`${FORGED}&handle=trader-1&platform=binance_futures&window=90d`)

    expect(response.status).toBe(200)
    const text = collectText(mockImageTree)
    expect(text).toContain('Real Trader')
    expect(text).toContain('No trading this period')
    expect(text).toContain('--') // rank placeholder
    expect(text).not.toContain('4012')
    expect(text).not.toContain('ARENA SCORE')
    expect(text).not.toContain('ROI')
    expect(text).not.toContain('1')
    expect(text).not.toContain('100')
  })

  it('a row the publication check rejects is not on the board: 404', async () => {
    const { chain } = viewQuery({ data: viewRow({ roi: Number.NaN }), error: null })
    mockFrom.mockReturnValue(chain)

    const response = await get('handle=trader-1&platform=binance_futures&window=90d')

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it('checks a Verified proof against the account read from the database', async () => {
    const { chain } = viewQuery({ data: viewRow(), error: null })
    mockFrom.mockReturnValue(chain)

    await get(
      'handle=trader-1&platform=binance_futures&window=90d&verified=1' +
        '&verification=proof-for-someone-else&verificationSource=okx&verificationTrader=other'
    )

    expect(mockVerifyProof).toHaveBeenCalledTimes(1)
    expect(mockVerifyProof).toHaveBeenCalledWith(
      'binance_futures',
      'trader-1',
      'proof-for-someone-else'
    )
    expect(collectText(mockImageTree).join('|')).not.toContain('VERIFIED')
  })

  it('redirects to the current cache epoch before reading anything', async () => {
    const response = (await GET({
      url: 'https://arenafi.org/api/og/rank?handle=trader-1&platform=binance_futures&window=90d',
    } as never)) as Response

    expect(response.status).toBe(307)
    expect(mockResolveIdentity).not.toHaveBeenCalled()
    expect(ImageResponse).not.toHaveBeenCalled()
  })
})
