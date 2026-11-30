/**
 * gtrade window board capture → attempt-bound publication evidence.
 *
 * GET /api/leaderboard/{7|30|90}?chainId answers one window's whole published
 * board (top 25 by USD PnL) as a bare JSON array with no pagination (public
 * probe 2026-11-30). The rows below are the real rows of
 * fixtures/leaderboard-all.json; a 25-row board is built from their shape.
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
  GTRADE_LEADERBOARD_EXHAUSTION,
  GTRADE_LEADERBOARD_PAGE_SIZE,
  gtradeAdapter,
} from '../index'

type Row = Record<string, unknown>

const BY_TF = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'leaderboard-all.json'), 'utf8')
) as Record<string, Row[]>

/** A 25-row window board: the real rows first, then distinct wallets of the same shape. */
function board(timeframe: RankingTimeframe, size = 25): Row[] {
  const real = BY_TF[String(timeframe)]
  return Array.from({ length: size }, (_, index) =>
    index < real.length
      ? real[index]
      : {
          ...real[real.length - 1],
          address: `0x${(index + 1).toString(16).padStart(40, '0')}`,
          total_pnl_usd: 1_000 - index,
        }
  )
}

function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 32,
    slug: 'gtrade',
    exchange_id: 22,
    product_type: 'onchain',
    trader_kind_scope: 'human',
    adapter_slug: 'gtrade',
    leaderboard_url: 'https://gains.trade/leaderboard',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: 25,
    deep_profile_topn: 300,
    positions_topn: 100,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USDC',
    page_size: GTRADE_LEADERBOARD_PAGE_SIZE,
    pagination_kind: 'numeric',
    cadence_tier_a: '5 hours',
    cadence_tier_b: '18 hours',
    cadence_tier_d: '2 hours',
    fetch_region: 'local',
    rate_budget_ms: 2_500,
    phase: 2,
    serving_mode: 'shadow',
    status: 'active',
    meta: { chain_id: '42161' },
    ...overrides,
  }
}

const session = {
  sourceSlug: 'gtrade',
  paced: async <T>(fn: () => Promise<T>) => fn(),
} as unknown as FetchSession

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

/** Answers each request in turn (the board read, then the re-read). */
function serve(answers: Array<{ status: number; json: unknown }>): jest.Mock {
  let call = 0
  const fetchMock = jest.fn(async () => {
    const answer = answers[call++]
    if (!answer) throw new Error('unexpected request')
    return { status: answer.status, json: async () => answer.json } as Response
  })
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

async function capture(
  timeframe: RankingTimeframe,
  answers: Array<{ status: number; json: unknown }>,
  registered: typeof GTRADE_LEADERBOARD_EXHAUSTION | null = GTRADE_LEADERBOARD_EXHAUSTION
) {
  const fetchMock = serve(answers)
  const src = source()
  const result = await gtradeAdapter.captureLeaderboard!(session, src, timeframe)
  if (isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected identity capture')
  const captured = result as LeaderboardCapture
  const ctx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-11-30T12:00:00.000Z',
    meta: src.meta,
  }
  const parsed = captured.parsePages.flatMap(
    (page) => gtradeAdapter.parseLeaderboard(page.payload, ctx).rows
  )
  const validated = validateLeaderboardRows(parsed)
  return {
    fetchMock,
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

describe('gtrade window board completeness', () => {
  it('declares a root-array board, short against the page-size ceiling, re-read once', () => {
    expect(GTRADE_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: [],
      row_key_path: ['address'],
      end_signal: { kind: 'short_page' },
      board_version: { kind: 'first_page_reread' },
      max_duplicate_rows: 0,
    })
    expect(GTRADE_LEADERBOARD_PAGE_SIZE).toBe(1_000)
  })

  it.each([7, 30, 90] as const)(
    'binds the %dD board: one verbatim response and its identical re-read',
    async (timeframe) => {
      const rows = board(timeframe)
      const { fetchMock, captured, validated, bound } = await capture(timeframe, [
        { status: 200, json: rows },
        { status: 200, json: rows },
      ])
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const urls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]))
      expect(urls).toEqual([
        `https://backend-global.gains.trade/api/leaderboard/${timeframe}?chainId=42161&page=1`,
        `https://backend-global.gains.trade/api/leaderboard/${timeframe}?chainId=42161&page=1`,
      ])
      expect(captured.terminationReason).toBe('short_page')
      expect(captured.sourcePages).toHaveLength(1)
      expect(captured.sourcePages[0].rawPage.payload).toEqual(rows)
      expect(captured.sourcePages[0].sourceReports.population).toEqual({ state: 'not_reported' })
      expect(captured.completeness?.row_keys).toEqual({ observed: 25, distinct: 25, duplicate: 0 })
      expect(validated.valid).toHaveLength(25)
      expect(validated.rejects).toHaveLength(0)
      expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
    }
  )

  it('keeps the upstream order as rank and claims only the USD PnL', async () => {
    const rows = board(7)
    const { parsed } = await capture(7, [
      { status: 200, json: rows },
      { status: 200, json: rows },
    ])
    expect(parsed.map((row) => row.rank)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
    expect(parsed[0]).toMatchObject({
      exchangeTraderId: String(rows[0].address).toLowerCase(),
      headlineRoi: null,
      headlinePnl: rows[0].total_pnl_usd,
      headlineMetricSources: { pnl: { fieldPath: '[].total_pnl_usd' } },
    })
    expect(resolveHeadlineLineage(parsed, 'gtrade')).toEqual({ resolved: 25, unresolved: [] })
    expect(hasRegisteredLeaderboardMetricTrust(source(), 7)).toBe(true)
  })

  it('never reads collateral-unit total_pnl as USD', async () => {
    const rows = board(7).map((row, index) => (index === 0 ? { ...row, total_pnl_usd: null } : row))
    const { parsed } = await capture(7, [
      { status: 200, json: rows },
      { status: 200, json: rows },
    ])
    expect(parsed[0].headlinePnl).toBeNull()
    expect(parsed[0].headlineMetricSources).toBeUndefined()
  })

  it('does not verify a board that moved between the read and the re-read', async () => {
    const rows = board(7)
    const moved = [rows[1], rows[0], ...rows.slice(2)]
    const { bound } = await capture(7, [
      { status: 200, json: rows },
      { status: 200, json: moved },
    ])
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify when the re-read fails', async () => {
    const rows = board(7)
    const { captured, bound } = await capture(7, [
      { status: 200, json: rows },
      { status: 503, json: null },
    ])
    expect(captured.completeness?.board_version).toEqual({
      kind: 'first_page_reread',
      reread: null,
    })
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a board that lists a wallet twice', async () => {
    const rows = board(7)
    const twice = [...rows.slice(0, 24), rows[0]]
    const { bound } = await capture(7, [
      { status: 200, json: twice },
      { status: 200, json: twice },
    ])
    expect(bound.trustBound).toBe(false)
  })

  it('does not verify a response that fills the page-size ceiling', async () => {
    const rows = board(7, GTRADE_LEADERBOARD_PAGE_SIZE)
    const { captured, bound } = await capture(7, [
      { status: 200, json: rows },
      { status: 200, json: rows },
    ])
    expect(captured.terminationReason).toBe('safety_limit')
    expect(bound.trustBound).toBe(false)
  })

  it('refuses the capture when the source has no registered contract', async () => {
    const rows = board(7)
    const { bound } = await capture(
      7,
      [
        { status: 200, json: rows },
        { status: 200, json: rows },
      ],
      null
    )
    expect(bound.trustBound).toBe(false)
  })

  it.each([
    ['an object envelope', { '7': [] }],
    ['a non-object row', ['0xabc']],
    ['a non-JSON body', null],
  ])('keeps %s as upstream-error evidence', async (_label, json) => {
    serve([{ status: 200, json }])
    let caught: unknown
    try {
      await gtradeAdapter.captureLeaderboard!(session, source(), 7)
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

  it('refuses a source configured with another page size before any request', async () => {
    const fetchMock = serve([])
    await expect(
      gtradeAdapter.captureLeaderboard!(session, source({ page_size: 25 }), 7)
    ).rejects.toThrow('page_size 1000')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
