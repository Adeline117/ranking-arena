/**
 * bitget_futures type 2 (UTA portfolio) profile capture contract against the
 * recorded in-page responses of 2026-12-17 (uta/details + uta/performance
 * 7/30/90 of one portfolio, identity fields replaced, metric values
 * untouched; plus the window values of all 12 sampled portfolios). The real
 * getProfile builds the page; the real parser and the worker's capture path
 * decide what is attested.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, RawPage, SourceRow } from '../../../core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import {
  getProfileCaptureContract,
  getProfileCaptureContractByName,
  profileCaptureContractSha256,
} from '../../../profile-capture/contract'
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '../../../profile-capture/test-helper'
import { bitgetAdapter } from '../index'
import { parseBitgetProfile } from '../parsers'
import {
  BITGET_FUTURES_CYCLE_DATA_URL,
  BITGET_FUTURES_PROFILE_CAPTURE,
} from '../futures-profile-capture-contract'
import {
  BITGET_FUTURES_UTA_PERFORMANCE_URL,
  BITGET_FUTURES_UTA_PROFILE_CAPTURE,
} from '../futures-uta-profile-capture-contract'

type Json = Record<string, unknown>
type Envelopes = { details: Json; performance: Json }

const TRADER = 'b0f00000000000000201'
const PORTFOLIO = '1500000000000000201'
const DETAILS_URL = 'https://www.bitget.com/v1/trigger/public/uta/details'
const CHART_URL = 'https://www.bitget.com/v1/trigger/public/uta/cycleChartData'

const read = <T>(name: string): T =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as T
const uta = (tf: RankingTimeframe) => read<Envelopes>(`uta-profile-capture-${tf}.json`)

interface WindowSample {
  sample: number
  tradingDays: number
  board30dProfitRate: string
  performance: Record<
    '7' | '30' | '90',
    { totalTrades: number; profitTrades: number; lossTrades: number; roi: string }
  >
}
const windows = read<{ samples: WindowSample[] }>('uta-performance-windows-20261217.json').samples

const source: SourceRow = {
  id: 3,
  slug: 'bitget_futures',
  exchange_id: 4,
  product_type: 'futures',
  trader_kind_scope: 'human',
  adapter_slug: 'bitget',
  leaderboard_url: 'https://www.bitget.com/zh-CN/copy-trading/futures',
  timeframes_native: [7, 30, 90],
  timeframes_derived: [],
  tf_label_map: {},
  expected_count: null,
  deep_profile_topn: 300,
  positions_topn: 100,
  profile_cache_ttl: '6 hours',
  copier_table_depth: 'top50',
  currency: 'USDT',
  page_size: 50,
  pagination_kind: 'numeric',
  cadence_tier_a: '4 hours',
  cadence_tier_b: '12 hours',
  cadence_tier_d: '1 hour',
  fetch_region: 'local',
  rate_budget_ms: 2_500,
  phase: 3,
  serving_mode: 'serving',
  status: 'active',
  meta: {},
}

const boardRow = (portfolio = PORTFOLIO, trader = TRADER): Json => ({
  type: 2,
  portfolioId: portfolio,
  traderUid: trader,
})

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  timeframe: RankingTimeframe,
  options: { trader?: string; portfolio?: string; served?: Envelopes } = {}
): Promise<{ pages: RawPage[]; requests: ReplayRequestTemplate[] }> {
  const requests: ReplayRequestTemplate[] = []
  const served = options.served ?? uta(timeframe)
  // A fresh session per capture: details is memoized per session.
  const session = {
    sourceSlug: source.slug,
    page: async () => ({ goto: async () => null, waitForLoadState: async () => null }),
    pageFetch: async (template: ReplayRequestTemplate) => {
      requests.push(template)
      const body =
        template.url === DETAILS_URL
          ? served.details
          : template.url === BITGET_FUTURES_UTA_PERFORMANCE_URL
            ? served.performance
            : { code: '200', data: {}, params: [] } // cycleChartData: not recorded
      return { status: 200, json: JSON.parse(JSON.stringify(body)) }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const trader = options.trader ?? TRADER
  const bundle = await bitgetAdapter.getProfile(session, source, trader, timeframe, null, {
    intent: 'scheduled_full',
    boardRow: boardRow(options.portfolio ?? PORTFOLIO, trader),
  })
  return { pages: bundle.pages, requests }
}

const ctx = { sourceSlug: 'bitget_futures' }
const run = (
  pages: readonly RawPage[],
  timeframe: RankingTimeframe = 30,
  contract = BITGET_FUTURES_UTA_PROFILE_CAPTURE
) =>
  runProfileContractFixture({
    contract,
    timeframe,
    pages,
    parseProfile: parseBitgetProfile,
    ctx,
    exchangeTraderId: TRADER,
  })

describe('bitget_futures type 2 (UTA) profile capture contract', () => {
  it('is a declared contract of bitget_futures next to the type 1 primary', () => {
    expect(
      getProfileCaptureContractByName('bitget_futures', 'bitget_futures_uta-profile-capture@1')
    ).toBe(BITGET_FUTURES_UTA_PROFILE_CAPTURE)
    expect(getProfileCaptureContract('bitget_futures')).toBe(BITGET_FUTURES_PROFILE_CAPTURE)
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(BITGET_FUTURES_UTA_PROFILE_CAPTURE)).toBe(
      '01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b'
    )
  })

  it('the adapter routes each account kind to its own contract', () => {
    const contractFor = bitgetAdapter.profileCaptureContractFor!
    expect(contractFor(source, null, boardRow())).toBe('bitget_futures_uta-profile-capture@1')
    expect(contractFor(source, { bitget_trader_type: 2, portfolio_id: PORTFOLIO }, null)).toBe(
      'bitget_futures_uta-profile-capture@1'
    )
    expect(contractFor(source, null, { type: 1, traderUid: TRADER })).toBe(
      'bitget_futures-profile-capture@1'
    )
  })

  it.each([
    [7, 9],
    [30, 56],
    [90, 67],
  ] as const)('%sd: attests the window trade count of the real request', async (tf, trades) => {
    const { pages, requests } = await capture(tf)
    expect(requests.map(({ url, method, body }) => ({ url, method, body }))).toEqual([
      { url: DETAILS_URL, method: 'POST', body: { portfolioId: PORTFOLIO } },
      {
        url: BITGET_FUTURES_UTA_PERFORMANCE_URL,
        method: 'POST',
        body: { portfolioId: PORTFOLIO, cycleTime: tf },
      },
      { url: CHART_URL, method: 'POST', body: { portfolioId: PORTFOLIO, cycleTime: tf } },
    ])
    expect(pages).toHaveLength(1)
    expect(pages[0].url).toBe(
      `${BITGET_FUTURES_UTA_PERFORMANCE_URL}?portfolioId=${PORTFOLIO}&cycleTime=${tf}`
    )

    const result = expectProfileContractAttests({
      contract: BITGET_FUTURES_UTA_PROFILE_CAPTURE,
      timeframe: tf,
      pages,
      parseProfile: parseBitgetProfile,
      ctx,
      exchangeTraderId: TRADER,
      metrics: ['total_positions'],
    })
    expect(result.manifest?.metrics).toEqual({
      total_positions: {
        endpoint: 'uta_performance',
        path: ['utaPerformance', 'data', 'totalTrades'],
        raw_value: trades,
        value: trades,
      },
    })
    expect(result.stored?.totalPositions).toBe(trades)
  })

  it('the recorded count is the window count (12 portfolios, 7/30/90)', () => {
    expect(windows).toHaveLength(12)
    for (const { performance: p, tradingDays, board30dProfitRate } of windows) {
      for (const block of Object.values(p)) {
        expect(block.totalTrades).toBe(block.profitTrades + block.lossTrades)
      }
      expect(p['7'].totalTrades).toBeLessThanOrEqual(p['30'].totalTrades)
      expect(p['30'].totalTrades).toBeLessThanOrEqual(p['90'].totalTrades)
      // A portfolio at most 30 days old: its 30D and 90D are both its lifetime.
      if (tradingDays <= 30) expect(p['30']).toEqual(p['90'])
      // The response does not echo the window; the 30D roi is the 30D board's.
      expect(Number(p['30'].roi)).toBe(Number(board30dProfitRate))
    }
    // The count follows cycleTime for the older portfolios.
    const older = windows.filter((sample) => sample.tradingDays > 30)
    expect(older.length).toBeGreaterThan(0)
    for (const { performance: p } of older) {
      expect(new Set([p['7'].totalTrades, p['30'].totalTrades, p['90'].totalTrades]).size).toBe(3)
    }
  })

  it('binds the portfolio and the window into the request projection', async () => {
    const projection = async (tf: RankingTimeframe, portfolio = PORTFOLIO) =>
      run((await capture(tf, { portfolio, served: uta(30) })).pages, tf).manifest?.requests[0]
        .request_projection_sha256
    // The same 30-day response served for each request: only the request
    // identity (window, portfolio) differs, and so does the projection.
    const base = await projection(30)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection(90)).not.toBe(base)
    expect(await projection(30, '1500000000000000299')).not.toBe(base)
  })

  it('refuses a portfolio whose details name another trader', async () => {
    await expect(capture(30, { trader: 'b0f00000000000000999' })).rejects.toThrow(
      'belongs to b0f00000000000000201, not b0f00000000000000999'
    )
  })

  it('does not attest a count the parser rounded (fails closed)', async () => {
    const { pages } = await capture(30)
    const payload = JSON.parse(JSON.stringify(pages[0].payload)) as Json
    ;((payload.utaPerformance as Json).data as Json).totalTrades = 56.5
    const result = run([{ ...pages[0], payload }], 30)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('a page of another window is not attested for this one', async () => {
    const { pages } = await capture(7)
    const result = run(pages, 30)
    expect(result.terminalState).not.toBe('complete')
    expect(result.attestedMetrics).toEqual([])
  })

  it('each contract refuses the other kind of page', async () => {
    const { pages } = await capture(30)
    const underV1 = run(pages, 30, BITGET_FUTURES_PROFILE_CAPTURE)
    expect(underV1.terminalState).toBe('processing_failed')
    expect(underV1.reasonCode).toBe('undeclared_endpoint')
    const typeOnePage: RawPage = {
      ...pages[0],
      url: `${BITGET_FUTURES_CYCLE_DATA_URL}?triggerUserId=${TRADER}&cycleTime=30`,
    }
    const underUta = run([typeOnePage], 30)
    expect(underUta.terminalState).toBe('processing_failed')
    expect(underUta.reasonCode).toBe('undeclared_endpoint')
  })
})
