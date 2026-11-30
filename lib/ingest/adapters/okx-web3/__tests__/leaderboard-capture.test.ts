/**
 * okx_web3_solana board capture → attempt-bound publication evidence.
 *
 * The smart-money board is live: every production capture of 2026-11-23..30
 * read to a real short final page, but data.totalCount moved while the 168-449
 * pages were read, so the total mode refused all of them (pagination_unknown).
 * The board is now proven complete by bounded drift
 * (OKX_WEB3_LEADERBOARD_EXHAUSTION). The page envelope and row shape are the
 * real ones from fixtures/board-page.json (public probe); the empty page past
 * the end answers totalCount 0 (public probe 2026-11-30).
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import type { RankingTimeframe, SourceRow } from '../../../core/types'
import {
  isPartitionedNumericLeaderboardCapture,
  type LeaderboardCapture,
} from '../../../fetch/capture'
import type { FetchSession } from '../../../fetch/types'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'
import { OKX_WEB3_LEADERBOARD_EXHAUSTION, okxWeb3Adapter } from '../index'

type Payload = Record<string, unknown>
type Row = Record<string, unknown>

const PAGE_SIZE = 20
const PERIOD_TYPE: Record<RankingTimeframe, string> = { 7: '3', 30: '4', 90: '5' }

const FIXTURE = (
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'board-page.json'), 'utf8')) as {
    response: Payload
  }
).response
const TEMPLATE_ROW = ((FIXTURE.data as Payload).rankingInfos as Row[])[0]

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
/** A distinct 32-byte base58 wallet for board row n: the real wallet, last 3 digits replaced. */
function wallet(n: number): string {
  const base = String(TEMPLATE_ROW.walletAddress)
  let digits = ''
  let value = n
  for (let i = 0; i < 3; i += 1) {
    digits = BASE58[value % 58] + digits
    value = Math.floor(value / 58)
  }
  return `${base.slice(0, -3)}${digits}`
}

const ROWS = Array.from({ length: 9_000 }, (_, index) => ({
  ...TEMPLATE_ROW,
  walletAddress: wallet(index + 1),
}))
const board = (count: number): Row[] => ROWS.slice(0, count)

function source(): SourceRow {
  return {
    id: 30,
    slug: 'okx_web3_solana',
    exchange_id: 24,
    product_type: 'onchain',
    trader_kind_scope: 'human',
    adapter_slug: 'okx_web3',
    leaderboard_url: 'https://web3.okx.com/copy-trade/leaderboard/solana',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: { '7D': 7, '1M': 30, '3M': 90 },
    expected_count: 7_309,
    deep_profile_topn: 300,
    positions_topn: 100,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USDC',
    page_size: PAGE_SIZE,
    pagination_kind: 'numeric',
    cadence_tier_a: '5 hours',
    cadence_tier_b: '18 hours',
    cadence_tier_d: '2 hours',
    fetch_region: 'local',
    rate_budget_ms: 2_500,
    phase: 2,
    serving_mode: 'shadow',
    status: 'active',
    meta: { chain_id: '501' },
  }
}

function pagePayload(
  timeframe: RankingTimeframe,
  rankStart: number,
  rows: Row[],
  totalCount: number
): Payload {
  const copy = JSON.parse(JSON.stringify(FIXTURE)) as Payload
  const data = copy.data as Payload
  const periodType = PERIOD_TYPE[timeframe]
  data.rankStart = rankStart
  data.rankEnd = rankStart + PAGE_SIZE
  data.totalCount = totalCount
  ;(data.rankingFilter as Payload).periodType = periodType
  data.rankingInfos = rows.map((row) => ({ ...row, periodType }))
  return copy
}

/**
 * A wallet not yet read climbs above the cursor after page `afterPage`: every
 * wallet between moves down one rank, so the last wallet already read is read
 * again and the climber is never read. The board total does not change.
 */
function climbs(initial: Row[], afterPages: number[]): (pageNo: number) => Row[] {
  const states: Row[][] = [initial]
  for (const _ of afterPages) {
    const previous = states[states.length - 1]
    states.push([previous[previous.length - 1], ...previous.slice(0, -1)])
  }
  return (pageNo) => states[afterPages.filter((afterPage) => pageNo > afterPage).length]
}

const originalFetch = global.fetch

async function captureBoard(
  ranking: (pageNo: number) => Row[],
  options: {
    timeframe?: RankingTimeframe
    reportedTotal?: (pageNo: number, rows: Row[]) => number
    emptiedPage?: number
    registered?: typeof OKX_WEB3_LEADERBOARD_EXHAUSTION | null
  } = {}
) {
  const timeframe = options.timeframe ?? 7
  global.fetch = jest.fn(async (input: string | URL) => {
    const url = new URL(String(input))
    const rankStart = Number(url.searchParams.get('rankStart'))
    const pageNo = rankStart / PAGE_SIZE + 1
    const rows = ranking(pageNo)
    const slice = pageNo === options.emptiedPage ? [] : rows.slice(rankStart, rankStart + PAGE_SIZE)
    // The empty page past the end answers totalCount 0, as the live board does.
    const total = slice.length === 0 ? 0 : (options.reportedTotal?.(pageNo, rows) ?? rows.length)
    const json = pagePayload(timeframe, rankStart, slice, total)
    return { status: 200, json: async () => json } as Response
  }) as unknown as typeof fetch
  const src = source()
  const session = {
    sourceSlug: src.slug,
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const result = await okxWeb3Adapter.captureLeaderboard!(session, src, timeframe)
  if (isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected identity capture')
  const captured = result as LeaderboardCapture
  const ctx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-11-30T12:00:00.000Z',
    meta: src.meta,
  }
  const validated = validateLeaderboardRows(
    captured.parsePages.flatMap(
      (rawPage) => okxWeb3Adapter.parseLeaderboard(rawPage.payload, ctx).rows
    )
  )
  return {
    captured,
    validated,
    bound: attemptBoundEvidenceForCapture({
      capture: captured,
      source: src,
      timeframe,
      acceptedPopulation: validated.valid.length,
      rejectedRowCount: validated.rejects.length,
      registeredExhaustion:
        options.registered === undefined ? OKX_WEB3_LEADERBOARD_EXHAUSTION : options.registered,
    }),
  }
}

afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

describe('okx_web3_solana live board completeness', () => {
  it('declares 1% of the board, never more than 40 rows', () => {
    expect(OKX_WEB3_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'rankingInfos'],
      row_key_path: ['walletAddress'],
      end_signal: { kind: 'short_page' },
      board_version: {
        kind: 'reported_total_drift',
        path: ['data', 'totalCount'],
        max_drift_bps: 100,
      },
      max_duplicate_rows: 40,
    })
  })

  it('binds a quiet board read to its short final page; totalCount is drift evidence', async () => {
    const rows = board(3_351)
    const { captured, validated, bound } = await captureBoard(() => rows)
    expect(captured.terminationReason).toBe('short_page')
    expect(captured.sourcePages).toHaveLength(168)
    expect(captured.sourcePages[0].sourceReports.population).toEqual({ state: 'not_reported' })
    expect(validated.valid).toHaveLength(3_351)
    expect(validated.rejects).toHaveLength(0)
    expect(captured.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 3_351, max: 3_351, last: 3_351 },
    })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('binds the measured 7D shape of attempt 6303: total 3,366 -> 3,351, 5 wallets read twice', async () => {
    // Production 2026-11-30: 168 pages, totals 3,351..3,366 (last 3,351),
    // 3,351 rows observed, 3,346 distinct, 5 duplicates.
    const ranking = climbs(board(3_351), [30, 60, 90, 120, 150])
    const { captured, bound } = await captureBoard(ranking, {
      reportedTotal: (pageNo) => 3_366 - Math.floor(((pageNo - 1) * 15) / 167),
    })
    expect(captured.terminationReason).toBe('short_page')
    expect(captured.completeness?.row_keys).toEqual({
      observed: 3_351,
      distinct: 3_346,
      duplicate: 5,
    })
    expect(captured.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 3_351, max: 3_366, last: 3_351 },
    })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('binds the measured 90D shape: 449 pages, 14 duplicates, total moved by 11', async () => {
    const ranking = climbs(
      board(8_968),
      Array.from({ length: 14 }, (_, index) => 20 + index * 30)
    )
    const { captured, bound } = await captureBoard(ranking, {
      timeframe: 90,
      reportedTotal: (pageNo) => (pageNo <= 200 ? 8_979 : 8_968),
    })
    expect(captured.sourcePages).toHaveLength(449)
    expect(captured.completeness?.row_keys.duplicate).toBe(14)
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('refuses the 30D outlier whose total moved by 185 (attempt 6245)', async () => {
    const rows = board(5_869)
    const { bound } = await captureBoard(() => rows, {
      timeframe: 30,
      reportedTotal: (pageNo) => (pageNo <= 100 ? 6_054 : 5_869),
    })
    expect(bound.trustBound).toBe(false)
  })

  it('binds 33 duplicates (1% of 3,351) and refuses 34', async () => {
    const afterPages = Array.from({ length: 34 }, (_, index) => 2 + index * 4)
    const atAllowance = await captureBoard(climbs(board(3_351), afterPages.slice(0, 33)))
    expect(atAllowance.captured.completeness?.row_keys.duplicate).toBe(33)
    expect(atAllowance.bound.trustBound).toBe(true)

    const above = await captureBoard(climbs(board(3_351), afterPages))
    expect(above.captured.completeness?.row_keys.duplicate).toBe(34)
    expect(above.bound).toMatchObject({ completenessMode: 'exhausted', trustBound: false })
  })

  it('caps the allowance at 40 rows on a large board', async () => {
    // 1% of 8,968 is 89, but max_duplicate_rows caps the allowance at 40.
    const rows = board(8_968)
    const within = await captureBoard(() => rows, { timeframe: 90, reportedTotal: () => 9_008 })
    expect(within.bound.trustBound).toBe(true)
    const short = await captureBoard(() => rows, { timeframe: 90, reportedTotal: () => 9_009 })
    expect(short.captured.completeness?.row_keys.duplicate).toBe(0)
    expect(short.bound.trustBound).toBe(false)
  })

  it('binds a board whose total is a page multiple and ends on the empty page', async () => {
    const rows = board(3_360)
    const { captured, bound } = await captureBoard(() => rows)
    expect(captured.terminationReason).toBe('empty_page')
    expect(captured.sourcePages).toHaveLength(169)
    expect(captured.sourcePages.at(-1)?.rawPage.payload).toMatchObject({
      data: { totalCount: 0, rankingInfos: [] },
    })
    expect(bound.trustBound).toBe(true)
  })

  it('refuses a silently emptied page before the end of the board', async () => {
    const rows = board(3_351)
    const { captured, bound } = await captureBoard(() => rows, { emptiedPage: 90 })
    expect(captured.terminationReason).toBe('empty_page')
    expect(bound.trustBound).toBe(false)
  })

  it('refuses the capture when the source has no registered contract', async () => {
    const rows = board(3_351)
    const { bound } = await captureBoard(() => rows, { registered: null })
    expect(bound.trustBound).toBe(false)
  })
})
