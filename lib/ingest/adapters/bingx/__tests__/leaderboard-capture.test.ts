/**
 * bingx_futures board capture → attempt-bound publication evidence (#711).
 *
 * The boards below are CONSTRUCTED to the shape probed on the public page on
 * 2026-12-03 (the responses were read in the owner's browser and not kept):
 * the "All Traders" board (trader/search without rankType) counts pages from
 * pageId 0, reports one data.total on every page of a clean pass, holds 8 to
 * 12 rows on each of its ceil(total / 12) pages (rows hidden after paging are
 * counted in the total), answers an empty page after them, and gives every
 * row a distinct traderAccountGradeVO.uidAndApi. A user can lead two accounts.
 * Every row copies the real row shape of fixtures/search.json (captured
 * 2026-06-11) under its own account id.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import type { ParseCtx, RankingTimeframe, SourceRow } from '../../../core/types'
import {
  LeaderboardCaptureUpstreamError,
  isPartitionedNumericLeaderboardCapture,
  type LeaderboardCapture,
} from '../../../fetch/capture'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'
import { getRegisteredMetricSourceContract } from '@/lib/metric-trust'
import { hasRegisteredLeaderboardMetricTrust } from '../../../serving/metric-trust-publish'
import {
  BINGX_FUTURES_LEADERBOARD_EXHAUSTION,
  BINGX_LEADERBOARD_PAGE_SIZE,
  bingxAdapter,
} from '../index'

type Row = Record<string, any>
type Answer = { status: number; json: unknown }

const TEMPLATE_ROW = (
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'search.json'), 'utf8')) as {
    data: { result: Row[] }
  }
).data.result[0]

/** 40 reported, 36 visible: ceil(40 / 12) = 4 pages, then the empty page. */
const PROBED_PAGES = [10, 12, 11, 3]
const PROBED_TOTAL = 40

const SIGN = 'sign-value-that-must-never-reach-raw'
const DEVICE = 'device-id-that-must-never-reach-raw'

/** The page's own default request: the curated 99-row list, second page. */
function harvested(overrides: Partial<ReplayRequestTemplate> = {}): ReplayRequestTemplate {
  return {
    url:
      'https://api-app.qq-os.com/api/copy-trade-facade/v1/trader/search' +
      '?pageId=1&pageSize=12&rankType=recommend&sort=comprehensive&order=desc',
    method: 'POST',
    headers: { sign: SIGN, device_id: DEVICE, timestamp: '1796270000000' },
    body: { filterDays: 30, conditions: [] },
    ...overrides,
  }
}

/** Account n (0-based): its own 19-digit uid and apiIdentity, as strings. */
function accountId(n: number): string {
  return `13166505411269${String(67000 + n)}_14133025340325${String(39000 + n)}`
}

function row(n: number, id: string = accountId(n)): Row {
  const copy = JSON.parse(JSON.stringify(TEMPLATE_ROW)) as Row
  copy.trader.nickName = `Trader ${n + 1}`
  // The bare numbers arrive rounded; only uidAndApi is exact.
  copy.trader.uid = 1316650541126967300
  copy.rankStat.apiIdentity = 1413302534032539600
  copy.traderAccountGradeVO = { ...copy.traderAccountGradeVO, uidAndApi: id }
  copy.rankStat.strRecent7DaysRate = `+${(n + 1).toFixed(2)}%`
  copy.rankStat.strRecent30DaysRate = `+${(n + 101).toFixed(2)}%`
  copy.rankStat.strRecent90DaysRate = `+${(n + 201).toFixed(2)}%`
  copy.rankStat.cumulativeProfitLoss30d = 1_000 - n
  return copy
}

/** Pages 0..N-1 plus the empty page N. */
function boardPages(pageRows: number[] = PROBED_PAGES): Row[][] {
  let n = 0
  const pages = pageRows.map((count) => Array.from({ length: count }, () => row(n++)))
  pages.push([])
  return pages
}

function envelope(result: Row[], total: unknown = PROBED_TOTAL): unknown {
  return { code: 0, timestamp: 1796270000000, data: { result, total, rankType: 'all' } }
}

/** The board as a server: one answer per pageId. */
function boardAnswers(pages: Row[][], total: unknown = PROBED_TOTAL): Map<number, Answer> {
  return new Map(
    pages.map((result, pageId) => [pageId, { status: 200, json: envelope(result, total) }])
  )
}

function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 21,
    slug: 'bingx_futures',
    exchange_id: 21,
    product_type: 'futures',
    trader_kind_scope: 'mixed',
    adapter_slug: 'bingx',
    leaderboard_url: 'https://bingx.com/en/CopyTrading',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: { '7D': 7, '30D': 30, '90D': 90 },
    expected_count: 1000,
    deep_profile_topn: 100,
    positions_topn: 50,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USDT',
    page_size: BINGX_LEADERBOARD_PAGE_SIZE,
    pagination_kind: 'numeric',
    cadence_tier_a: '5 hours',
    cadence_tier_b: '18 hours',
    cadence_tier_d: '2 hours',
    fetch_region: 'local',
    rate_budget_ms: 2_500,
    phase: 2,
    serving_mode: 'shadow',
    status: 'active',
    meta: {},
    ...overrides,
  }
}

interface Served {
  session: FetchSession
  /** pageId of every board request, in order. */
  pageIds: number[]
  requests: Array<{ url: string; headers: Record<string, string>; data: unknown }>
  navigations: string[]
}

/**
 * A session that harvests `template` from the page and whose API answers the
 * board by pageId. `rereadAnswer` replaces the answer of the SECOND pageId 0
 * request (the page-one re-read).
 */
function sessionServing(
  answers: Map<number, Answer>,
  template: ReplayRequestTemplate = harvested(),
  rereadAnswer?: Answer
): Served {
  const served: Served = { session: null as never, pageIds: [], requests: [], navigations: [] }
  const api = {
    post: async (
      url: string,
      options: { headers?: Record<string, string>; data?: unknown }
    ): Promise<{ status: () => number; json: () => Promise<unknown> }> => {
      const pageId = Number(new URL(url).searchParams.get('pageId'))
      const reread = pageId === 0 && served.pageIds.includes(0)
      served.pageIds.push(pageId)
      served.requests.push({ url, headers: options.headers ?? {}, data: options.data })
      const answer = reread && rereadAnswer ? rereadAnswer : answers.get(pageId)
      if (!answer) throw new Error(`unexpected request for pageId ${pageId}`)
      return {
        status: () => answer.status,
        json: async () => {
          if (answer.json === null) throw new Error('not JSON')
          return answer.json
        },
      }
    },
  }
  served.session = {
    sourceSlug: 'bingx_futures',
    paced: async <T>(fn: () => Promise<T>) => fn(),
    api: async () => api,
    page: async () => ({
      goto: async (url: string) => {
        served.navigations.push(url)
        return null
      },
      waitForLoadState: async () => undefined,
      locator: () => ({ first: () => ({ click: async () => undefined }) }),
    }),
    capture: async () => ({
      first: async () => ({ template }),
      dispose: () => undefined,
    }),
  } as unknown as FetchSession
  return served
}

async function capture(
  timeframe: RankingTimeframe,
  answers: Map<number, Answer>,
  options: {
    registered?: typeof BINGX_FUTURES_LEADERBOARD_EXHAUSTION | null
    rereadAnswer?: Answer
  } = {}
) {
  const served = sessionServing(answers, harvested(), options.rereadAnswer)
  const src = source()
  const result = await bingxAdapter.captureLeaderboard!(served.session, src, timeframe)
  if (isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected one page sequence')
  const captured = result as LeaderboardCapture
  const ctx: ParseCtx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-12-03T05:00:00.000Z',
    meta: src.meta,
    timeframe,
  }
  const parsed = captured.parsePages.flatMap(
    (page) => bingxAdapter.parseLeaderboard(page.payload, ctx).rows
  )
  const validated = validateLeaderboardRows(parsed)
  return {
    served,
    captured,
    parsed,
    validated,
    bound: attemptBoundEvidenceForCapture({
      capture: captured,
      source: src,
      timeframe,
      acceptedPopulation: validated.valid.length,
      rejectedRowCount: validated.rejects.length,
      registeredExhaustion:
        options.registered === undefined
          ? BINGX_FUTURES_LEADERBOARD_EXHAUSTION
          : options.registered,
    }),
  }
}

describe('bingx_futures board completeness', () => {
  it('declares a total-derived page count, the account as row key, a page-one re-read and no duplicate', () => {
    expect(BINGX_FUTURES_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'result'],
      row_key_path: ['traderAccountGradeVO', 'uidAndApi'],
      end_signal: { kind: 'reported_total_pages', path: ['data', 'total'] },
      board_version: { kind: 'first_page_reread' },
      max_duplicate_rows: 0,
    })
    expect(BINGX_LEADERBOARD_PAGE_SIZE).toBe(12)
  })

  it.each([7, 30, 90] as const)(
    'binds the %dD capture: fewer rows than the total, every page the total implies, the empty page, page one re-read',
    async (timeframe) => {
      const pages = boardPages()
      const { served, captured, validated, bound } = await capture(timeframe, boardAnswers(pages))

      // pageId counts from 0: the first page is pageId 0, never the harvested pageId 1.
      expect(served.pageIds).toEqual([0, 1, 2, 3, 4, 0])
      expect(served.navigations).toEqual(['https://bingx.com/en/CopyTrading'])
      expect(captured.terminationReason).toBe('empty_page')
      expect(captured.sourcePages).toHaveLength(5)
      expect(captured.sourcePages.map((page) => page.sourceReports.population)).toEqual(
        Array(5).fill({ state: 'not_reported' })
      )
      expect(captured.completeness?.pages.map((p) => [p.row_count, p.end_signal_value])).toEqual([
        [10, 40],
        [12, 40],
        [11, 40],
        [3, 40],
        [0, 40],
      ])
      // 36 rows against a total of 40: the proof is the page count, not the total.
      expect(captured.completeness?.row_keys).toEqual({ observed: 36, distinct: 36, duplicate: 0 })
      expect(validated.valid).toHaveLength(36)
      expect(validated.rejects).toHaveLength(0)
      expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
      expect(bound.built.manifest.assessment).toEqual({
        acquisition_state: 'complete',
        population_state: 'verified',
      })
    }
  )

  it('asks for the All Traders board by copier count and replays the signed request as harvested', async () => {
    const { served } = await capture(30, boardAnswers(boardPages()))
    // No rankType (the harvested rankType=recommend is the 99-row curated list).
    expect(served.requests[0].url).toBe(
      'https://api-app.qq-os.com/api/copy-trade-facade/v1/trader/search' +
        '?pageId=0&pageSize=12&sort=followerNum&order=desc'
    )
    for (const request of served.requests) {
      expect(request.headers).toEqual(harvested().headers)
      expect(request.data).toEqual({ filterDays: 30, conditions: [] })
    }
  })

  it('keeps the signed and device headers out of RAW', async () => {
    const { captured, bound } = await capture(30, boardAnswers(boardPages()))
    const evidence = JSON.stringify([captured.sourcePages, bound.built.manifest])
    expect(evidence).not.toContain(SIGN)
    expect(evidence).not.toContain(DEVICE)
    // RAW records the public URL only (and the hash of the public request).
    expect(captured.sourcePages[0].rawPage.url).toBe(
      'https://api-app.qq-os.com/api/copy-trade-facade/v1/trader/search' +
        '?pageId=0&pageSize=12&sort=followerNum&order=desc'
    )
  })

  it('ranks two accounts of one user as two traders', async () => {
    const pages = boardPages()
    const uid = accountId(0).split('_')[0]
    pages[3][2] = row(35, `${uid}_1413302534032599999`)
    const { parsed, validated, bound } = await capture(30, boardAnswers(pages))
    const ofUser = parsed.filter((r) => r.exchangeTraderId.startsWith(`${uid}_`))
    expect(ofUser.map((r) => r.exchangeTraderId)).toEqual([
      accountId(0),
      `${uid}_1413302534032599999`,
    ])
    expect(validated.valid).toHaveLength(36)
    expect(bound.trustBound).toBe(true)
  })

  it('lists the same members in the same order in every window, with that window’s figures', async () => {
    const byWindow = await Promise.all(
      ([7, 30, 90] as const).map(
        async (tf) => (await capture(tf, boardAnswers(boardPages()))).parsed
      )
    )
    const ids = byWindow.map((rows) => rows.map((r) => r.exchangeTraderId))
    expect(ids[0]).toEqual(ids[1])
    expect(ids[2]).toEqual(ids[1])
    expect(byWindow.map((rows) => rows[0].headlineRoi)).toEqual([1, 101, 201])
    expect(byWindow[2][0].headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.result[].rankStat.strRecent90DaysRate' },
      pnl: { fieldPath: 'data.result[].rankStat.cumulativeProfitLoss90d' },
    })
  })

  it('claims ROI and PnL on the field paths registered for each window', async () => {
    const contract = getRegisteredMetricSourceContract('bingx_futures')
    expect(contract?.fields).toHaveLength(6)
    for (const timeframe of [7, 30, 90] as const) {
      const { parsed } = await capture(timeframe, boardAnswers(boardPages()))
      // The window's registered field of each metric is exactly the parser's claim.
      const registered = Object.fromEntries(
        (contract?.fields ?? [])
          .filter((field) => field.windowKeys.includes(`${timeframe}D`))
          .map((field) => [field.metric, { fieldPath: field.fieldPath }])
      )
      expect(Object.keys(registered).sort()).toEqual(['pnl', 'roi'])
      for (const parsedRow of parsed) {
        expect(parsedRow.headlineMetricSources).toEqual(registered)
      }
      expect(hasRegisteredLeaderboardMetricTrust(source(), timeframe)).toBe(true)
    }
  })

  it('keeps reading past a page with no visible row inside the derived page count', async () => {
    const { served, bound } = await capture(30, boardAnswers(boardPages([10, 0, 11, 3])))
    expect(served.pageIds).toEqual([0, 1, 2, 3, 4, 0])
    expect(bound.trustBound).toBe(true)
  })

  it('does not verify a board that lists an account twice', async () => {
    const pages = boardPages()
    pages[3] = [pages[3][0], pages[3][1], pages[0][4]]
    const { bound } = await capture(30, boardAnswers(pages))
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board whose total moves between pages (a recompute mid-pass)', async () => {
    const pages = boardPages()
    const answers = boardAnswers(pages)
    answers.set(2, { status: 200, json: envelope(pages[2], 39) })
    answers.set(3, { status: 200, json: envelope(pages[3], 39) })
    const { bound } = await capture(30, answers)
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board with rows on the page that must be empty (the total under-reports)', async () => {
    // total 30 implies 3 pages; the page after them still has rows.
    const { served, captured, bound } = await capture(30, boardAnswers(boardPages(), 30))
    expect(served.pageIds).toEqual([0, 1, 2, 3])
    expect(captured.terminationReason).toBe('degenerate_page')
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board that moved between the read and the re-read', async () => {
    const pages = boardPages()
    const moved = [pages[0][1], pages[0][0], ...pages[0].slice(2)]
    const { bound } = await capture(30, boardAnswers(pages), {
      rereadAnswer: { status: 200, json: envelope(moved) },
    })
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify when the re-read fails', async () => {
    const { captured, bound } = await capture(30, boardAnswers(boardPages()), {
      rereadAnswer: { status: 503, json: null },
    })
    expect(captured.completeness?.board_version).toEqual({
      kind: 'first_page_reread',
      reread: null,
    })
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a capture that began on the second page (a 1-based client)', async () => {
    // What the pre-#711 stream did: its first request was pageId 1. Served
    // faithfully, such a client never reads pageId 0 and every proof below
    // still holds for the pages it did read, so the base is pinned by the
    // request itself: page one of the evidence is pageId 0.
    const pages = boardPages()
    const { served, captured } = await capture(30, boardAnswers(pages))
    expect(served.pageIds[0]).toBe(0)
    expect(captured.sourcePages[0].rawPage.payload).toEqual(envelope(pages[0]))
    expect(captured.sourcePages[0].rawPage.url).toContain('pageId=0&')
    expect(captured.sourcePages[0].paginationPosition).toMatchObject({ request_page_index: 1 })
  })

  it('refuses the capture when the source has no registered contract', async () => {
    const { bound } = await capture(30, boardAnswers(boardPages()), { registered: null })
    expect(bound.trustBound).toBe(false)
  })

  it.each([
    ['a signature failure', { code: 100003, data: null }],
    ['a missing row array', { code: 0, data: { total: 40 } }],
    ['a total beyond any board', envelope([row(0)], 50_000)],
    ['a row without an account id', envelope([{ ...row(0), traderAccountGradeVO: {} }])],
    ['a non-JSON body', null],
  ])('keeps %s as upstream-error evidence', async (_label, json) => {
    const { session } = sessionServing(new Map([[0, { status: 200, json }]]))
    await expect(bingxAdapter.captureLeaderboard!(session, source(), 30)).rejects.toBeInstanceOf(
      LeaderboardCaptureUpstreamError
    )
  })

  it.each([
    ['a filtered body', harvested({ body: { filterDays: 30, conditions: [{ exchangeId: 2 }] } })],
    ['another period', harvested({ body: { filterDays: 7, conditions: [] } })],
    ['an extra body field', harvested({ body: { filterDays: 30, conditions: [], keyword: 'x' } })],
    ['an unparsed body', harvested({ body: '{"filterDays":30,"conditions":[]}' })],
    [
      'the spot search',
      harvested({
        url: 'https://api-app.qq-os.com/api/copy-trade-facade/v2/spot/trader/search?pageId=0',
      }),
    ],
    ['a GET', harvested({ method: 'GET' })],
  ])('refuses a harvested request with %s before any board request', async (_label, template) => {
    const served = sessionServing(boardAnswers(boardPages()), template)
    await expect(bingxAdapter.captureLeaderboard!(served.session, source(), 30)).rejects.toThrow(
      '[bingx] harvested'
    )
    expect(served.pageIds).toHaveLength(0)
  })

  it('refuses another page size and the spot source before loading the page', async () => {
    const served = sessionServing(boardAnswers(boardPages()))
    await expect(
      bingxAdapter.captureLeaderboard!(served.session, source({ page_size: 50 }), 30)
    ).rejects.toThrow('page_size must be 12')
    await expect(
      bingxAdapter.captureLeaderboard!(
        served.session,
        source({ slug: 'bingx_spot', meta: { boardKey: 'spot' } }),
        30
      )
    ).rejects.toThrow('only the futures board')
    expect(served.navigations).toHaveLength(0)
  })
})
