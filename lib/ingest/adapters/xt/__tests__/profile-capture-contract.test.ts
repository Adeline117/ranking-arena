/**
 * xt_futures profile capture contract against recorded live responses of two
 * traders: leader-stats and leader-symbol-prefer for 7 / 30 / 90 days each,
 * captured from the public (no login) API within seconds on
 * 2026-12-16T21:09:37Z (fixtures/profile-stats-{trader}-{tf}.json,
 * fixtures/profile-symbol-prefer-{trader}-{tf}.json). The real getProfile
 * builds the page; the real parser and the worker's capture path decide what
 * is attested.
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
import { xtAdapter } from '../index'
import { parseXtProfile } from '../parsers'
import {
  XT_FUTURES_COPY_TRADE_BASE,
  XT_FUTURES_LEADER_STATS_URL,
  XT_FUTURES_PROFILE_CAPTURE,
} from '../profile-capture-contract'

type Json = Record<string, unknown>

const TRADER_A = '4612442474598781734'
const TRADER_B = '4612451058478890182'

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json
const statsOf = (trader: string, tf: RankingTimeframe) =>
  fixture(`profile-stats-${trader}-${tf}.json`)
const preferOf = (trader: string, tf: RankingTimeframe) =>
  fixture(`profile-symbol-prefer-${trader}-${tf}.json`)

// leader-detail-v2 was not recorded with these samples; the contract does not
// read it, so a minimal success envelope stands in for it.
const detailOf = (trader: string): Json => ({
  returnCode: 0,
  msgInfo: 'success',
  error: null,
  result: { accountId: trader },
})

const source = {
  id: 11,
  slug: 'xt_futures',
  adapter_slug: 'xt',
  currency: 'USDT',
  tf_label_map: {},
  meta: {},
} as unknown as SourceRow

interface Served {
  stats?: (trader: string, tf: RankingTimeframe) => unknown
  statsStatus?: number
}

/** Real getProfile, upstream answered by the recorded envelopes. */
async function capture(
  timeframe: RankingTimeframe,
  options: { trader?: string; src?: SourceRow; served?: Served } = {}
): Promise<{ pages: RawPage[]; urls: string[] }> {
  const urls: string[] = []
  const answer = (url: string): { status: number; body: unknown } => {
    const parsed = new URL(url)
    const trader = parsed.searchParams.get('accountId') ?? ''
    const tf = Number(parsed.searchParams.get('recentDays')) as RankingTimeframe
    if (parsed.pathname.endsWith('/leader-detail-v2'))
      return { status: 200, body: detailOf(trader) }
    if (parsed.pathname.endsWith('/leader-stats')) {
      return {
        status: options.served?.statsStatus ?? 200,
        body: (options.served?.stats ?? statsOf)(trader, tf),
      }
    }
    if (parsed.pathname.endsWith('/leader-symbol-prefer')) {
      return { status: 200, body: preferOf(trader, tf) }
    }
    throw new Error(`unexpected request ${url}`)
  }
  const get = async (url: string) => {
    urls.push(url)
    const { status, body } = answer(url)
    return { status: () => status, json: async () => JSON.parse(JSON.stringify(body)) }
  }
  const session = {
    sourceSlug: source.slug,
    api: async () => ({ get }),
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const bundle = await xtAdapter.getProfile(
    session,
    options.src ?? source,
    options.trader ?? TRADER_A,
    timeframe
  )
  return { pages: bundle.pages, urls }
}

const ctx = { sourceSlug: 'xt_futures' }
const run = (pages: readonly RawPage[], timeframe: RankingTimeframe, exchangeTraderId = TRADER_A) =>
  runProfileContractFixture({
    contract: XT_FUTURES_PROFILE_CAPTURE,
    timeframe,
    pages,
    parseProfile: parseXtProfile,
    ctx,
    exchangeTraderId,
  })

describe('xt_futures profile capture contract', () => {
  it('is the declared contract of the source, and xt_spot has none', () => {
    expect(getProfileCaptureContract('xt_futures')).toBe(XT_FUTURES_PROFILE_CAPTURE)
    expect(getProfileCaptureContract('xt_spot')).toBeNull()
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(XT_FUTURES_PROFILE_CAPTURE)).toBe(
      'ce66e2e5d89ecc2ed990ff55d428dd39e13ae7401a3ca878e8b4acb57a887d9a'
    )
  })

  it.each([
    [TRADER_A, 7, 4],
    [TRADER_A, 30, 81],
    [TRADER_A, 90, 344],
    [TRADER_B, 7, 2],
    [TRADER_B, 30, 8],
    [TRADER_B, 90, 37],
  ] as const)(
    'trader %s %sd: attests the window trade count of the real request',
    async (trader, tf, trades) => {
      const { pages, urls } = await capture(tf, { trader })
      expect(urls).toEqual([
        `${XT_FUTURES_COPY_TRADE_BASE}/leader-detail-v2?accountId=${trader}`,
        `${XT_FUTURES_LEADER_STATS_URL}?accountId=${trader}&recentDays=${tf}`,
        `${XT_FUTURES_COPY_TRADE_BASE}/leader-symbol-prefer?accountId=${trader}&recentDays=${tf}`,
      ])
      expect(pages).toHaveLength(1)
      expect(pages[0].url).toBe(
        `${XT_FUTURES_LEADER_STATS_URL}?accountId=${trader}&recentDays=${tf}`
      )

      const result = expectProfileContractAttests({
        contract: XT_FUTURES_PROFILE_CAPTURE,
        timeframe: tf,
        pages,
        parseProfile: parseXtProfile,
        ctx,
        exchangeTraderId: trader,
        metrics: ['total_positions'],
      })
      expect(result.manifest?.metrics).toEqual({
        total_positions: {
          endpoint: 'leader_stats',
          path: ['stats', 'result', 'totalTransactions'],
          raw_value: trades,
          value: trades,
        },
      })
      expect(result.stored?.totalPositions).toBe(trades)
    }
  )

  it.each([TRADER_A, TRADER_B])(
    'trader %s: the recorded count is the window count, not a lifetime figure',
    (trader) => {
      const blocks = ([7, 30, 90] as const).map((tf) => statsOf(trader, tf).result as Json)
      for (const st of blocks) {
        const total = Number(st.totalTransactions)
        expect(total).toBe(Number(st.profitCount) + Number(st.lossCount))
        // winRate is profitCount / total truncated to four decimals.
        expect(Math.abs(Number(st.winRate) - Number(st.profitCount) / total)).toBeLessThan(1e-4)
        // cycleTradeDays is the days with a trade in the window, not its length.
        expect(Number(st.tradeFrequency)).toBeCloseTo(total / Number(st.cycleTradeDays), 2)
      }
      const totals = blocks.map((st) => Number(st.totalTransactions))
      expect(totals[0]).toBeLessThan(totals[1])
      expect(totals[1]).toBeLessThan(totals[2])
      // The lifetime trade-day count is the same in every window.
      expect(new Set(blocks.map((st) => st.tradeDays)).size).toBe(1)
    }
  )

  it.each([
    [TRADER_A, 30, 3, 80, 81],
    [TRADER_A, 90, 3, 287, 344],
    [TRADER_B, 90, 5, 37, 37],
  ] as const)(
    'leader-symbol-prefer of %s %sd lists %s symbols (%s of %s trades): no cross-check',
    (trader, tf, symbols, sum, total) => {
      const rows = preferOf(trader, tf).result as Json[]
      expect(rows).toHaveLength(symbols)
      expect(rows.reduce((acc, row) => acc + Number(row.count), 0)).toBe(sum)
      expect(Number((statsOf(trader, tf).result as Json).totalTransactions)).toBe(total)
    }
  )

  it('binds the trader and the window into the request projection', async () => {
    // The same response body under another request: only the request differs.
    const fixed: Served = { stats: () => statsOf(TRADER_A, 30) }
    const projection = async (tf: RankingTimeframe, trader = TRADER_A) =>
      run((await capture(tf, { trader, served: fixed })).pages, tf, trader).manifest?.requests[0]
        .request_projection_sha256
    const base = await projection(30)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection(90)).not.toBe(base)
    expect(await projection(30, TRADER_B)).not.toBe(base)
  })

  it('a page of another window is not attested for this one', async () => {
    // The 7-day request's page judged as the 30-day attempt: the parser's
    // block is for 7 days, so the 30-day attempt has no block.
    const { pages } = await capture(7)
    const result = run(pages, 30)
    expect(result.terminalState).not.toBe('complete')
    expect(result.attestedMetrics).toEqual([])
  })

  it('does not attest a count the parser rounded (fails closed)', async () => {
    const { pages } = await capture(30)
    const payload = JSON.parse(JSON.stringify(pages[0].payload)) as Json
    ;(payload.stats as Json).result = {
      ...((payload.stats as Json).result as Json),
      totalTransactions: 81.5,
    }
    const result = run([{ ...pages[0], payload }], 30)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('a failed leader-stats request attests nothing (honest absence)', async () => {
    const { pages } = await capture(30, { served: { statsStatus: 500, stats: () => null } })
    expect(pages[0].url).toBe(`${XT_FUTURES_LEADER_STATS_URL}?accountId=${TRADER_A}&recentDays=30`)
    expect((pages[0].payload as Json).stats).toBeNull()
    // No trade count is parsed, so none is stored and none is attested.
    const result = run(pages, 30)
    expect(result.stored?.totalPositions).toBeNull()
    expect(result.attestedMetrics).toEqual([])
  })

  it('an overridden endpoint base is not the declared endpoint', async () => {
    const src = {
      ...source,
      meta: { endpoints: { base: 'https://proxy.example.com/fapi/user/v1/public/copy-trade' } },
    } as SourceRow
    const { pages } = await capture(30, { src })
    const result = run(pages, 30)
    expect(result.terminalState).toBe('processing_failed')
    expect(result.reasonCode).toBe('undeclared_endpoint')
    expect(result.attestedMetrics).toEqual([])
  })
})
