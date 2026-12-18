/**
 * The comparison card draws what the public leaderboard publishes about each
 * requested trader, and nothing a caller writes into the URL.
 *
 * Before this, the route painted `names`, `rois` and `scores` straight from
 * query parameters, so anyone could mint an arenafi.org comparison of invented
 * traders with a 99999% return. These tests run the route with the REAL reader
 * (lib/data/trader/share-rank.ts), the REAL publication policy and the REAL
 * cache headers; only identity resolution, the database client and the image
 * renderer are faked.
 */
import React from 'react'

let mockImageTree: React.ReactNode = null
const mockFrom = jest.fn()
const mockResolveIdentity = jest.fn()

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

/** What the database publishes, keyed by `source:source_trader_id`. */
const NAMES: Record<string, string> = {
  'binance_futures:trader-1': 'Real Alpha',
  'bybit:trader-2': 'Real Beta',
}

function viewRow(
  source: string,
  traderId: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const first = source === 'binance_futures'
  return {
    season_id: '90D',
    source,
    source_trader_id: traderId,
    rank: first ? 3 : 8,
    rank_change: 0,
    arena_score: first ? 91.5 : 77.2,
    roi: first ? 12.5 : -4.5,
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

type RowResult = { data: unknown; error: { message: string } | null }

/** Serve the view per (source, trader) the query filters on. */
function serveView(resultFor: (source: string, traderId: string, seasonId: string) => RowResult) {
  mockFrom.mockImplementation(() => {
    const filters: Record<string, string> = {}
    const chain: Record<string, jest.Mock> = {}
    chain.select = jest.fn(() => chain)
    chain.not = jest.fn(() => chain)
    chain.eq = jest.fn((field: string, value: string) => {
      filters[field] = value
      return chain
    })
    chain.maybeSingle = jest.fn(async () =>
      resultFor(filters.source, filters.source_trader_id, filters.season_id)
    )
    return chain
  })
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
    url: `https://arenafi.org/api/og/compare?${query}${query ? '&' : ''}${epoch}`,
  } as never) as Promise<Response>
}

const FORGED_FIGURES = 'names=Fake%20A,Fake%20B&rois=99999,88888&scores=100,100&pnls=9000000,1'
const FORGED = `${FORGED_FIGURES}&platforms=binance_futures,bybit`
const REAL = 'ids=trader-1,trader-2&platforms=binance_futures,bybit'

describe('/api/og/compare reads the published rows, not the URL', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockImageTree = null
    mockResolveIdentity.mockImplementation(
      async (_supabase: unknown, account: { handle: string; platform: string }) => {
        const name = NAMES[`${account.platform}:${account.handle}`]
        return name
          ? {
              status: 'found',
              identity: {
                platform: account.platform,
                traderKey: account.handle,
                handle: name,
                avatarUrl: null,
              },
            }
          : { status: 'not_found' }
      }
    )
    serveView((source, traderId) => ({ data: viewRow(source, traderId), error: null }))
  })

  it('audit request (fake names, rois=99999, scores=100, no identifiers) gets 404 and no image', async () => {
    const response = await get(FORGED)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
    expect(mockFrom).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('draws the database names and figures when the URL also carries forged ones', async () => {
    const response = await get(`${FORGED_FIGURES}&${REAL}&window=90d`)

    expect(response.status).toBe(200)
    expect(mockResolveIdentity).toHaveBeenCalledWith(expect.anything(), {
      handle: 'trader-1',
      platform: 'binance_futures',
    })
    expect(mockResolveIdentity).toHaveBeenCalledWith(expect.anything(), {
      handle: 'trader-2',
      platform: 'bybit',
    })
    expect(new Set(mockFrom.mock.calls.map(([relation]) => relation))).toEqual(
      new Set(['public_ranked_leaderboard'])
    )

    const text = collectText(mockImageTree)
    expect(text).toContain('Real Alpha')
    expect(text).toContain('Real Beta')
    expect(text).toContain('92') // arena score 91.5, rounded
    expect(text).toContain('77') // arena score 77.2, rounded
    expect(text).toContain(formatROI(12.5))
    expect(text).toContain(formatROI(-4.5))
    expect(text).toContain('90D')

    const joined = text.join('|')
    expect(joined).not.toContain('Fake')
    expect(text).not.toContain('100') // forged score
    expect(text).not.toContain(formatROI(99999))
    expect(text).not.toContain(formatROI(88888))
    expect(joined).not.toContain('99999')
    expect(joined).not.toContain('88888')
    expect(joined).not.toContain('9000000')
  })

  it('one requested trader the database does not know: 404 and no image', async () => {
    const response = await get(
      `${FORGED_FIGURES}&ids=trader-1,ghost&platforms=binance_futures,bybit`
    )

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('one requested trader not on the board in this window: 404 and no image', async () => {
    serveView((source, traderId) => ({
      data: source === 'bybit' ? null : viewRow(source, traderId, { season_id: '7D' }),
      error: null,
    }))

    const response = await get(`${REAL}&window=7d`)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it('answers 503, not a URL-built image, when a ranking read fails', async () => {
    serveView((source, traderId) =>
      source === 'bybit'
        ? { data: null, error: { message: 'canceling statement' } }
        : { data: viewRow(source, traderId), error: null }
    )

    const response = await get(`${FORGED_FIGURES}&${REAL}`)

    expect(response.status).toBe(503)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('answers 503 when identity resolution fails', async () => {
    mockResolveIdentity.mockResolvedValueOnce({ status: 'error' })

    const response = await get(REAL)

    expect(response.status).toBe(503)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it.each(['1y', 'all', '90', '7d;drop'])('rejects window=%s with 400', async (window) => {
    const response = await get(`${REAL}&window=${encodeURIComponent(window)}`)

    expect(response.status).toBe(400)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
  })

  it.each([
    ['more traders than the card holds', 'ids=a,b,c,d&platforms=bybit,bybit,bybit,bybit'],
    ['ids and platforms of different lengths', 'ids=a,b&platforms=bybit'],
    ['the same account twice', 'ids=a,a&platforms=bybit,bybit'],
    ['an empty identifier', 'ids=a,&platforms=bybit,bybit'],
  ])('rejects %s with 400', async (_label, query) => {
    const response = await get(query)

    expect(response.status).toBe(400)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
  })

  it('rejects a source the public ranking does not publish', async () => {
    const response = await get('ids=trader-1,x&platforms=binance_futures,not_a_source')

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(mockResolveIdentity).not.toHaveBeenCalled()
  })

  it('reads the site-wide 90D period when the link names no window', async () => {
    const seasons: string[] = []
    serveView((source, traderId, seasonId) => {
      seasons.push(seasonId)
      return { data: viewRow(source, traderId), error: null }
    })

    const response = await get(REAL)

    expect(response.status).toBe(200)
    expect(seasons).toEqual(['90D', '90D'])
  })

  it('an idle-window trader gets a card that says so, with no score or return', async () => {
    serveView((source, traderId) => ({
      data:
        source === 'bybit'
          ? viewRow(source, traderId, { idle_window: true, rank: 4012, arena_score: 0.01, roi: 0 })
          : viewRow(source, traderId),
      error: null,
    }))

    const response = await get(REAL)

    expect(response.status).toBe(200)
    const text = collectText(mockImageTree)
    expect(text).toContain('Real Beta')
    expect(text).toContain('No trading this period')
    expect(text).toContain('92') // the other trader keeps its figures
    expect(text.filter((value) => value === 'SCORE')).toHaveLength(1)
    expect(text.filter((value) => value === 'ROI')).toHaveLength(1)
    expect(text).not.toContain('4012')
  })

  it('traders of different rank boards get no card: 404', async () => {
    serveView((source, traderId) => ({
      data: viewRow(source, traderId, { rank_board: source === 'bybit' ? 'usdx' : null }),
      error: null,
    }))

    const response = await get(REAL)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
  })

  it('redirects to the current cache epoch before reading anything', async () => {
    const response = (await GET({
      url: `https://arenafi.org/api/og/compare?${REAL}&window=90d`,
    } as never)) as Response

    expect(response.status).toBe(307)
    expect(mockResolveIdentity).not.toHaveBeenCalled()
    expect(ImageResponse).not.toHaveBeenCalled()
  })
})
