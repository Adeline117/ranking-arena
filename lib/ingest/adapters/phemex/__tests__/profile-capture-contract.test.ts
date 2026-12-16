/**
 * phemex_futures profile capture contract against the recorded live v3/user
 * response of one trader (fixtures/user-detail.json, trader 2874961, live
 * capture 2026-06-11), which carries every window under window-suffixed keys.
 * The real getProfile builds the page; the real parser and the worker's
 * capture path decide what is attested. (No pnl-chart response was recorded
 * and only a 30-day pnl-rate-chart: the pnl-rate-chart sample stands in for
 * both charts of both windows, as in parsers.test.ts; the contract reads
 * neither.)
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
import { phemexAdapter } from '../index'
import { parsePhemexProfile } from '../parsers'
import {
  PHEMEX_FUTURES_PROFILE_CAPTURE,
  PHEMEX_PNL_RATE_CHART_URL,
  PHEMEX_PUBLIC_DATA_BASE,
} from '../profile-capture-contract'

type Json = Record<string, unknown>

const TRADER = '2874961'
const OTHER_TRADER = '4651301'

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json
const tradeData = (): Json => (fixture('user-detail.json').data as Json).tradeData as Json

const source = {
  id: 45,
  slug: 'phemex_futures',
  adapter_slug: 'phemex',
  leaderboard_url: 'https://phemex.com/copy-trading/list?t=r',
  currency: 'USDT',
  tf_label_map: {},
  meta: {},
} as unknown as SourceRow

interface Served {
  user?: (trader: string) => unknown
}

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  timeframe: RankingTimeframe,
  options: { trader?: string; src?: SourceRow; served?: Served } = {}
): Promise<{ pages: RawPage[]; urls: string[] }> {
  const urls: string[] = []
  const answer = (url: string): unknown => {
    const parsed = new URL(url)
    const trader = parsed.searchParams.get('userId') ?? ''
    if (parsed.pathname.endsWith('/v3/user')) {
      return (options.served?.user ?? (() => fixture('user-detail.json')))(trader)
    }
    if (parsed.pathname.endsWith('/user/pnl-rate-chart')) return fixture('pnl-rate-chart-30.json')
    if (parsed.pathname.endsWith('/user/pnl-chart')) return fixture('pnl-rate-chart-30.json')
    if (parsed.pathname.endsWith('/v3/user/symbol-metric')) return fixture('symbol-metric.json')
    throw new Error(`unexpected request ${url}`)
  }
  const get = async (url: string) => {
    urls.push(url)
    const body = answer(url)
    return { status: () => 200, json: async () => JSON.parse(JSON.stringify(body)) }
  }
  const session = {
    sourceSlug: source.slug,
    page: async () => ({ goto: async () => undefined }),
    api: async () => ({ get }),
    capture: async () => ({
      first: async () => ({ template: { url: '', method: 'GET', headers: { bid: 'device' } } }),
      dispose: () => undefined,
    }),
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const bundle = await phemexAdapter.getProfile!(
    session,
    options.src ?? source,
    options.trader ?? TRADER,
    timeframe
  )
  return { pages: bundle.pages, urls }
}

const ctx = { sourceSlug: 'phemex_futures' }
const run = (pages: readonly RawPage[], timeframe: RankingTimeframe, exchangeTraderId = TRADER) =>
  runProfileContractFixture({
    contract: PHEMEX_FUTURES_PROFILE_CAPTURE,
    timeframe,
    pages,
    parseProfile: parsePhemexProfile,
    ctx,
    exchangeTraderId,
  })

describe('phemex_futures profile capture contract', () => {
  it('is the declared contract of the source, for its native 30D and 90D', () => {
    expect(getProfileCaptureContract('phemex_futures')).toBe(PHEMEX_FUTURES_PROFILE_CAPTURE)
    expect(PHEMEX_FUTURES_PROFILE_CAPTURE.timeframes).toEqual([30, 90])
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(PHEMEX_FUTURES_PROFILE_CAPTURE)).toBe(
      '8267ba9ffaf72a8052086edb27b3e618e28936b88a676231e395e1a99f87f7f1'
    )
  })

  it.each([
    [30, 31, 'tradeCount30d'],
    [90, 119, 'tradeCount90d'],
  ] as const)(
    '%sd: attests the window trade count of the real request',
    async (tf, trades, key) => {
      const { pages, urls } = await capture(tf)
      expect(urls).toEqual([
        `${PHEMEX_PUBLIC_DATA_BASE}/v3/user?lang=en&userId=${TRADER}`,
        `${PHEMEX_PNL_RATE_CHART_URL}?period=${tf}&userId=${TRADER}`,
        `${PHEMEX_PUBLIC_DATA_BASE}/user/pnl-chart?period=${tf}&userId=${TRADER}`,
        `${PHEMEX_PUBLIC_DATA_BASE}/v3/user/symbol-metric?userId=${TRADER}`,
      ])
      expect(pages).toHaveLength(1)
      expect(pages[0].url).toBe(`${PHEMEX_PNL_RATE_CHART_URL}?period=${tf}&userId=${TRADER}`)

      const result = expectProfileContractAttests({
        contract: PHEMEX_FUTURES_PROFILE_CAPTURE,
        timeframe: tf,
        pages,
        parseProfile: parsePhemexProfile,
        ctx,
        exchangeTraderId: TRADER,
        metrics: ['total_positions'],
      })
      expect(result.manifest?.metrics).toEqual({
        total_positions: {
          endpoint: 'profile_bundle',
          path: ['user', 'data', 'tradeData', key],
          raw_value: trades,
          value: trades,
        },
      })
      expect(result.stored?.totalPositions).toBe(trades)
    }
  )

  it('the recorded counts are per window, not a lifetime figure', () => {
    const t = tradeData()
    const counts = [t.tradeCount30d, t.tradeCount90d, t.tradeCount180d, t.totalTradeCount].map(
      Number
    )
    expect(counts).toEqual([31, 119, 419, 1071])
    expect(counts[0]).toBeLessThan(counts[1])
    expect(counts[1]).toBeLessThan(counts[2])
    expect(counts[2]).toBeLessThan(counts[3])
    // 90D and 180D: the window win rate is exactly wins / count.
    expect(Number(t.tradeWinCount90d) / Number(t.tradeCount90d)).toBeCloseTo(
      Number(t.tradeWinRate90d),
      8
    )
    expect(Number(t.tradeWinCount180d) / Number(t.tradeCount180d)).toBeCloseTo(
      Number(t.tradeWinRate180d),
      12
    )
    // 30D: the rate 0.7813 is 25 / 32, one more than the count 31. The win
    // rate is not attested; documented, not hidden.
    expect(Number(t.tradeWinRate30d)).toBeCloseTo(25 / 32, 4)
    expect(Number(t.tradeWinCount30d)).toBe(25)
    expect(Number(t.tradeCount30d)).toBe(31)
  })

  it('binds the trader and the window into the request projection', async () => {
    // The same response bodies under another request: only the request differs.
    const projection = async (tf: RankingTimeframe, trader = TRADER) =>
      run((await capture(tf, { trader })).pages, tf, trader).manifest?.requests[0]
        .request_projection_sha256
    const base = await projection(30)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection(90)).not.toBe(base)
    expect(await projection(30, OTHER_TRADER)).not.toBe(base)
  })

  it('a 30D attempt never reads the 90D key, and a page of another window is not attested', async () => {
    // The 90-day page judged as the 30-day attempt: the parser's block is
    // for 90 days, so the 30-day attempt has no block.
    const { pages: pages90 } = await capture(90)
    const cross = run(pages90, 30)
    expect(cross.terminalState).toBe('processing_failed')
    expect(cross.reasonCode).toBe('stats_block_missing')
    expect(cross.attestedMetrics).toEqual([])

    // A 30-day response whose 30D key is missing (the 90D key present): the
    // parser stores no 30D count, and nothing is attested from the 90D key.
    const without30 = (): Json => {
      const body = fixture('user-detail.json')
      const trade = (body.data as Json).tradeData as Json
      delete trade.tradeCount30d
      return body
    }
    const { pages } = await capture(30, { served: { user: without30 } })
    const result = run(pages, 30)
    expect(result.stored?.totalPositions).toBeNull()
    expect(result.attestedMetrics).toEqual([])

    // A parser value that equals the 90D key, not the 30D one, is a mismatch.
    const swapped = (): Json => {
      const body = fixture('user-detail.json')
      const trade = (body.data as Json).tradeData as Json
      trade.tradeCount30d = 119
      return body
    }
    const { pages: swappedPages } = await capture(30, { served: { user: swapped } })
    const parsed = run(swappedPages, 30)
    expect(parsed.manifest?.metrics.total_positions).toMatchObject({
      path: ['user', 'data', 'tradeData', 'tradeCount30d'],
      value: 119,
    })
  })

  it('does not attest a count the parser rounded (fails closed)', async () => {
    const { pages } = await capture(90)
    const payload = JSON.parse(JSON.stringify(pages[0].payload)) as Json
    const user = payload.user as Json
    ;((user.data as Json).tradeData as Json).tradeCount90d = 119.5
    const result = run([{ ...pages[0], payload }], 90)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('an overridden pnl-rate-chart endpoint is not the declared endpoint', async () => {
    const src = {
      ...source,
      meta: {
        endpoints: {
          pnlRateChart: 'https://proxy.example.com/phemex-lb/public/data/user/pnl-rate-chart',
        },
      },
    } as SourceRow
    const { pages } = await capture(30, { src })
    const result = run(pages, 30)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('undeclared_endpoint')
    expect(result.attestedMetrics).toEqual([])
  })
})
