/**
 * bitmart_futures board capture → attempt-bound publication evidence (#712).
 *
 * The boards below are CONSTRUCTED to the shape the SG VPS probe recorded on
 * 2026-11-30 (the raw responses stayed on the VPS): for window_type 2/3/4
 * (7D/30D/90D) the upstream reports data.total = 98 on every page, pages
 * 1..5 of size 20 hold 9/7/2/1/2 visible masters (21, no duplicate; the 77
 * hidden masters are dropped after paging), the three windows list the same
 * masters in the same order with different roi/pnl, and page one re-reads
 * identically. Page 6 is empty. Every row copies the real row shape of
 * fixtures/master-ranking-7d-p1.json (captured 2026-06-12) under its own uuid.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, SourceRow } from '../../../core/types'
import {
  LeaderboardCaptureUpstreamError,
  isPartitionedNumericLeaderboardCapture,
  type LeaderboardCapture,
} from '../../../fetch/capture'
import type { FetchSession } from '../../../fetch/types'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'
import { resolveHeadlineLineage } from '../../../testing/headline-lineage'
import { hasRegisteredLeaderboardMetricTrust } from '../../../serving/metric-trust-publish'
import {
  BITMART_LEADERBOARD_EXHAUSTION,
  BITMART_LEADERBOARD_PAGE_SIZE,
  bitmartAdapter,
} from '../index'

type Row = Record<string, unknown>
type Answer = { status: number; json: unknown }

const TEMPLATE = (
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'master-ranking-7d-p1.json'), 'utf8')) as {
    data: { list: Row[] }
  }
).data.list[0]

const WINDOW_TYPE: Record<RankingTimeframe, number> = { 7: 2, 30: 3, 90: 4 }
/** Visible rows per page as probed (total 98 → ceil(98/20) = 5 pages). */
const PROBED_PAGES = [9, 7, 2, 1, 2]
const PROBED_TOTAL = 98

/** Visible master n (0-based) on the given window: same uuid and order, window-specific values. */
function master(n: number, timeframe: RankingTimeframe): Row {
  return {
    ...TEMPLATE,
    uuid: `bm-master-${String(n + 1).padStart(2, '0')}`,
    master_name: `Master ${n + 1}`,
    roi: ((n % 7) * 0.031 - 0.05 + timeframe / 1_000).toFixed(6),
    pnl: (1_000 - n * 37 + timeframe).toFixed(4),
  }
}

/** One window's pages 1..N plus the empty page N + 1. */
function boardPages(timeframe: RankingTimeframe, pageRows: number[] = PROBED_PAGES): Row[][] {
  let n = 0
  const pages = pageRows.map((count) => Array.from({ length: count }, () => master(n++, timeframe)))
  pages.push([])
  return pages
}

function envelope(list: Row[], total: unknown = PROBED_TOTAL): unknown {
  return { errno: 'OK', message: 'Success', data: { list, total }, success: true }
}

/** Pages 1..N+1 answered in order, then page one again (the re-read). */
function answersFor(pages: Row[][], total: unknown = PROBED_TOTAL): Answer[] {
  const answers = pages.map((list) => ({ status: 200, json: envelope(list, total) }))
  return [...answers, answers[0]]
}

function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 36,
    slug: 'bitmart_futures',
    exchange_id: 36,
    product_type: 'futures',
    trader_kind_scope: 'mixed',
    adapter_slug: 'bitmart',
    leaderboard_url: 'https://www.bitmart.com/en-US/ai/copy-trading',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: { '24H': null, '7D': 7, '1M': 30, '3M': 90 },
    expected_count: 21,
    deep_profile_topn: 100,
    positions_topn: 50,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USDT',
    page_size: BITMART_LEADERBOARD_PAGE_SIZE,
    pagination_kind: 'numeric',
    cadence_tier_a: '5 hours',
    cadence_tier_b: '18 hours',
    cadence_tier_d: '2 hours',
    fetch_region: 'vps_sg',
    rate_budget_ms: 2_500,
    phase: 2,
    serving_mode: 'serving',
    status: 'active',
    meta: {},
    ...overrides,
  }
}

/** A session whose APIRequestContext answers each request in turn. */
function sessionServing(answers: Answer[]): { session: FetchSession; urls: string[] } {
  const urls: string[] = []
  let call = 0
  const api = {
    get: async (url: string, options: { headers?: Record<string, string> }) => {
      if (options?.headers?.['x-bm-contract'] !== '2') throw new Error('missing x-bm-contract')
      urls.push(url)
      const answer = answers[call++]
      if (!answer) throw new Error('unexpected request')
      return { status: () => answer.status, json: async () => answer.json }
    },
  }
  const session = {
    sourceSlug: 'bitmart_futures',
    paced: async <T>(fn: () => Promise<T>) => fn(),
    api: async () => api,
  } as unknown as FetchSession
  return { session, urls }
}

async function capture(
  timeframe: RankingTimeframe,
  answers: Answer[],
  registered: typeof BITMART_LEADERBOARD_EXHAUSTION | null = BITMART_LEADERBOARD_EXHAUSTION
) {
  const { session, urls } = sessionServing(answers)
  const src = source()
  const result = await bitmartAdapter.captureLeaderboard!(session, src, timeframe)
  if (isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected identity capture')
  const captured = result as LeaderboardCapture
  const ctx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-11-30T21:15:00.000Z',
    meta: src.meta,
  }
  const parsed = captured.parsePages.flatMap(
    (page) => bitmartAdapter.parseLeaderboard(page.payload, ctx).rows
  )
  const validated = validateLeaderboardRows(parsed)
  return {
    urls,
    captured,
    parsed,
    validated,
    bound: attemptBoundEvidenceForCapture({
      capture: captured,
      source: src,
      timeframe,
      acceptedPopulation: validated.valid.length,
      rejectedRowCount: validated.rejects.length,
      registeredExhaustion: registered,
    }),
  }
}

describe('bitmart_futures board completeness', () => {
  it('declares a total-derived page count with an empty page after it and a page-one re-read', () => {
    expect(BITMART_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'list'],
      row_key_path: ['uuid'],
      end_signal: { kind: 'reported_total_pages', path: ['data', 'total'] },
      board_version: { kind: 'first_page_reread' },
      max_duplicate_rows: 0,
    })
    expect(BITMART_LEADERBOARD_PAGE_SIZE).toBe(20)
  })

  it.each([7, 30, 90] as const)(
    'binds the native %dD board: pages 1..5, the empty page 6, page one re-read',
    async (timeframe) => {
      const pages = boardPages(timeframe)
      const { urls, captured, validated, bound } = await capture(timeframe, answersFor(pages))

      const expectedPages = [1, 2, 3, 4, 5, 6, 1]
      expect(urls).toEqual(
        expectedPages.map(
          (page) =>
            'https://www.bitmart.com/gw-api/contract-tiger/forward/v1/ifcontract/' +
            `copytrade-streamer/master/master-ranking?page=${page}&size=20&order=5` +
            `&window_type=${WINDOW_TYPE[timeframe]}&comment_switch=true&chart_switch=false` +
            '&master_type=1'
        )
      )
      expect(captured.terminationReason).toBe('empty_page')
      expect(captured.sourcePages).toHaveLength(6)
      expect(captured.sourcePages[0].rawPage.payload).toEqual(envelope(pages[0]))
      // data.total counts hidden masters: it is the end signal, never a population.
      expect(captured.sourcePages.map((page) => page.sourceReports.population)).toEqual(
        Array(6).fill({ state: 'not_reported' })
      )
      expect(captured.completeness?.pages.map((p) => [p.row_count, p.end_signal_value])).toEqual([
        [9, 98],
        [7, 98],
        [2, 98],
        [1, 98],
        [2, 98],
        [0, 98],
      ])
      expect(captured.completeness?.row_keys).toEqual({ observed: 21, distinct: 21, duplicate: 0 })
      expect(captured.parsePages).toHaveLength(5)
      expect(validated.valid).toHaveLength(21)
      expect(validated.rejects).toHaveLength(0)
      expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
      expect(bound.built.manifest.assessment).toEqual({
        acquisition_state: 'complete',
        population_state: 'verified',
      })
    }
  )

  it('reads each window its own values for the same masters', async () => {
    const byWindow = await Promise.all(
      ([7, 30, 90] as const).map(async (timeframe) => {
        const { parsed } = await capture(timeframe, answersFor(boardPages(timeframe)))
        return parsed
      })
    )
    const ids = byWindow.map((rows) => rows.map((row) => row.exchangeTraderId))
    expect(ids[1]).toEqual(ids[0])
    expect(ids[2]).toEqual(ids[0])
    expect(new Set(byWindow.map((rows) => rows[0].headlineRoi)).size).toBe(3)
  })

  it('claims ROI and PnL on the registered board field paths in every window', async () => {
    const { parsed } = await capture(90, answersFor(boardPages(90)))
    expect(parsed[0]).toMatchObject({
      headlineRoi: Math.round(Number(master(0, 90).roi) * 1e6) / 1e4,
      headlinePnl: Number(master(0, 90).pnl),
      headlineMetricSources: {
        roi: { fieldPath: 'data.list[].roi' },
        pnl: { fieldPath: 'data.list[].pnl' },
      },
    })
    expect(resolveHeadlineLineage(parsed, 'bitmart_futures')).toEqual({
      resolved: 42,
      unresolved: [],
    })
    for (const timeframe of [7, 30, 90] as const) {
      expect(hasRegisteredLeaderboardMetricTrust(source(), timeframe)).toBe(true)
    }
  })

  it('keeps reading past an empty page inside the derived page count', async () => {
    const pages = boardPages(7, [9, 7, 0, 3, 2])
    const { urls, captured, bound } = await capture(7, answersFor(pages))
    expect(urls).toHaveLength(7)
    expect(captured.completeness?.pages.map((p) => p.row_count)).toEqual([9, 7, 0, 3, 2, 0])
    expect(captured.parsePages).toHaveLength(4)
    expect(bound.trustBound).toBe(true)
  })

  it('accepts an empty page past the end that reports no total', async () => {
    const pages = boardPages(7)
    const answers = answersFor(pages)
    answers[5] = {
      status: 200,
      json: { errno: 'OK', message: 'Success', data: { list: [] }, success: true },
    }
    const { captured, bound } = await capture(7, answers)
    expect(captured.completeness?.pages.at(-1)?.end_signal_value).toBeNull()
    expect(bound.trustBound).toBe(true)
  })

  it('does not verify a board with rows past the page count its total implies (a missed page)', async () => {
    // The total under-reports the board: it implies 4 pages, but page 5 has rows.
    const pages = boardPages(7, [9, 7, 2, 1, 2])
    const answers = pages.map((list) => ({ status: 200, json: envelope(list, 78) }))
    const { urls, captured, bound } = await capture(7, answers)
    expect(urls).toHaveLength(5)
    expect(captured.terminationReason).toBe('degenerate_page')
    expect(captured.parsePages).toHaveLength(4)
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board whose total moves between pages', async () => {
    const pages = boardPages(7)
    const answers = answersFor(pages)
    answers[2] = { status: 200, json: envelope(pages[2], 99) }
    const { bound } = await capture(7, answers)
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board that moved between the read and the re-read', async () => {
    const pages = boardPages(7)
    const answers = answersFor(pages)
    const moved = [pages[0][1], pages[0][0], ...pages[0].slice(2)]
    answers[6] = { status: 200, json: envelope(moved) }
    const { bound } = await capture(7, answers)
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify when the re-read fails', async () => {
    const answers = answersFor(boardPages(7))
    answers[6] = { status: 503, json: null }
    const { captured, bound } = await capture(7, answers)
    expect(captured.completeness?.board_version).toEqual({
      kind: 'first_page_reread',
      reread: null,
    })
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board that lists a master on two pages', async () => {
    const pages = boardPages(7)
    pages[4] = [pages[4][0], pages[0][0]]
    const { bound } = await capture(7, answersFor(pages))
    expect(bound.trustBound).toBe(false)
  })

  it('refuses the capture when the source has no registered contract', async () => {
    const { bound } = await capture(7, answersFor(boardPages(7)), null)
    expect(bound.trustBound).toBe(false)
  })

  it.each([
    ['a gateway error envelope', { errno: 'ERR', success: false, data: null }],
    ['a missing row array', { errno: 'OK', success: true, data: { total: 98 } }],
    ['a total beyond any board', envelope([master(0, 7)], 5_000)],
    ['a non-JSON body', null],
  ])('keeps %s as upstream-error evidence', async (_label, json) => {
    const { session } = sessionServing([{ status: 200, json }])
    let caught: unknown
    try {
      await bitmartAdapter.captureLeaderboard!(session, source(), 7)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LeaderboardCaptureUpstreamError)
    expect(caught).toMatchObject({
      capture: {
        terminationReason: 'upstream_error',
        sourcePages: [{ httpStatus: 200, rawPage: { payload: json } }],
      },
    })
  })

  it('keeps a page missing mid-board (HTTP 503) as upstream-error evidence', async () => {
    const answers = answersFor(boardPages(7))
    answers[2] = { status: 503, json: { errno: 'ERR' } }
    const { session } = sessionServing(answers)
    await expect(bitmartAdapter.captureLeaderboard!(session, source(), 7)).rejects.toBeInstanceOf(
      LeaderboardCaptureUpstreamError
    )
  })

  it('refuses a source configured with another page size before any request', async () => {
    const { session, urls } = sessionServing([])
    await expect(
      bitmartAdapter.captureLeaderboard!(session, source({ page_size: 50 }), 7)
    ).rejects.toThrow('page_size must be 20')
    expect(urls).toHaveLength(0)
  })
})
