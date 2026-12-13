/**
 * bitget_bots profile capture contracts (#1001) against the production detail
 * captures of 2026-12-05 (one per strategy board, stored verbatim from
 * arena.raw_objects). The real getProfile builds the page; the real parser
 * and the worker's capture path (profile-capture/test-helper.ts) judge it.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RawPage, SourceRow } from '../../../core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import {
  assertProfileCaptureContract,
  getProfileCaptureContract,
  profileCaptureContractSha256,
} from '../../../profile-capture/contract'
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '../../../profile-capture/test-helper'
import { bitgetBotsAdapter } from '../bots'
import { parseBitgetBotsProfile } from '../bots-parsers'
import {
  BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
  BITGET_BOTS_SPOT_PROFILE_CAPTURE,
  BITGET_BOTS_STRATEGY_INFO_URL,
} from '../bots-profile-capture-contract'

type StrategyInfo = { code: string; data: Record<string, unknown> }

/** The tradeStrategyInfo response of one recorded detail capture. */
function recorded(name: string): StrategyInfo {
  const pages = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', `bots-detail-${name}.json`), 'utf8')
  ) as Array<{ payload: { strategyInfo: StrategyInfo } }>
  return JSON.parse(JSON.stringify(pages[0].payload.strategyInfo)) as StrategyInfo
}

function source(slug: 'bitget_bots_futures' | 'bitget_bots_spot'): SourceRow {
  return {
    id: slug === 'bitget_bots_futures' ? 4 : 5,
    slug,
    adapter_slug: 'bitget_bots',
    currency: 'USDT',
    leaderboard_url: 'https://www.bitget.com/zh-CN/copy-trading/bot',
    meta: {},
  } as unknown as SourceRow
}

/** Real getProfile for `timeframe`, the upstream answered with `answer`. */
async function fetchedPages(
  slug: 'bitget_bots_futures' | 'bitget_bots_spot',
  strategyId: string,
  timeframe: 7 | 30,
  answer: unknown
): Promise<{ pages: RawPage[]; requests: ReplayRequestTemplate[] }> {
  const requests: ReplayRequestTemplate[] = []
  const live = {
    sourceSlug: slug,
    page: async () => ({ goto: async () => undefined, waitForLoadState: async () => undefined }),
    pageFetch: async (request: ReplayRequestTemplate) => {
      requests.push(request)
      return { status: 200, json: answer }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const bundle = await bitgetBotsAdapter.getProfile(live, source(slug), strategyId, timeframe)
  return { pages: bundle.pages, requests }
}

const CAPTURES = [
  ['bitget_bots_futures', 'futures_grid-raw-6981179', [0, 0], [0, 0]],
  ['bitget_bots_futures', 'futures_martingale-raw-6981171', [9.72, 7.28], [35.49, 26.58]],
  ['bitget_bots_spot', 'spot_grid-raw-6974819', [2.76, 27.69], [-5.27, -52.77]],
  ['bitget_bots_spot', 'spot_martingale-raw-6974789', [-6.97, -11.2], [-6.97, -11.2]],
] as const

const contractOf = (slug: string) =>
  slug === 'bitget_bots_futures'
    ? BITGET_BOTS_FUTURES_PROFILE_CAPTURE
    : BITGET_BOTS_SPOT_PROFILE_CAPTURE

describe('bitget_bots profile capture contracts', () => {
  it('declares 7D and 30D roi / pnl for each bots source and nothing for 90D', () => {
    for (const contract of [
      BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
      BITGET_BOTS_SPOT_PROFILE_CAPTURE,
    ]) {
      expect(() => assertProfileCaptureContract(contract)).not.toThrow()
      expect(contract.timeframes).toEqual([7, 30])
      expect(Object.keys(contract.metrics).sort()).toEqual(['pnl', 'roi'])
      expect(getProfileCaptureContract(contract.sourceSlug)).toBe(contract)
      expect(contract.captureContract).toBe(`${contract.sourceSlug}-profile-capture@1`)
    }
    // Same endpoint and paths, different source: two documents, two hashes.
    expect(profileCaptureContractSha256(BITGET_BOTS_FUTURES_PROFILE_CAPTURE)).not.toBe(
      profileCaptureContractSha256(BITGET_BOTS_SPOT_PROFILE_CAPTURE)
    )
  })

  it.each(CAPTURES)(
    '%s %s: attests the window roi and pnl the exchange tagged 7 and 30',
    async (slug, name, d7, d30) => {
      const answer = recorded(name)
      const strategyId = String(answer.data.strategyId)
      for (const [timeframe, [roi, pnl], index] of [
        [7, d7, 0],
        [30, d30, 1],
      ] as const) {
        const { pages, requests } = await fetchedPages(slug, strategyId, timeframe, answer)
        // The request is a POST with the bot in its body; the page url binds it.
        expect(requests).toHaveLength(1)
        expect(requests[0]).toMatchObject({
          url: BITGET_BOTS_STRATEGY_INFO_URL,
          method: 'POST',
          body: { strategyId },
        })
        expect(pages[0].url).toBe(`${BITGET_BOTS_STRATEGY_INFO_URL}?strategyId=${strategyId}`)

        const result = expectProfileContractAttests({
          contract: contractOf(slug),
          timeframe,
          pages,
          parseProfile: parseBitgetBotsProfile,
          exchangeTraderId: strategyId,
          metrics: ['pnl', 'roi'],
        })
        expect([result.stored?.roi, result.stored?.pnl]).toEqual([roi, pnl])
        expect(result.manifest?.metrics.roi?.path).toEqual([
          'strategyInfo',
          'data',
          'performances',
          index,
          'profitRate',
        ])
        expect(result.manifest?.metrics.pnl?.path).toEqual([
          'strategyInfo',
          'data',
          'performances',
          index,
          'profitAmount',
        ])
      }
    }
  )

  it('follows performanceType when the exchange reorders the windows', async () => {
    const answer = recorded('spot_grid-raw-6974819')
    const performances = answer.data.performances as unknown[]
    answer.data.performances = [performances[2], performances[1], performances[0]]
    const strategyId = String(answer.data.strategyId)
    const { pages } = await fetchedPages('bitget_bots_spot', strategyId, 7, answer)

    const result = expectProfileContractAttests({
      contract: BITGET_BOTS_SPOT_PROFILE_CAPTURE,
      timeframe: 7,
      pages,
      parseProfile: parseBitgetBotsProfile,
      exchangeTraderId: strategyId,
      metrics: ['pnl', 'roi'],
    })
    expect(result.stored?.roi).toBe(2.76)
    expect(result.manifest?.metrics.roi?.path?.[3]).toBe(2)
  })

  it('a bot without performances has no window block and attests nothing', async () => {
    // 10 of the last 200 production detail captures carried an empty array.
    const answer = recorded('futures_grid-raw-6981179')
    answer.data.performances = []
    const strategyId = String(answer.data.strategyId)
    const { pages } = await fetchedPages('bitget_bots_futures', strategyId, 30, answer)

    const result = runProfileContractFixture({
      contract: BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
      timeframe: 30,
      pages,
      parseProfile: parseBitgetBotsProfile,
      exchangeTraderId: strategyId,
    })
    // The parser has no 30D block to store, so the attempt ends without
    // evidence; nothing is published as a window value.
    expect([result.terminalState, result.reasonCode]).toEqual([
      'processing_failed',
      'stats_block_missing',
    ])
    expect(result.attestedMetrics).toEqual([])
  })

  it('never attests the cumulative value the exchange tags 90', () => {
    for (const contract of [
      BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
      BITGET_BOTS_SPOT_PROFILE_CAPTURE,
    ]) {
      expect(contract.timeframes).not.toContain(90)
    }
  })

  it('refuses a response that is another bot', async () => {
    const answer = recorded('spot_grid-raw-6974819')
    await expect(fetchedPages('bitget_bots_spot', '1', 30, answer)).rejects.toThrow(
      'not the requested 1'
    )
  })
})
