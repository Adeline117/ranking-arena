/**
 * okx_futures / okx_spot profile capture contracts against the recorded public
 * profile bundle (public-stats + public-pnl + public-preference-currency of one
 * lead trader, 30D, live capture 2026-06-12). The real getProfile builds the
 * page; the real parser and the worker's capture path decide what is attested.
 *
 * Only the 30D window has a recorded capture. The 7D / 90D cases serve the
 * same recorded envelopes to a lastDays=1 / 3 request: they prove the request
 * binding and the declared paths, not OKX's per-window values.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, RawPage, SourceRow } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
  type ProfileCaptureContract,
} from '../../../profile-capture/contract'
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '../../../profile-capture/test-helper'
import { okxAdapter } from '../index'
import { parseOkxProfile } from '../parsers'
import { OKX_FUTURES_PROFILE_CAPTURE, OKX_SPOT_PROFILE_CAPTURE } from '../profile-capture-contract'

type Json = Record<string, unknown>
type Envelope = { code: string; data: Json[]; msg?: string }
type Envelopes = { stats: Envelope; pnl: Envelope; preference: Envelope }

const UNIQUE_CODE = 'F503A5D5F1F6989F'
const LAST_DAYS: Record<RankingTimeframe, string> = { 7: '1', 30: '2', 90: '3' }

function recorded(): Envelopes {
  const bundle = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'profile-bundle.json'), 'utf8')
  ) as Envelopes & { timeframe: number }
  return { stats: bundle.stats, pnl: bundle.pnl, preference: bundle.preference }
}

function source(board: 'futures' | 'spot', meta: Json = {}): SourceRow {
  return {
    id: board === 'spot' ? 35 : 34,
    slug: board === 'spot' ? 'okx_spot' : 'okx_futures',
    exchange_id: 9,
    product_type: board,
    trader_kind_scope: 'human',
    adapter_slug: 'okx',
    leaderboard_url: null,
    timeframes_native: [90],
    timeframes_derived: [7, 30],
    tf_label_map: {},
    expected_count: 200,
    deep_profile_topn: 100,
    positions_topn: 100,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'top10',
    currency: 'USDT',
    page_size: 20,
    pagination_kind: 'numeric',
    cadence_tier_a: '4 hours',
    cadence_tier_b: '12 hours',
    cadence_tier_d: '1 hour',
    fetch_region: 'local',
    rate_budget_ms: 500,
    phase: 3,
    serving_mode: 'serving',
    status: 'active',
    meta: { inst_type: board === 'spot' ? 'SPOT' : 'SWAP', ...meta },
  }
}

const realFetch = global.fetch
afterEach(() => {
  global.fetch = realFetch
})

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  board: 'futures' | 'spot',
  timeframe: RankingTimeframe,
  served: Envelopes = recorded(),
  code = UNIQUE_CODE,
  meta: Json = {}
): Promise<{ pages: RawPage[]; requested: string[] }> {
  const requested: string[] = []
  global.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    requested.push(url)
    const path = new URL(url).pathname
    const body = path.endsWith('/public-stats')
      ? served.stats
      : path.endsWith('/public-pnl')
        ? served.pnl
        : served.preference
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }
  }) as unknown as typeof fetch
  // A fresh session per capture: preference-currency is memoized per session.
  const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as unknown as FetchSession
  const bundle = await okxAdapter.getProfile(session, source(board, meta), code, timeframe, null, {
    intent: 'scheduled_full',
  })
  return { pages: bundle.pages, requested }
}

const BOARDS: Array<['futures' | 'spot', ProfileCaptureContract, string, string]> = [
  [
    'futures',
    OKX_FUTURES_PROFILE_CAPTURE,
    'SWAP',
    '5ec0a24250d1831670fb21b667ed6f55edb067fa60e5e4dfe94cb837cee6cde9',
  ],
  [
    'spot',
    OKX_SPOT_PROFILE_CAPTURE,
    'SPOT',
    'd91877f0834bc803e128b34f475018a90dc2c0b570d2989347c0ef1040e4a99b',
  ],
]

describe.each(BOARDS)('okx_%s profile capture contract', (board, contract, instType, sha) => {
  const ctx = { sourceSlug: contract.sourceSlug }

  it('is the registered contract of the source', () => {
    expect(getProfileCaptureContract(contract.sourceSlug)).toBe(contract)
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(contract)).toBe(sha)
  })

  it('30d: attests the newest cumulative ROI and PnL of the recorded bundle', async () => {
    const { pages, requested } = await capture(board, 30)
    const statsUrl =
      `https://www.okx.com/api/v5/copytrading/public-stats?instType=${instType}` +
      `&uniqueCode=${UNIQUE_CODE}&lastDays=2`
    expect(pages.map((page) => page.url)).toEqual([statsUrl])
    // public-pnl is fetched with the same three identity parameters.
    expect(requested).toContain(statsUrl.replace('/public-stats?', '/public-pnl?'))

    const result = expectProfileContractAttests({
      contract,
      timeframe: 30,
      pages,
      parseProfile: parseOkxProfile,
      ctx,
      exchangeTraderId: UNIQUE_CODE,
      metrics: ['pnl', 'roi'],
    })
    expect(result.manifest?.metrics).toEqual({
      roi: {
        endpoint: 'profile_bundle',
        path: ['pnl', 'data', 0, 'pnlRatio'],
        raw_value: '4.6204',
        value: expect.closeTo(462.04, 9),
      },
      pnl: {
        endpoint: 'profile_bundle',
        path: ['pnl', 'data', 0, 'pnl'],
        raw_value: '94276.3037625112458876',
        value: expect.closeTo(94276.30376251125, 6),
      },
    })
    // data[0] is the newest point of the window; the oldest is the 0 start.
    const points = recorded().pnl.data
    const newest = Math.max(...points.map((point) => Number(point.beginTs)))
    expect(Number(points[0].beginTs)).toBe(newest)
    expect(points[points.length - 1]).toMatchObject({ pnl: '0', pnlRatio: '0' })
    // winRatio is a win-day ratio here (17 / 30): written, never attested.
    expect(result.parsed?.winRate).toBeCloseTo(56.67, 9)
    expect(result.attestedMetrics).not.toContain('win_rate')
  })

  it.each([7, 90] as const)(
    '%sd: binds the requested window and reads the declared paths',
    async (tf) => {
      const { pages } = await capture(board, tf)
      expect(new URL(pages[0].url).searchParams.get('lastDays')).toBe(LAST_DAYS[tf])
      const result = expectProfileContractAttests({
        contract,
        timeframe: tf,
        pages,
        parseProfile: parseOkxProfile,
        ctx,
        exchangeTraderId: UNIQUE_CODE,
        metrics: ['pnl', 'roi'],
      })
      expect(result.manifest?.timeframe).toBe(tf)
    }
  )

  it('binds the trader and the window into the request projection', async () => {
    const projection = async (code: string, tf: RankingTimeframe) =>
      runProfileContractFixture({
        contract,
        timeframe: tf,
        pages: (await capture(board, tf, recorded(), code)).pages,
        parseProfile: parseOkxProfile,
        ctx,
      }).manifest?.requests[0].request_projection_sha256
    const base = await projection(UNIQUE_CODE, 30)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection('A1B2C3D4E5F60718', 30)).not.toBe(base)
    expect(await projection(UNIQUE_CODE, 7)).not.toBe(base)
  })

  it('an incomplete or undeclared capture attests nothing', async () => {
    const run = (pages: RawPage[]) =>
      runProfileContractFixture({
        contract,
        timeframe: 30,
        pages,
        parseProfile: parseOkxProfile,
        ctx,
      })
    expect([run([]).terminalState, run([]).reasonCode]).toEqual(['partial', 'endpoint_missing'])
    const overridden = await capture(board, 30, recorded(), UNIQUE_CODE, {
      endpoints: { base: 'https://www.okx.com/api/v6/copytrading' },
    })
    expect(run(overridden.pages).reasonCode).toBe('undeclared_endpoint')
    // A trader without a pnl series: ROI and PnL are honest absences.
    const served = recorded()
    const empty = await capture(board, 30, { ...served, pnl: { ...served.pnl, data: [] } })
    const result = run(empty.pages)
    expect(result.terminalState).toBe('complete')
    expect(result.attestedMetrics).toEqual([])
  })

  it('a series that is not newest-first is a mismatch, never another day', async () => {
    const served = recorded()
    const reversed = { ...served, pnl: { ...served.pnl, data: [...served.pnl.data].reverse() } }
    const { pages } = await capture(board, 30, reversed)
    const result = runProfileContractFixture({
      contract,
      timeframe: 30,
      pages,
      parseProfile: parseOkxProfile,
      ctx,
    })
    expect([result.terminalState, result.reasonCode]).toEqual([
      'processing_failed',
      'projection_mismatch',
    ])
    expect(result.attestedMetrics).toEqual([])
  })
})

it('the SPOT and SWAP contracts never accept each other’s board', async () => {
  // Same uniqueCode on both boards: the projection differs by instType, and
  // each source attests only under its own contract name.
  const swap = runProfileContractFixture({
    contract: OKX_FUTURES_PROFILE_CAPTURE,
    timeframe: 30,
    pages: (await capture('futures', 30)).pages,
    parseProfile: parseOkxProfile,
  })
  const spot = runProfileContractFixture({
    contract: OKX_SPOT_PROFILE_CAPTURE,
    timeframe: 30,
    pages: (await capture('spot', 30)).pages,
    parseProfile: parseOkxProfile,
  })
  expect(swap.manifest?.capture_contract).toBe('okx_futures-profile-capture@1')
  expect(spot.manifest?.capture_contract).toBe('okx_spot-profile-capture@1')
  expect(swap.manifest?.requests[0].request_projection_sha256).not.toBe(
    spot.manifest?.requests[0].request_projection_sha256
  )
})
