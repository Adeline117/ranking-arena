/**
 * gate_futures profile capture contract against the recorded public
 * responses (live capture 2026-06-11). The real getProfile builds the page;
 * the real parser and the worker's capture path decide what is attested.
 *
 * detail-fut.json is ONE trader/detail response (leader 16553) that carries
 * the 7D, 30D and 90D stat blocks next to the lifetime block, so it is the
 * evidence for all three contracted windows. profit-chart-30.json and
 * position-composition-30.json answer the two per-TF requests of every
 * window; no attested metric reads them.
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
import { gateAdapter } from '../index'
import { parseGateProfile } from '../parsers'
import {
  GATE_FUTURES_PROFILE_CAPTURE,
  GATE_PROFILE_PROFIT_CHART_URL,
} from '../profile-capture-contract'

type Json = Record<string, unknown>

const TRADER = '16553'
const CYCLE: Record<RankingTimeframe, string> = { 7: 'seven', 30: 'month', 90: 'threemonth' }
const BLOCK: Record<RankingTimeframe, string> = {
  7: 'seven_profit',
  30: 'month_profit',
  90: 'three_month_profit',
}
const TRADES: Record<RankingTimeframe, number> = { 7: 23, 30: 59, 90: 178 }
const TIMEFRAMES = [7, 30, 90] as const

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json

/** The recorded trader/detail response (all windows in one answer). */
const detailResponse = (): Json => fixture('detail-fut.json')

const source = (meta: Json = {}): SourceRow =>
  ({
    id: 16,
    slug: 'gate_futures',
    adapter_slug: 'gate',
    product_type: 'futures',
    currency: 'USDT',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: {},
    leaderboard_url: 'https://www.gate.com/zh/copytrading',
    meta,
  }) as unknown as SourceRow

function fakeSession(detail: Json, requests: string[]): FetchSession {
  const answer = (url: string): Json => {
    const { pathname } = new URL(url)
    if (pathname.includes('/trader/detail/')) return detail
    if (pathname.endsWith('/profit_chart')) return fixture('profit-chart-30.json')
    if (pathname.endsWith('/position_composition')) return fixture('position-composition-30.json')
    throw new Error(`unexpected request ${url}`)
  }
  return {
    sourceSlug: 'gate_futures',
    page: async () => ({
      goto: async () => undefined,
      waitForLoadState: async () => undefined,
    }),
    pageFetch: async (template: { url: string }) => {
      requests.push(template.url)
      return { status: 200, json: JSON.parse(JSON.stringify(answer(template.url))) }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
}

/** Real getProfile, upstream answered by the fixtures. */
async function capture(
  timeframe: RankingTimeframe,
  detail: Json = detailResponse(),
  uid = TRADER,
  meta: Json = {}
): Promise<{ pages: RawPage[]; requests: string[] }> {
  const requests: string[] = []
  const bundle = await gateAdapter.getProfile!(
    fakeSession(detail, requests),
    source(meta),
    uid,
    timeframe
  )
  return { pages: bundle.pages, requests }
}

const ctx = { sourceSlug: 'gate_futures' }

describe('gate_futures profile capture contract', () => {
  it('is the registered contract of the source; gate_cfd has none', () => {
    expect(getProfileCaptureContract('gate_futures')).toBe(GATE_FUTURES_PROFILE_CAPTURE)
    expect(getProfileCaptureContract('gate_cfd')).toBeNull()
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(GATE_FUTURES_PROFILE_CAPTURE)).toBe(
      '0e570f2d8952a145d27483d7e93e5945cbbdd6c21be50dd94971db19d069b381'
    )
  })

  it('the recorded response carries a trade count per window, distinct from the lifetime one', () => {
    const data = detailResponse().data as Record<string, Json>
    const days: Record<RankingTimeframe, number> = { 7: 7, 30: 30, 90: 90 }
    for (const tf of TIMEFRAMES) {
      const block = data[BLOCK[tf]]
      expect(block.trade_num).toBe(TRADES[tf])
      // The block's own wins and losses add up to its trade count ...
      expect((block.win_num as number) + (block.loss_num as number)).toBe(TRADES[tf])
      // ... and its trades-per-day figure is that count over the window length.
      expect(Math.abs(Number(block.trading_frequency) - TRADES[tf] / days[tf])).toBeLessThan(0.01)
    }
    expect(new Set(TIMEFRAMES.map((tf) => data[BLOCK[tf]].trade_num)).size).toBe(3)
    expect(data.profit.trade_num).toBe(356)
    // Not values of the window in this response: identical in every block.
    for (const key of ['sharp_ratio', 'curr_follow_num']) {
      expect(new Set(TIMEFRAMES.map((tf) => data[BLOCK[tf]][key])).size).toBe(1)
      expect(data.profit[key]).toBe(data.seven_profit[key])
    }
  })

  it.each(TIMEFRAMES)('%sd: attests the trade count of that window block', async (tf) => {
    const { pages, requests } = await capture(tf)
    expect(pages).toHaveLength(1)
    expect(pages[0].url).toBe(
      `${GATE_PROFILE_PROFIT_CHART_URL}?sub_website_id=0&leader_id=${TRADER}&data_type=${CYCLE[tf]}`
    )
    // The page url is a request this bundle really made.
    expect(requests).toContain(pages[0].url)

    const result = expectProfileContractAttests({
      contract: GATE_FUTURES_PROFILE_CAPTURE,
      timeframe: tf,
      pages,
      parseProfile: parseGateProfile,
      ctx,
      exchangeTraderId: TRADER,
      metrics: ['total_positions'],
    })
    expect(result.manifest?.metrics).toEqual({
      total_positions: {
        endpoint: 'profile_bundle',
        path: ['detail', 'data', BLOCK[tf], 'trade_num'],
        raw_value: TRADES[tf],
        value: TRADES[tf],
      },
    })
    // Written but not attested (see the contract header).
    expect(result.parsed?.sharpe).toBe(3.56)
    expect(result.parsed?.copierCount).toBe(80)
    expect(result.parsed?.roi).not.toBeNull()
    expect(result.attestedMetrics).toEqual(['total_positions'])
  })

  it('fetches the detail response inside every call (no cross-attempt cache)', async () => {
    const requests: string[] = []
    const session = fakeSession(detailResponse(), requests)
    for (const tf of TIMEFRAMES) {
      await gateAdapter.getProfile!(session, source(), TRADER, tf)
    }
    expect(requests.filter((url) => url.includes('/trader/detail/'))).toHaveLength(3)
  })

  it('binds the trader and the window into the request projection', async () => {
    const projection = async (tf: RankingTimeframe, uid: string) =>
      runProfileContractFixture({
        contract: GATE_FUTURES_PROFILE_CAPTURE,
        timeframe: tf,
        pages: (await capture(tf, detailResponse(), uid)).pages,
        parseProfile: parseGateProfile,
        ctx,
      }).manifest?.requests[0].request_projection_sha256
    const base = await projection(30, TRADER)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection(30, '12345')).not.toBe(base)
    expect(await projection(7, TRADER)).not.toBe(base)
    expect(await projection(90, TRADER)).not.toBe(base)
  })

  it('a page of another window attests nothing', async () => {
    // A 30D page offered for a 7D attempt: the parser yields a 30D block only.
    const result = runProfileContractFixture({
      contract: GATE_FUTURES_PROFILE_CAPTURE,
      timeframe: 7,
      pages: (await capture(30)).pages,
      parseProfile: parseGateProfile,
      ctx,
    })
    expect(result.reasonCode).toBe('stats_block_missing')
    expect(result.attestedMetrics).toEqual([])
  })

  it('refuses a stored trade count the parser did not read from its window block', async () => {
    const { pages } = await capture(7)
    const result = runProfileContractFixture({
      contract: GATE_FUTURES_PROFILE_CAPTURE,
      timeframe: 7,
      pages,
      parseProfile: (payload, parseCtx) => {
        const profile = parseGateProfile(payload, parseCtx)
        // The 30D count of the same response instead of the 7D block's.
        return { ...profile, stats: profile.stats.map((s) => ({ ...s, totalPositions: 59 })) }
      },
      ctx,
    })
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('an incomplete or undeclared capture attests nothing', async () => {
    const run = (pages: RawPage[]) =>
      runProfileContractFixture({
        contract: GATE_FUTURES_PROFILE_CAPTURE,
        timeframe: 30,
        pages,
        parseProfile: parseGateProfile,
        ctx,
      })
    expect([run([]).terminalState, run([]).reasonCode]).toEqual(['partial', 'endpoint_missing'])
    const overridden = await capture(30, detailResponse(), TRADER, {
      endpoints: { profitChart: 'https://www.gate.com/apiw/v3/copy/leader/profit_chart' },
    })
    expect(run(overridden.pages).reasonCode).toBe('undeclared_endpoint')
    // No stats block (error envelope): nothing is attested.
    const noData = await capture(30, { code: 1, label: 'ERROR', message: 'error', data: null })
    expect(run(noData.pages).reasonCode).toBe('stats_block_missing')
  })

  it('a missing trade count is an honest absence', async () => {
    const detail = detailResponse()
    const data = { ...(detail.data as Record<string, Json>) }
    const block = { ...data.month_profit }
    delete block.trade_num
    const { pages } = await capture(30, { ...detail, data: { ...data, month_profit: block } })
    const result = expectProfileContractAttests({
      contract: GATE_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: parseGateProfile,
      ctx,
      metrics: [],
    })
    expect(result.parsed?.totalPositions).toBeNull()
  })
})
