/**
 * bitfinex latest-snapshot capture → attempt-bound publication evidence.
 *
 * Public probe 2026-11-30: /hist over [start=t, end=later] answers exactly the
 * snapshot at t (plu_diff:1w: 204 rows, ranks 1..204, 22 anonymous "-"), and
 * ignores page=1. Row shape is the real one from fixtures/board-page.json.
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
import { BlockedUpstreamError } from '../../../fetch/rate-limiter'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'
import { resolveHeadlineLineage } from '../../../testing/headline-lineage'
import { hasRegisteredLeaderboardMetricTrust } from '../../../serving/metric-trust-publish'
import {
  BITFINEX_LEADERBOARD_EXHAUSTION,
  BITFINEX_LEADERBOARD_PAGE_SIZE,
  bitfinexAdapter,
} from '../index'

type Row = unknown[]

const TEMPLATE = (
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'board-page.json'), 'utf8')) as {
    boards: { plu_diff: { rows: Row[] } }
  }
).boards.plu_diff.rows[0]

const NOW = Date.parse('2026-11-30T19:00:00.000Z')
const TS = Date.parse('2026-11-30T00:00:00.000Z')
const PREVIOUS_TS = TS - 7 * 86_400_000

/** A snapshot of n rows ranked 1..n at ts; positions in `anonymous` are "-". */
function snapshot(n: number, anonymous: number[] = [], ts = TS): Row[] {
  return Array.from({ length: n }, (_, index) => {
    const row = [...TEMPLATE]
    row[0] = ts
    row[2] = anonymous.includes(index + 1) ? '-' : `trader_${index + 1}`
    row[3] = index + 1
    row[6] = 1_000_000 - index * 1_000
    return row
  })
}

/** The production shape: 204 rows, 22 anonymous. */
const ANONYMOUS = Array.from({ length: 22 }, (_, i) => 9 + i * 9)
const BOARD = snapshot(204, ANONYMOUS)

function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 33,
    slug: 'bitfinex',
    exchange_id: 19,
    product_type: 'futures',
    trader_kind_scope: 'human',
    adapter_slug: 'bitfinex',
    leaderboard_url: 'https://trading.bitfinex.com/leaderboard',
    timeframes_native: [7, 30],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: 211,
    deep_profile_topn: 0,
    positions_topn: 0,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USD',
    page_size: BITFINEX_LEADERBOARD_PAGE_SIZE,
    pagination_kind: 'numeric',
    cadence_tier_a: '12 hours',
    cadence_tier_b: '19 hours',
    cadence_tier_d: '2 hours',
    fetch_region: 'local',
    rate_budget_ms: 2_500,
    phase: 3,
    serving_mode: 'shadow',
    status: 'active',
    meta: { symbol: 'tGLOBAL', board_key: 'plu_diff' },
    ...overrides,
  }
}

const session = {
  sourceSlug: 'bitfinex',
  paced: async <T>(fn: () => Promise<T>) => fn(),
} as unknown as FetchSession

const originalFetch = global.fetch
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW)
})
afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

/** Discovery answers the newest row; the board request and its re-read follow. */
function serve(
  board: unknown,
  options: { reread?: unknown; discovered?: number; boardStatus?: number } = {}
): jest.Mock {
  const answers = [
    { status: 200, json: [[options.discovered ?? TS, null, 'trader_1', 1]] },
    { status: options.boardStatus ?? 200, json: board },
    { status: 200, json: options.reread ?? board },
  ]
  let call = 0
  const fetchMock = jest.fn(async () => {
    const answer = answers[call++]
    if (!answer) throw new Error('unexpected request')
    return {
      ok: answer.status >= 200 && answer.status <= 299,
      status: answer.status,
      json: async () => answer.json,
    } as Response
  })
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

async function capture(
  timeframe: RankingTimeframe,
  board: Row[],
  options: Parameters<typeof serve>[1] & {
    registered?: typeof BITFINEX_LEADERBOARD_EXHAUSTION | null
  } = {}
) {
  const fetchMock = serve(board, options)
  const src = source()
  const result = await bitfinexAdapter.captureLeaderboard!(session, src, timeframe)
  if (isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected identity capture')
  const captured = result as LeaderboardCapture
  const ctx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-11-30T19:00:00.000Z',
    meta: src.meta,
  }
  const parsed = captured.parsePages.flatMap(
    (page) => bitfinexAdapter.parseLeaderboard(page.payload, ctx).rows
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
      registeredExhaustion:
        options.registered === undefined ? BITFINEX_LEADERBOARD_EXHAUSTION : options.registered,
    }),
  }
}

describe('bitfinex latest ranked snapshot', () => {
  it('declares the ranked-snapshot proof over the verbatim row arrays', () => {
    expect(BITFINEX_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: [],
      row_key_path: ['2'],
      end_signal: { kind: 'short_page' },
      board_version: { kind: 'first_page_reread' },
      max_duplicate_rows: 0,
      ranked_snapshot: {
        kind: 'contiguous_rank',
        timestamp_path: ['0'],
        rank_path: ['3'],
        placeholder_keys: ['-'],
      },
    })
    expect(BITFINEX_LEADERBOARD_PAGE_SIZE).toBe(2_500)
  })

  it.each([
    [7, '1w'],
    [30, '1M'],
  ] as const)('binds the measured %dD shape: 204 rows, 22 anonymous', async (timeframe, period) => {
    const { fetchMock, captured, validated, bound } = await capture(timeframe, BOARD)
    const urls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]))
    const base = `https://api-pub.bitfinex.com/v2/rankings/plu_diff:${period}:tGLOBAL:USD/hist`
    expect(urls).toEqual([
      `${base}?limit=1&sort=-1`,
      `${base}?start=${TS}&end=${NOW}&limit=2500&sort=-1&page=1`,
      `${base}?start=${TS}&end=${NOW}&limit=2500&sort=-1&page=1`,
    ])
    expect(captured.terminationReason).toBe('short_page')
    expect(captured.sourcePages).toHaveLength(1)
    expect(captured.sourcePages[0].rawPage.payload).toEqual(BOARD)
    expect(captured.completeness?.row_keys).toEqual({ observed: 182, distinct: 182, duplicate: 0 })
    expect(captured.completeness?.ranked_snapshot).toEqual({
      placeholder_rows: 22,
      snapshot_timestamps: 1,
      latest_timestamp: TS,
      rank_min: 1,
      rank_max: 204,
      distinct_ranks: 204,
    })
    expect(validated.valid).toHaveLength(182)
    expect(validated.rejects).toHaveLength(0)
    expect(bound.built.manifest.population).toMatchObject({
      observed_row_count: 204,
      accepted_population: 182,
      rejected_row_count: 0,
      deduplicated_row_count: 22,
    })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('keeps the row rank and claims only the USD value', async () => {
    const { parsed } = await capture(7, BOARD)
    expect(parsed[0]).toMatchObject({
      exchangeTraderId: 'trader_1',
      rank: 1,
      headlineRoi: null,
      headlinePnl: 1_000_000,
      headlineMetricSources: { pnl: { fieldPath: '[][6]' } },
    })
    expect(parsed.find((row) => row.exchangeTraderId === 'trader_10')?.rank).toBe(10)
    expect(parsed.some((row) => row.exchangeTraderId === '-')).toBe(false)
    expect(resolveHeadlineLineage(parsed, 'bitfinex')).toEqual({ resolved: 182, unresolved: [] })
    expect(hasRegisteredLeaderboardMetricTrust(source(), 7)).toBe(true)
    expect(hasRegisteredLeaderboardMetricTrust(source(), 30)).toBe(true)
  })

  it('refuses a rank gap', async () => {
    const gapped = BOARD.map((row) => {
      const copy = [...row]
      if ((copy[3] as number) > 100) copy[3] = (copy[3] as number) + 1
      return copy
    })
    expect((await capture(7, gapped)).bound.trustBound).toBe(false)
  })

  it('refuses rows from two snapshots (a newer one appeared after discovery)', async () => {
    const mixed = [...snapshot(10, [], TS + 7 * 86_400_000), ...BOARD]
    const { captured, bound } = await capture(7, mixed)
    expect(captured.completeness?.ranked_snapshot?.snapshot_timestamps).toBe(2)
    expect(bound.trustBound).toBe(false)
  })

  it('refuses an older snapshot mixed in', async () => {
    const mixed = [...BOARD, ...snapshot(5, [], PREVIOUS_TS)]
    expect((await capture(7, mixed)).bound.trustBound).toBe(false)
  })

  it('refuses a trader listed twice', async () => {
    const twice = BOARD.map((row) => [...row])
    twice[150][2] = 'trader_1'
    const { captured, bound } = await capture(7, twice)
    expect(captured.completeness?.row_keys.duplicate).toBe(1)
    expect(bound.trustBound).toBe(false)
  })

  it('refuses a snapshot that changed on the re-read', async () => {
    const reread = BOARD.map((row) => [...row])
    reread[9][2] = 'unmasked'
    expect((await capture(7, BOARD, { reread })).bound.trustBound).toBe(false)
  })

  it('refuses a response at the limit (the snapshot may continue)', async () => {
    const full = snapshot(BITFINEX_LEADERBOARD_PAGE_SIZE, [5])
    const { captured, bound } = await capture(7, full)
    expect(captured.terminationReason).toBe('safety_limit')
    expect(bound.trustBound).toBe(false)
  })

  it('refuses the capture when the source has no registered contract', async () => {
    expect((await capture(7, BOARD, { registered: null })).bound.trustBound).toBe(false)
  })

  it('keeps an upstream error answer as evidence', async () => {
    const error = ['error', 10020, 'time_interval: invalid']
    serve(error, { boardStatus: 500 })
    let caught: unknown
    try {
      await bitfinexAdapter.captureLeaderboard!(session, source(), 7)
    } catch (cause) {
      caught = cause
    }
    expect(caught).toBeInstanceOf(LeaderboardCaptureUpstreamError)
    expect(caught).toMatchObject({
      capture: { sourcePages: [{ httpStatus: 500, rawPage: { payload: error } }] },
    })
  })

  it('fails before the board request when the latest snapshot is stale', async () => {
    const fetchMock = serve(BOARD, { discovered: TS - 30 * 86_400_000 })
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 7)).rejects.toThrow(
      'stale plu_diff:1w board'
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refuses another page size, a 90D window or another board key before any request', async () => {
    const fetchMock = serve(BOARD)
    await expect(
      bitfinexAdapter.captureLeaderboard!(session, source({ page_size: 250 }), 7)
    ).rejects.toThrow('page_size 2500')
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 90)).rejects.toThrow(
      'no native period for 90d'
    )
    await expect(
      bitfinexAdapter.captureLeaderboard!(session, source({ meta: { board_key: 'plu' } }), 7)
    ).rejects.toThrow('plu_diff board only')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

/**
 * #881: production held pagination_kind NULL, so every run refused before a
 * request. These cases pin that refusal and run the capture against the
 * public board as read on 2026-12-03 (plu_diff:1w, snapshot 2026-11-30:
 * 193 rows, ranks 1..193, 21 anonymous "-").
 */
describe('bitfinex capture with the production source row (#881)', () => {
  const PROBED = (
    JSON.parse(readFileSync(join(__dirname, 'fixtures', 'board-1w-2026-12-03.json'), 'utf8')) as {
      rows: Row[]
    }
  ).rows

  /** Each request answers the next entry; anything past them is a bug. */
  function serveSequence(answers: Array<{ status: number; json: unknown }>): jest.Mock {
    let call = 0
    const fetchMock = jest.fn(async () => {
      const answer = answers[call++]
      if (!answer) throw new Error('unexpected request')
      return {
        ok: answer.status >= 200 && answer.status <= 299,
        status: answer.status,
        json: async () => answer.json,
      } as Response
    })
    global.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
  }

  it('refuses a NULL pagination_kind before any request', async () => {
    const fetchMock = serve(BOARD)
    await expect(
      bitfinexAdapter.captureLeaderboard!(session, source({ pagination_kind: null }), 7)
    ).rejects.toThrow('requires numeric sources.pagination_kind')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('binds the probed board: one short page, exhausted and trusted', async () => {
    expect(PROBED[0][0]).toBe(TS)
    const { fetchMock, captured, validated, bound } = await capture(7, PROBED)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(captured.terminationReason).toBe('short_page')
    expect(captured.sourcePages).toHaveLength(1)
    expect(captured.sourcePages[0].rawPage.payload).toEqual(PROBED)
    expect(captured.completeness?.ranked_snapshot).toEqual({
      placeholder_rows: 21,
      snapshot_timestamps: 1,
      latest_timestamp: TS,
      rank_min: 1,
      rank_max: 193,
      distinct_ranks: 193,
    })
    expect(validated.valid).toHaveLength(172)
    expect(validated.rejects).toHaveLength(0)
    expect(bound.built.manifest.population).toMatchObject({
      observed_row_count: 193,
      accepted_population: 172,
      rejected_row_count: 0,
      deduplicated_row_count: 21,
    })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('never trusts an empty board answer', async () => {
    const { captured, bound } = await capture(7, [])
    expect(captured.terminationReason).toBe('empty_page')
    expect(bound.trustBound).toBe(false)
  })

  it('fails before the board request when discovery answers no snapshot', async () => {
    // Public probe 2026-12-03: one newest-first discovery read answered [].
    const fetchMock = serveSequence([{ status: 200, json: [] }])
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 30)).rejects.toThrow(
      'no plu_diff:1M snapshot timestamp'
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('fails on an HTTP error at discovery, and reports a block to the gate', async () => {
    serveSequence([{ status: 500, json: ['error', 10020, 'time_interval: invalid'] }])
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 7)).rejects.toThrow(
      '[bitfinex] HTTP 500'
    )
    serveSequence([{ status: 429, json: null }])
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 7)).rejects.toBeInstanceOf(
      BlockedUpstreamError
    )
  })

  it('keeps a blocked board answer as evidence, never as a board', async () => {
    serve(null, { boardStatus: 429 })
    await expect(bitfinexAdapter.captureLeaderboard!(session, source(), 7)).rejects.toBeInstanceOf(
      LeaderboardCaptureUpstreamError
    )
  })
})
