/**
 * gtrade profile capture contract (#1000): the derived ROI is attested only
 * when the registered function reproduces the parser's value from the same
 * bundle. The page is built like getProfile builds it (stats url with the
 * address in the path, one bundle payload) from the real 2026-06-12 fixture.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, RawPage } from '../../../core/types'
import {
  getProfileCaptureContract,
  PROFILE_METRIC_DERIVATIONS,
  profileCaptureContractSha256,
} from '../../../profile-capture/contract'
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '../../../profile-capture/test-helper'
import { gtradePeakOpenCollateralRoiV1, parseGtradeProfile } from '../parsers'
import { GTRADE_PROFILE_CAPTURE, GTRADE_ROI_DERIVATION } from '../profile-capture-contract'
import { GTRADE_TRADES_HORIZON_DAYS } from '../trades-fetch'

const TRADER = '0x3da3b64e63b57ed4926d4d9836cd08e0ffc830a0'
const AS_OF = Date.parse('2026-06-12T00:00:00.000Z')
const DAY_MS = 86_400_000

const bundle = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'profile-bundle.json'), 'utf8')
) as { stats: Record<string, unknown>; trades: { data: Array<Record<string, unknown>> } }

function payload(
  timeframe: RankingTimeframe,
  exhausted = true,
  horizonDays: number = GTRADE_TRADES_HORIZON_DAYS
): Record<string, unknown> {
  // The worker's own horizon (getTrades requests exactly this range).
  const startTimeMs = AS_OF - horizonDays * DAY_MS
  return {
    stats: bundle.stats,
    timeframe,
    tradesFetchState: 'fetched',
    tradesFetchReason: exhausted ? 'exhausted' : 'page_cap',
    tradesSnapshot: {
      schemaVersion: 3,
      rawPages: [
        {
          pageIndex: 1,
          requestCursor: null,
          requestStartTimeMs: startTimeMs,
          requestEndTimeMs: AS_OF,
          url: 'https://backend-global.gains.trade/api/personal-trading-history/x',
          response: {
            data: bundle.trades.data,
            pagination: {
              hasMore: !exhausted,
              nextCursor: exhausted ? null : bundle.trades.data.at(-1)?.id,
              limit: 1_000,
            },
          },
        },
      ],
      meta: { asOfTimeMs: AS_OF, horizonStartTimeMs: startTimeMs },
      trades: [],
    },
  }
}

function pages(timeframe: RankingTimeframe, trader = TRADER, exhausted = true): RawPage[] {
  return [
    {
      pageIndex: 1,
      url: `https://backend-global.gains.trade/api/personal-trading-history/${trader}/stats?chainId=42161`,
      payload: payload(timeframe, exhausted),
      fetchedAt: '2026-06-12T00:00:00.000Z',
    },
  ]
}

const run = (timeframe: RankingTimeframe, input: Partial<{ pages: RawPage[] }> = {}) => ({
  contract: GTRADE_PROFILE_CAPTURE,
  timeframe,
  pages: input.pages ?? pages(timeframe),
  parseProfile: parseGtradeProfile,
  exchangeTraderId: TRADER,
  ctx: { currency: 'USDC', scrapedAt: '2026-06-12T00:00:00.000Z' },
})

describe('gtrade profile capture contract', () => {
  it('is registered for gtrade with its derivation', () => {
    expect(getProfileCaptureContract('gtrade')).toBe(GTRADE_PROFILE_CAPTURE)
    expect(PROFILE_METRIC_DERIVATIONS.get(GTRADE_ROI_DERIVATION)).toBe(
      gtradePeakOpenCollateralRoiV1
    )
  })

  it('pins the contract hash the registration migration inserts', () => {
    expect(profileCaptureContractSha256(GTRADE_PROFILE_CAPTURE)).toBe(
      '4e3f0c3c5c5fc142ee923fc7ecbf3dcf04c204f5d9ba164fe9c477de3adfbe83'
    )
  })

  it.each([7, 30, 90] as const)('attests the derived ROI of the %id window', (timeframe) => {
    const result = expectProfileContractAttests({ ...run(timeframe), metrics: ['roi'] })
    expect(result.manifest?.metrics.roi).toEqual({
      endpoint: 'profile_bundle',
      derivation: GTRADE_ROI_DERIVATION,
      value: result.stored?.roi,
    })
    expect(result.stored?.extras.roi_source).toBe('derived_by_arena')
  })

  it('golden: @1 returns the pinned value for the recorded bundle', () => {
    // Changing this number means the algorithm changed: register a new @<n>.
    expect(gtradePeakOpenCollateralRoiV1(payload(7), 7)).toBeCloseTo(14.619711283261783, 9)
    expect(gtradePeakOpenCollateralRoiV1(payload(7), 30)).toBeCloseTo(14.619711283261783, 9)
  })

  it('takes the window from the attempt, not from the bundle label', () => {
    expect(gtradePeakOpenCollateralRoiV1(payload(90), 7)).toBe(
      gtradePeakOpenCollateralRoiV1(payload(7), 7)
    )
  })

  it('attests nothing when the trades window was not fetched to the end', () => {
    const result = runProfileContractFixture(run(7, { pages: pages(7, TRADER, false) }))
    expect(result.terminalState).toBe('complete')
    expect(result.stored?.roi).toBeNull()
    expect(result.attestedMetrics).toEqual([])
    expect(gtradePeakOpenCollateralRoiV1(payload(7, false), 7)).toBeNull()
  })

  it('a crawl shorter than the window cannot attest that window', () => {
    // 60 days of history cover the 7D and 30D windows but not the 90D one.
    expect(gtradePeakOpenCollateralRoiV1(payload(30, true, 60), 30)).not.toBeNull()
    expect(gtradePeakOpenCollateralRoiV1(payload(90, true, 60), 90)).toBeNull()
    const short: RawPage[] = [{ ...pages(90)[0], payload: payload(90, true, 60) }]
    const result = runProfileContractFixture(run(90, { pages: short }))
    expect(result.terminalState).toBe('complete')
    expect(result.stored?.roi).toBeNull()
    expect(result.attestedMetrics).toEqual([])
  })

  it('the production horizon covers the longest window with room to spare', () => {
    expect(GTRADE_TRADES_HORIZON_DAYS).toBeGreaterThanOrEqual(90)
  })

  it("refuses another trader's page", () => {
    const other = '0x0000000000000000000000000000000000000002'
    const result = runProfileContractFixture(run(7, { pages: pages(7, other) }))
    expect(result).toMatchObject({
      terminalState: 'processing_failed',
      reasonCode: 'undeclared_endpoint',
    })
  })

  it('returns NULL for a payload that is not a bundle', () => {
    expect(gtradePeakOpenCollateralRoiV1(null, 7)).toBeNull()
    expect(gtradePeakOpenCollateralRoiV1([], 7)).toBeNull()
    expect(gtradePeakOpenCollateralRoiV1({}, 7)).toBeNull()
  })
})
