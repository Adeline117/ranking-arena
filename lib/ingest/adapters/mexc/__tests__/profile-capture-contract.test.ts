/**
 * mexc_futures profile capture contract against the recorded public
 * responses (trader / statAccumulate / abilityRating / holdStats /
 * contract/stat of one trader, live capture 2026-06-11). The real getProfile
 * builds the page; the real parser and the worker's capture path decide what
 * is attested.
 *
 * Scope: the contract covers 30D only (see the contract header). Only the
 * 30D window has a recorded capture (trader-30.json,
 * intervalType=THIRTY_DAYS); it is served for every request here. 7D / 90D
 * requests are used only as the negative case: their captures are never
 * attested. The other bundle responses (accumulate, dayPnl, ability, hold,
 * contractStat) are the recorded 30D ones; no attested metric reads them.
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
import { mexcAdapter } from '../index'
import { parseMexcProfile } from '../parsers'
import { MEXC_FUTURES_PROFILE_CAPTURE, MEXC_PROFILE_TRADER_URL } from '../profile-capture-contract'

type Json = Record<string, unknown>

const TRADER = '02298603'
const INTERVAL: Record<RankingTimeframe, string> = {
  7: 'SEVEN_DAYS',
  30: 'THIRTY_DAYS',
  90: 'NINETY_DAYS',
}

const fixture = (name: string): Json =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Json

/** The recorded 30D trader stats block. */
const traderBlock = (): Json => fixture('trader-30.json')

const source = (meta: Json = {}): SourceRow =>
  ({
    id: 10,
    slug: 'mexc_futures',
    adapter_slug: 'mexc',
    product_type: 'futures',
    currency: 'USDT',
    timeframes_native: [7],
    timeframes_derived: [30, 90],
    tf_label_map: {},
    meta,
  }) as unknown as SourceRow

/** Real getProfile, upstream answered by the fixtures. */
async function capture(
  timeframe: RankingTimeframe,
  trader: Json = traderBlock(),
  uid = TRADER,
  meta: Json = {}
): Promise<{ pages: RawPage[]; requests: string[] }> {
  const requests: string[] = []
  const answer = (url: string): Json => {
    const parsed = new URL(url)
    const route = parsed.pathname.replace('/api/platform/futures/copyFutures/api/v1/', '')
    switch (route) {
      case 'trader':
        return trader
      case 'trader/statAccumulate':
        return parsed.searchParams.get('dataType') === 'DAY_PNL'
          ? fixture('day-pnl-30.json')
          : fixture('accumulate-30.json')
      case 'trader/abilityRating':
        return fixture('ability-30.json')
      case 'trader/holdStats':
        return fixture('hold-30.json')
      case 'trader/contract/stat':
        return fixture('contract-stat-30.json')
      default:
        // An overridden endpoint is answered like the declared one.
        if (route.endsWith('trader')) return trader
        throw new Error(`unexpected request ${url}`)
    }
  }
  const session = {
    sourceSlug: 'mexc_futures',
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
  const bundle = await mexcAdapter.getProfile!(session, source(meta), uid, timeframe)
  return { pages: bundle.pages, requests }
}

const ctx = { sourceSlug: 'mexc_futures' }

describe('mexc_futures profile capture contract', () => {
  it('is the registered contract of the source', () => {
    expect(getProfileCaptureContract('mexc_futures')).toBe(MEXC_FUTURES_PROFILE_CAPTURE)
    // Pinned: any contract change must bump @n and register a new hash.
    expect(profileCaptureContractSha256(MEXC_FUTURES_PROFILE_CAPTURE)).toBe(
      'e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7'
    )
  })

  it('30d: attests the window ROI and PnL of the recorded capture', async () => {
    const { pages, requests } = await capture(30)
    expect(pages).toHaveLength(1)
    expect(pages[0].url).toBe(`${MEXC_PROFILE_TRADER_URL}?intervalType=THIRTY_DAYS&uid=${TRADER}`)
    // Every window request of the bundle carries the page url's window and uid.
    for (const url of requests) {
      const params = new URL(url).searchParams
      expect(params.get('uid')).toBe(TRADER)
      expect(
        params.get('intervalType') ?? params.get('statsIntervalType') ?? params.get('interval')
      ).toBe('THIRTY_DAYS')
    }

    const result = expectProfileContractAttests({
      contract: MEXC_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: parseMexcProfile,
      ctx,
      exchangeTraderId: TRADER,
      metrics: ['pnl', 'roi'],
    })
    expect(result.manifest?.metrics).toEqual({
      roi: {
        endpoint: 'profile_bundle',
        path: ['trader', 'data', 'roi'],
        raw_value: 0.5684,
        value: 56.84,
      },
      pnl: {
        endpoint: 'profile_bundle',
        path: ['trader', 'data', 'pnl'],
        raw_value: 2431.95904,
        value: 2431.95904,
      },
    })
    // The window figures, not the 7D or lifetime ones of the same response.
    const data = traderBlock().data as Json
    expect(data.thirtyDaysPnl).toBe(2431.95904)
    expect(data.sevenDaysRoi).toBe(4.313)
    expect(data.totalRoi).toBe(0.2732)
    // Written but not attested (one recorded window cannot prove them per window).
    expect(result.parsed?.winRate).toBe(88.7)
    expect(result.parsed?.mdd).toBe(0)
    expect(result.attestedMetrics).toEqual(['pnl', 'roi'])
  })

  it.each([7, 90] as const)(
    '%sd: is not contracted, so its capture is never attested',
    async (tf) => {
      expect(MEXC_FUTURES_PROFILE_CAPTURE.timeframes).toEqual([30])
      const { pages } = await capture(tf)
      // The request still names its window (the page url binds it) ...
      expect(pages[0].url).toBe(
        `${MEXC_PROFILE_TRADER_URL}?intervalType=${INTERVAL[tf]}&uid=${TRADER}`
      )
      // ... but no attempt can be built for it: the worker opens none
      // (tier-b contractTimeframe) and the capture path refuses the window.
      expect(() =>
        runProfileContractFixture({
          contract: MEXC_FUTURES_PROFILE_CAPTURE,
          timeframe: tf,
          pages,
          parseProfile: parseMexcProfile,
          ctx,
          exchangeTraderId: TRADER,
        })
      ).toThrow(`mexc_futures-profile-capture@1 does not cover ${tf}d`)
    }
  )

  it('binds the trader into the request projection', async () => {
    const projection = async (uid: string) =>
      runProfileContractFixture({
        contract: MEXC_FUTURES_PROFILE_CAPTURE,
        timeframe: 30,
        pages: (await capture(30, traderBlock(), uid)).pages,
        parseProfile: parseMexcProfile,
        ctx,
      }).manifest?.requests[0].request_projection_sha256
    const base = await projection(TRADER)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await projection('12345678')).not.toBe(base)
  })

  it('an incomplete or undeclared capture attests nothing', async () => {
    const run = (pages: RawPage[]) =>
      runProfileContractFixture({
        contract: MEXC_FUTURES_PROFILE_CAPTURE,
        timeframe: 30,
        pages,
        parseProfile: parseMexcProfile,
        ctx,
      })
    expect([run([]).terminalState, run([]).reasonCode]).toEqual(['partial', 'endpoint_missing'])
    const overridden = await capture(30, traderBlock(), TRADER, {
      endpoints: { profile: 'https://www.mexc.com/api/platform/futures/copyFutures/api/v2/trader' },
    })
    expect(run(overridden.pages).reasonCode).toBe('undeclared_endpoint')
    // No stats block (business error envelope): nothing is attested.
    const noData = await capture(30, { success: false, code: 600, message: 'error', data: null })
    expect(run(noData.pages).reasonCode).toBe('stats_block_missing')
    // A 7D page offered as 30D evidence has no 30D block.
    expect(run((await capture(7)).pages).reasonCode).toBe('stats_block_missing')
  })

  it('a missing ROI is an honest absence; PnL is still attested', async () => {
    const trader = traderBlock()
    const data = { ...(trader.data as Json) }
    delete data.roi
    const { pages } = await capture(30, { ...trader, data })
    const result = expectProfileContractAttests({
      contract: MEXC_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: parseMexcProfile,
      ctx,
      metrics: ['pnl'],
    })
    expect(result.parsed?.roi).toBeNull()
  })

  it('a ROI the parser rounds is not attested as the exchange value (fail closed)', async () => {
    const trader = traderBlock()
    const { pages } = await capture(30, {
      ...trader,
      data: { ...(trader.data as Json), roi: 0.12345678 },
    })
    const result = runProfileContractFixture({
      contract: MEXC_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: parseMexcProfile,
      ctx,
    })
    expect(result.parsed?.roi).toBe(12.3457)
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })

  it('refuses a stored ROI the parser did not read from trader.data.roi', async () => {
    const { pages } = await capture(30)
    const result = runProfileContractFixture({
      contract: MEXC_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: (payload, parseCtx) => {
        const profile = parseMexcProfile(payload, parseCtx)
        // The 7-day ROI of the same response instead of the window's.
        return { ...profile, stats: profile.stats.map((s) => ({ ...s, roi: 431.3 })) }
      },
      ctx,
    })
    expect(result.reasonCode).toBe('projection_mismatch')
    expect(result.attestedMetrics).toEqual([])
  })
})
