/**
 * btcc_futures profile capture contract against recorded public responses
 * (traderHomePage info / profitInfo and the 7D gain / profit / tradeAmount /
 * symbolRate of one trader, live capture 2026-06-11). The real getProfile
 * builds the page; the real parser and the worker's capture path decide what
 * is attested.
 *
 * Only the 7D window has a recorded capture. The 30D / 90D cases serve the
 * same recorded envelopes to a 30 / 90 request: they prove the request
 * binding and the declared paths, not BTCC's per-window values.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, RawPage, SourceRow } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
} from '../../../profile-capture/contract'
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '../../../profile-capture/test-helper'
import { btccAdapter } from '../index'
import { parseBtccProfile } from '../parsers'
import { BTCC_FUTURES_PROFILE_CAPTURE, BTCC_PROFILE_GAIN_URL } from '../profile-capture-contract'

type Json = Record<string, unknown>
type Envelopes = Record<
  'info' | 'profitInfo' | 'gain' | 'profit' | 'tradeAmount' | 'symbolRate',
  Json
>

const TRADER = '1941565'

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json

function recorded(): Envelopes {
  return {
    info: fixture('info.json'),
    profitInfo: fixture('profit-info.json'),
    gain: fixture('gain-7.json'),
    profit: fixture('profit-7.json'),
    tradeAmount: fixture('trade-amount-7.json'),
    symbolRate: fixture('symbol-rate-7.json'),
  }
}

const source = (meta: Json = {}): SourceRow =>
  ({
    id: 23,
    slug: 'btcc_futures',
    adapter_slug: 'btcc',
    product_type: 'futures',
    currency: 'USDT',
    timeframes_native: [30],
    timeframes_derived: [7, 90],
    tf_label_map: {},
    meta,
  }) as unknown as SourceRow

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  timeframe: RankingTimeframe,
  served: Envelopes = recorded(),
  trader = TRADER,
  meta: Json = {}
): Promise<{ pages: RawPage[]; bodies: Array<{ url: string; data?: unknown }> }> {
  const bodies: Array<{ url: string; data?: unknown }> = []
  const answer = (url: string): Json => {
    const name = new URL(url).pathname.split('/').pop() as keyof Envelopes
    const body = served[name]
    if (!body) throw new Error(`unexpected request ${url}`)
    return JSON.parse(JSON.stringify(body)) as Json
  }
  const api = {
    get: async (url: string) => {
      bodies.push({ url })
      return { status: () => 200, json: async () => answer(url) }
    },
    post: async (url: string, options?: { data?: unknown }) => {
      bodies.push({ url, data: options?.data })
      return { status: () => 200, json: async () => answer(url) }
    },
  }
  const session = {
    sourceSlug: 'btcc_futures',
    api: async () => api,
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const bundle = await btccAdapter.getProfile!(session, source(meta), trader, timeframe)
  return { pages: bundle.pages, bodies }
}

const ctx = { sourceSlug: 'btcc_futures' }

describe('btcc_futures profile capture contract', () => {
  it('is the registered contract of the source', () => {
    expect(getProfileCaptureContract('btcc_futures')).toBe(BTCC_FUTURES_PROFILE_CAPTURE)
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(BTCC_FUTURES_PROFILE_CAPTURE)).toBe(
      '150fa07a05902a962be1de28085405d0f1f8e21a07586001db29ff4eb32eca19'
    )
  })

  it('7d: attests the window ROI and PnL of the recorded capture', async () => {
    const { pages, bodies } = await capture(7)
    expect(pages).toHaveLength(1)
    expect(pages[0].url).toBe(`${BTCC_PROFILE_GAIN_URL}?reportType=7&traderId=${TRADER}`)
    // The page url carries exactly the body identity of the window requests.
    expect(
      bodies.filter((request) => request.data !== undefined).map((request) => request.data)
    ).toEqual(Array(4).fill({ reportType: 7, traderId: Number(TRADER) }))

    const result = expectProfileContractAttests({
      contract: BTCC_FUTURES_PROFILE_CAPTURE,
      timeframe: 7,
      pages,
      parseProfile: parseBtccProfile,
      ctx,
      exchangeTraderId: TRADER,
      metrics: ['pnl', 'roi'],
    })
    expect(result.manifest?.metrics).toEqual({
      // Last of the 7 daily points (2026-06-11), the window's cumulative ROI.
      roi: {
        endpoint: 'profile_bundle',
        path: ['profit', 'data', 6, 'dayTotalProfitRate'],
        raw_value: 235.01,
        value: 235.01,
      },
      pnl: {
        endpoint: 'profile_bundle',
        path: ['gain', 'data', 'totalNetProfit'],
        raw_value: 27321.05,
        value: 27321.05,
      },
    })
    // The window PnL is the series' last cumulative PnL, not the all-time one.
    const profit = recorded().profit.data as Array<Json>
    expect(profit[profit.length - 1].dayTotalProfit).toBe(27321.05)
    expect((recorded().profitInfo.data as Json).totalNetProfit).toBe(35392.5)
    // The lifetime win rate is written but never attested as a window value.
    expect(result.parsed?.winRate).toBe(93.8)
    expect(result.attestedMetrics).not.toContain('win_rate')
  })

  it.each([30, 90] as const)(
    '%sd: binds the requested window and reads the declared paths',
    async (tf) => {
      const { pages } = await capture(tf)
      expect(pages[0].url).toBe(`${BTCC_PROFILE_GAIN_URL}?reportType=${tf}&traderId=${TRADER}`)
      const result = expectProfileContractAttests({
        contract: BTCC_FUTURES_PROFILE_CAPTURE,
        timeframe: tf,
        pages,
        parseProfile: parseBtccProfile,
        ctx,
        exchangeTraderId: TRADER,
        metrics: ['pnl', 'roi'],
      })
      expect(result.manifest?.timeframe).toBe(tf)
    }
  )

  it('binds the trader and the window into the request projection', async () => {
    const projection = async (trader: string, tf: RankingTimeframe) =>
      runProfileContractFixture({
        contract: BTCC_FUTURES_PROFILE_CAPTURE,
        timeframe: tf,
        pages: (await capture(tf, recorded(), trader)).pages,
        parseProfile: parseBtccProfile,
        ctx,
      }).manifest?.requests[0].request_projection_sha256
    const base = await projection(TRADER, 7)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection('2812898', 7)).not.toBe(base)
    expect(await projection(TRADER, 90)).not.toBe(base)
  })

  it('an incomplete or undeclared capture attests nothing', async () => {
    const run = (pages: RawPage[]) =>
      runProfileContractFixture({
        contract: BTCC_FUTURES_PROFILE_CAPTURE,
        timeframe: 7,
        pages,
        parseProfile: parseBtccProfile,
        ctx,
      })
    expect([run([]).terminalState, run([]).reasonCode]).toEqual(['partial', 'endpoint_missing'])
    const overridden = await capture(7, recorded(), TRADER, {
      endpoints: { profileBase: 'https://www.btcc.com/documentary/v2/traderHomePage' },
    })
    expect(run(overridden.pages).reasonCode).toBe('undeclared_endpoint')
    // No gain block: the parser builds no stats, so nothing is attested.
    const noGain = await capture(7, { ...recorded(), gain: { code: 200, data: null } })
    expect(run(noGain.pages).reasonCode).toBe('stats_block_missing')
  })

  it('an empty daily series leaves ROI an honest absence', async () => {
    const served = recorded()
    const { pages } = await capture(7, { ...served, profit: { ...served.profit, data: [] } })
    const result = expectProfileContractAttests({
      contract: BTCC_FUTURES_PROFILE_CAPTURE,
      timeframe: 7,
      pages,
      parseProfile: parseBtccProfile,
      ctx,
      metrics: ['pnl'],
    })
    expect(result.parsed?.roi).toBeNull()
  })

  it('refuses a stored ROI the parser did not read from the last daily point', async () => {
    const { pages } = await capture(7)
    const result = runProfileContractFixture({
      contract: BTCC_FUTURES_PROFILE_CAPTURE,
      timeframe: 7,
      pages,
      parseProfile: (payload, parseCtx) => {
        const profile = parseBtccProfile(payload, parseCtx)
        // The first day's ROI instead of the window's last.
        return { ...profile, stats: profile.stats.map((s) => ({ ...s, roi: 62.76 })) }
      },
      ctx,
    })
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })
})
