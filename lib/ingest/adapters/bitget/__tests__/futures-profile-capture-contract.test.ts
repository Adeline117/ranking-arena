/**
 * bitget_futures profile capture contract against the recorded live responses
 * of one type 1 trader (traderDetailPageV2 + cycleData 7/30/90, captured
 * 2026-06-11). The real getProfile builds the page; the real parser and the
 * worker's capture path decide what is attested.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, RawPage, SourceRow } from '../../../core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import {
  getProfileCaptureContract,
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

type Json = Record<string, unknown>

const TRADER = 'bab34a7e8ab13d51a695'
const DETAIL_URL = 'https://www.bitget.com/v1/trigger/trace/public/traderDetailPageV2'
const UTA_PERFORMANCE_URL = 'https://www.bitget.com/v1/trigger/public/uta/performance'

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json
const cycle = (tf: RankingTimeframe) => fixture(`profile-cycle-${tf}.json`)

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

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  timeframe: RankingTimeframe,
  options: { trader?: string; meta?: Json | null; boardRow?: Json | null; served?: Json } = {}
): Promise<{ pages: RawPage[]; requests: ReplayRequestTemplate[] }> {
  const requests: ReplayRequestTemplate[] = []
  const served = options.served ?? cycle(timeframe)
  const session = {
    sourceSlug: source.slug,
    page: async () => ({ goto: async () => null, waitForLoadState: async () => null }),
    pageFetch: async (template: ReplayRequestTemplate) => {
      requests.push(template)
      const body =
        template.url === DETAIL_URL
          ? fixture('profile-detail-v2.json')
          : template.url === BITGET_FUTURES_CYCLE_DATA_URL
            ? served
            : template.url === UTA_PERFORMANCE_URL
              ? fixture('uta-performance-30.json')
              : template.url.endsWith('/uta/details')
                ? fixture('uta-details.json')
                : fixture('uta-cycle-chart-30.json')
      return { status: 200, json: JSON.parse(JSON.stringify(body)) }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const bundle = await bitgetAdapter.getProfile(
    session,
    source,
    options.trader ?? TRADER,
    timeframe,
    options.meta === undefined ? { bitget_trader_type: 1 } : options.meta,
    { intent: 'scheduled_full', boardRow: options.boardRow ?? null }
  )
  return { pages: bundle.pages, requests }
}

const ctx = { sourceSlug: 'bitget_futures' }
const run = (
  pages: readonly RawPage[],
  timeframe: RankingTimeframe = 30,
  exchangeTraderId = TRADER
) =>
  runProfileContractFixture({
    contract: BITGET_FUTURES_PROFILE_CAPTURE,
    timeframe,
    pages,
    parseProfile: parseBitgetProfile,
    ctx,
    exchangeTraderId,
  })

describe('bitget_futures profile capture contract', () => {
  it('is the declared contract of the source', () => {
    expect(getProfileCaptureContract('bitget_futures')).toBe(BITGET_FUTURES_PROFILE_CAPTURE)
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(BITGET_FUTURES_PROFILE_CAPTURE)).toBe(
      '2f3be0a49c345bd56f6848745cad60fec17eb25f5594876ded9671b65fd41d76'
    )
  })

  it.each([
    [7, 219],
    [30, 447],
    [90, 1073],
  ] as const)('%sd: attests the window trade count of the real request', async (tf, trades) => {
    const { pages, requests } = await capture(tf)
    expect(requests.map(({ url, method, body }) => ({ url, method, body }))).toEqual([
      { url: DETAIL_URL, method: 'POST', body: { traderUid: TRADER } },
      {
        url: BITGET_FUTURES_CYCLE_DATA_URL,
        method: 'POST',
        body: { triggerUserId: TRADER, cycleTime: tf },
      },
    ])
    expect(pages).toHaveLength(1)
    expect(pages[0].url).toBe(
      `${BITGET_FUTURES_CYCLE_DATA_URL}?triggerUserId=${TRADER}&cycleTime=${tf}`
    )

    const result = expectProfileContractAttests({
      contract: BITGET_FUTURES_PROFILE_CAPTURE,
      timeframe: tf,
      pages,
      parseProfile: parseBitgetProfile,
      ctx,
      exchangeTraderId: TRADER,
      metrics: ['total_positions'],
    })
    expect(result.manifest?.metrics).toEqual({
      total_positions: {
        endpoint: 'cycle_data',
        path: ['cycleData', 'data', 'statisticsDTO', 'totalTrades'],
        raw_value: trades,
        value: trades,
      },
    })
    expect(result.stored?.totalPositions).toBe(trades)
  })

  it('the recorded count is the window count, not a lifetime figure', () => {
    const blocks = ([7, 30, 90] as const).map(
      (tf) => (cycle(tf).data as Json).statisticsDTO as Json
    )
    for (const st of blocks) {
      const lsr = st.longShortRatio as Json
      expect(st.totalTrades).toBe(Number(st.profitTrades) + Number(st.lossTrades))
      expect(st.totalTrades).toBe(Number(lsr.longOrder) + Number(lsr.shortOrder))
    }
    expect(new Set(blocks.map((st) => st.totalTrades)).size).toBe(3)
  })

  it('binds the trader and the window into the request projection', async () => {
    const projection = async (tf: RankingTimeframe, trader = TRADER) =>
      run((await capture(tf, { trader, served: cycle(30) })).pages, tf, trader).manifest
        ?.requests[0].request_projection_sha256
    const base = await projection(30)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection(90)).not.toBe(base)
    expect(await projection(30, 'b0f00000000000000099')).not.toBe(base)
  })

  it('does not attest a count the parser rounded (fails closed)', async () => {
    // The parser rounds; a fractional upstream value differs from the stored
    // one, so the whole capture is a projection mismatch.
    const { pages } = await capture(30)
    const payload = JSON.parse(JSON.stringify(pages[0].payload)) as Json
    ;((payload.cycleData as Json).data as Json).statisticsDTO = {
      ...(((payload.cycleData as Json).data as Json).statisticsDTO as Json),
      totalTrades: 447.5,
    }
    const result = run([{ ...pages[0], payload }], 30)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('a page of another window is not attested for this one', async () => {
    // The 7-day request's page judged as the 30-day attempt: the parser's
    // block is for 7 days, so the 30-day attempt has no block.
    const { pages } = await capture(7)
    const result = run(pages, 30)
    expect(result.terminalState).not.toBe('complete')
    expect(result.attestedMetrics).toEqual([])
  })

  it('a UTA portfolio (type 2) is not covered by @1: its capture attests nothing', async () => {
    // Type 2 follows its own contract (futures-uta-profile-capture-contract.ts);
    // judged under @1 its page is an undeclared endpoint.
    const utaTrader = 'beb24d718eb23b54ac91' // uta-details.json traderAccountId
    const { pages, requests } = await capture(30, {
      trader: utaTrader,
      meta: null,
      boardRow: { type: 2, portfolioId: '1446487090121363456', traderUid: utaTrader },
    })
    expect(requests.some((request) => request.url === UTA_PERFORMANCE_URL)).toBe(true)
    const result = run(pages, 30, utaTrader)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('undeclared_endpoint')
    expect(result.attestedMetrics).toEqual([])
  })

  it("requests the window's ranked account from the board row", async () => {
    // traders.meta last saw the trader's UTA portfolio; the 30-day board row
    // ranks the type 1 account, so the trace family is read and attested.
    const { pages, requests } = await capture(30, {
      meta: { bitget_trader_type: 2, portfolio_id: '1446487090121363456' },
      boardRow: { type: 1, traderUid: TRADER },
    })
    expect(requests.map((request) => request.url)).toEqual([
      DETAIL_URL,
      BITGET_FUTURES_CYCLE_DATA_URL,
    ])
    expect(run(pages, 30).attestedMetrics).toEqual(['total_positions'])
  })
})
