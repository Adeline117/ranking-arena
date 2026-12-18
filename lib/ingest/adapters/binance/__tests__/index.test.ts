import { readFileSync } from 'fs'
import { join } from 'path'
import {
  LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
  buildLeaderboardAcquisitionManifestV3,
} from '../../../acquisition-manifest'
import type { SourceRow } from '../../../core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import { LeaderboardCaptureUpstreamError } from '../../../fetch/capture'
import { CopierPageCapReachedError } from '../../../core/history-page-cap'
import { captureHistoryAcquisition } from '../../../history-acquisition'
import { assessLeaderboardNativeWindowRequest } from '../../../leaderboard-request-evidence'
import {
  BINANCE_FUTURES_COPIER_PAGE_SIZE,
  BINANCE_FUTURES_LEADERBOARD_EXHAUSTION,
  binanceAdapter,
  projectBinanceLeaderboardRequest,
} from '../index'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'
import { validateLeaderboardRows } from '../../../staging/validate'

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Record<
    string,
    unknown
  >
}

function source(meta: Record<string, unknown> = {}): SourceRow {
  return {
    id: 1,
    slug: 'binance_futures',
    exchange_id: 1,
    product_type: 'futures',
    trader_kind_scope: 'human',
    adapter_slug: 'binance',
    leaderboard_url: 'https://www.binance.com/en/copy-trading',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: 9_806,
    deep_profile_topn: 300,
    positions_topn: 100,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'top10',
    currency: 'USDT',
    page_size: 20,
    pagination_kind: 'numeric',
    cadence_tier_a: '4 hours',
    cadence_tier_b: '12 hours',
    cadence_tier_d: '1 hour',
    fetch_region: 'vps_sg',
    rate_budget_ms: 2_500,
    phase: 3,
    serving_mode: 'shadow',
    status: 'active',
    meta: { boardKey: 'futures', ...meta },
  }
}

function session(
  respond: (request: ReplayRequestTemplate) => Promise<{ status: number; json: unknown }>
): { session: FetchSession; page: { goto: jest.Mock; waitForLoadState: jest.Mock } } {
  const page = {
    goto: jest.fn(async () => undefined),
    waitForLoadState: jest.fn(async () => undefined),
  }
  return {
    page,
    session: {
      sourceSlug: 'binance_futures',
      page: async () => page,
      pageFetch: respond,
      paced: async <T>(fn: () => Promise<T>) => fn(),
    } as unknown as FetchSession,
  }
}

function withRows(
  name: string,
  rows: unknown[],
  total: unknown = rows.length
): Record<string, unknown> {
  const payload = fixture(name)
  const data = payload.data as Record<string, unknown>
  data.list = rows
  data.total = total
  return payload
}

function historyEnvelope(rows: unknown[], total: number): Record<string, unknown> {
  return { code: '000000', success: true, data: { list: rows, total } }
}

function historyVerifier(src: SourceRow) {
  const verifier = binanceAdapter.historyTerminalVerifier?.(src, 'position_history')
  if (!verifier) throw new Error('expected the reviewed Binance position-history verifier')
  return verifier
}

describe('Binance live board completeness', () => {
  const PAGE_SIZE = 4
  const template = (fixture('leaderboard-p1.json').data as { list: Array<Record<string, unknown>> })
    .list[0]
  const trader = (n: number) => ({ ...template, leadPortfolioId: String(4_000_000_000 + n) })
  const board = (count: number) => Array.from({ length: count }, (_, index) => trader(index + 1))
  const live = { ...source(), page_size: PAGE_SIZE }

  /** Serve `ranking(pageNumber)` (the board as it is when that page is read), one page at a time. */
  async function capture(ranking: (pageNumber: number) => Array<Record<string, unknown>>) {
    const { session: fetchSession } = session(async (request) => {
      const pageNumber = (request.body as { pageNumber: number }).pageNumber
      const rows = ranking(pageNumber)
      const payload = withRows(
        'leaderboard-p1.json',
        rows.slice((pageNumber - 1) * PAGE_SIZE, pageNumber * PAGE_SIZE),
        rows.length
      )
      return { status: 200, json: payload }
    })
    const result = await binanceAdapter.captureLeaderboard!(fetchSession, live, 30)
    const parsed = result.parsePages.flatMap(
      (page) =>
        binanceAdapter.parseLeaderboard(page.payload, {
          sourceSlug: live.slug,
          currency: live.currency,
          tfLabelMap: live.tf_label_map,
          scrapedAt: '2026-11-18T12:00:00.000Z',
          meta: live.meta,
        }).rows
    )
    const validated = validateLeaderboardRows(parsed)
    return {
      result,
      bound: attemptBoundEvidenceForCapture({
        capture: result,
        source: live,
        timeframe: 30,
        acceptedPopulation: validated.valid.length,
        rejectedRowCount: validated.rejects.length,
        registeredExhaustion: BINANCE_FUTURES_LEADERBOARD_EXHAUSTION,
      }),
    }
  }

  it('declares 1% of the board, never more than 200 rows', () => {
    expect(BINANCE_FUTURES_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'list'],
      row_key_path: ['leadPortfolioId'],
      end_signal: { kind: 'short_page' },
      board_version: { kind: 'reported_total_drift', path: ['data', 'total'], max_drift_bps: 100 },
      max_duplicate_rows: 200,
    })
  })

  it('binds a board read to its short final page', async () => {
    const rows = board(10)
    const { result, bound } = await capture(() => rows)
    expect(result.terminationReason).toBe('short_page')
    expect(result.sourcePages).toHaveLength(3)
    expect(result.sourcePages[0].sourceReports.population).toEqual({ state: 'not_reported' })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
    expect(bound.projection).toMatchObject({ populationState: 'unknown', exhaustionVerified: true })
  })

  it('binds when a trader crosses the cursor while the board is paged', async () => {
    const before = board(202)
    // After page 1 is read, its last trader drops two ranks: seen again on
    // page 2, while the trader who took the vacated rank is never seen.
    const after = [...before.slice(0, 3), before[4], before[5], before[3], ...before.slice(6)]
    const { result, bound } = await capture((pageNumber) => (pageNumber === 1 ? before : after))
    expect(result.completeness?.row_keys).toEqual({ observed: 202, distinct: 201, duplicate: 1 })
    expect(bound.trustBound).toBe(true)
  })

  it('reads to the real end when the board grows while it is paged', async () => {
    const before = board(200)
    const after = board(202)
    const { result, bound } = await capture((pageNumber) => (pageNumber === 1 ? before : after))
    // A total-mode capture would have stopped after 200 rows.
    expect(result.completeness?.row_keys.distinct).toBe(202)
    expect(result.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 200, max: 202, last: 202 },
    })
    expect(bound.trustBound).toBe(true)
  })

  it('refuses a board that moved by more than 1%', async () => {
    const before = board(202)
    // Pages 1-10 are read, then three of their traders drop below the cursor.
    const after = [...before.slice(3), ...before.slice(0, 3)]
    const { result, bound } = await capture((pageNumber) => (pageNumber <= 10 ? before : after))
    expect(result.completeness?.row_keys.duplicate).toBe(3)
    expect(bound.trustBound).toBe(false)
  })

  it('refuses a board cut off by the caller page cap', async () => {
    const rows = board(10)
    const { session: fetchSession } = session(async (request) => {
      const pageNumber = (request.body as { pageNumber: number }).pageNumber
      return {
        status: 200,
        json: withRows(
          'leaderboard-p1.json',
          rows.slice((pageNumber - 1) * PAGE_SIZE, pageNumber * PAGE_SIZE),
          rows.length
        ),
      }
    })
    const result = await binanceAdapter.captureLeaderboard!(
      fetchSession,
      { ...live, meta: { ...live.meta, max_pages: 1 } },
      30
    )
    expect(result.terminationReason).toBe('caller_limit')
    expect(
      attemptBoundEvidenceForCapture({
        capture: result,
        source: live,
        timeframe: 30,
        acceptedPopulation: PAGE_SIZE,
        rejectedRowCount: 0,
        registeredExhaustion: BINANCE_FUTURES_LEADERBOARD_EXHAUSTION,
      }).trustBound
    ).toBe(false)
  })
})

describe('Binance evidence-preserving leaderboard capture', () => {
  it.each([
    ['leaderboard-p1.json', 'futures', 9_806],
    ['spot-leaderboard-p1.json', 'spot', 2_509],
  ] as const)(
    'reads exact raw population semantics from %s',
    async (fixtureName, boardKey, expectedTotal) => {
      const first = fixture(fixtureName)
      const terminal = fixture(fixtureName)
      ;(terminal.data as Record<string, unknown>).list = []
      let requestCount = 0
      const fetchSession = session(async () => ({
        status: 200,
        json: requestCount++ === 0 ? first : terminal,
      })).session

      const capture = await binanceAdapter.captureLeaderboard!(
        fetchSession,
        source({ boardKey }),
        30
      )

      expect(capture.terminationReason).toBe('empty_page')
      expect(capture.sourcePages[0].sourceRowCount).toBe(20)
      // Futures is a live board: its total is drift evidence, never a
      // population claim. Spot stays in the total mode.
      expect(capture.sourcePages[0].sourceReports).toEqual({
        population:
          boardKey === 'futures'
            ? { state: 'not_reported' }
            : { state: 'reported', value: expectedTotal },
        page_count: { state: 'not_reported' },
        current_page: { state: 'not_reported' },
        page_size: { state: 'not_reported' },
      })
      expect(capture.completeness?.board_version).toEqual(
        boardKey === 'futures'
          ? {
              kind: 'reported_total_drift',
              reported_totals: { min: expectedTotal, max: expectedTotal, last: expectedTotal },
            }
          : undefined
      )
      expect(capture.parsePages).toHaveLength(1)
    }
  )

  it('fails the capture when a board row has no trader identity', async () => {
    const original = fixture('leaderboard-p1.json')
    const fixtureRows = (original.data as { list: Array<Record<string, unknown>> }).list
    const missingIdentity = { ...fixtureRows[1] }
    delete missingIdentity.leadPortfolioId
    const payload = withRows('leaderboard-p1.json', [{ ...fixtureRows[0] }, missingIdentity])
    const { session: fetchSession } = session(async () => ({ status: 200, json: payload }))

    await expect(
      binanceAdapter.captureLeaderboard!(fetchSession, { ...source(), page_size: 20 }, 30)
    ).rejects.toThrow(LeaderboardCaptureUpstreamError)
  })

  it('turns max_pages into an explicit caller limit instead of a silent return', async () => {
    const original = fixture('leaderboard-p1.json')
    const rows = (original.data as { list: Array<Record<string, unknown>> }).list.slice(0, 2)
    const payload = withRows('leaderboard-p1.json', rows, 4)
    const { session: fetchSession } = session(async () => ({ status: 200, json: payload }))

    const capture = await binanceAdapter.captureLeaderboard!(
      fetchSession,
      { ...source({ max_pages: 1 }), page_size: 2 },
      30
    )

    expect(capture.terminationReason).toBe('caller_limit')
    expect(capture.captureConfig.caller_page_cap).toBe(1)
    expect(capture.sourcePages).toHaveLength(1)
  })

  it('fails the capture when a page with rows reports no total, and binds the requested window', async () => {
    const original = fixture('leaderboard-p1.json')
    const rows = (original.data as { list: Array<Record<string, unknown>> }).list.slice(0, 1)
    const payload = withRows('leaderboard-p1.json', rows)

    const seven = await binanceAdapter.captureLeaderboard!(
      session(async () => ({ status: 200, json: payload })).session,
      source(),
      7
    )
    const thirty = await binanceAdapter.captureLeaderboard!(
      session(async () => ({ status: 200, json: payload })).session,
      source(),
      30
    )
    expect(seven.terminationReason).toBe('short_page')
    expect(seven.sourcePages[0].requestSha256).not.toBe(thirty.sourcePages[0].requestSha256)

    const withoutTotal = withRows('leaderboard-p1.json', rows)
    delete (withoutTotal.data as Record<string, unknown>).total
    await expect(
      binanceAdapter.captureLeaderboard!(
        session(async () => ({ status: 200, json: withoutTotal })).session,
        source(),
        30
      )
    ).rejects.toThrow(LeaderboardCaptureUpstreamError)
  })

  it('round-trips a real adapter capture into the reviewed v3 window contract', async () => {
    const sourceRow = source()
    const original = fixture('leaderboard-p1.json')
    const payload = withRows(
      'leaderboard-p1.json',
      [(original.data as { list: Array<Record<string, unknown>> }).list[0]],
      1
    )
    const startedAt = new Date(Date.now() - 1_000).toISOString()
    const capture = await binanceAdapter.captureLeaderboard!(
      session(async () => ({ status: 200, json: payload })).session,
      sourceRow,
      30
    )
    const completedAt = new Date(Date.now() + 1_000).toISOString()
    const parsed = binanceAdapter.parseLeaderboard(capture.parsePages[0].payload, {
      sourceSlug: sourceRow.slug,
      currency: sourceRow.currency,
      tfLabelMap: sourceRow.tf_label_map,
      scrapedAt: completedAt,
      meta: sourceRow.meta,
    })
    const built = buildLeaderboardAcquisitionManifestV3({
      source: {
        id: sourceRow.id,
        slug: sourceRow.slug,
        adapter_slug: sourceRow.adapter_slug,
        configured_page_size: sourceRow.page_size,
        configured_pagination_kind: sourceRow.pagination_kind,
      },
      surface: 'tier_a_leaderboard',
      timeframe: 30,
      started_at: startedAt,
      completed_at: completedAt,
      runner_git_sha: 'a'.repeat(40),
      observation_cycle_id: 'tier-a:binance_futures:adapter-round-trip',
      capture_evidence_state: 'verified',
      termination_reason: capture.terminationReason,
      capture_config: capture.captureConfig,
      source_pages: capture.sourcePages.map((page) => ({
        raw_page: page.rawPage,
        source_row_count: page.sourceRowCount,
        request_sha256: page.requestSha256,
        http_status: page.httpStatus,
        pagination_position: page.paginationPosition,
        source_reports: page.sourceReports,
      })),
      parse_pages: capture.parsePages,
      parser_transformation: capture.parserTransformation,
      accepted_population: parsed.rows.length,
      rejected_row_count: 0,
      acquisition_attempt: {
        binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
        attempt_id: '00000000-0000-4000-8000-000000000001',
        attempt_seq: 1,
      },
      completeness: capture.completeness,
    })

    expect(assessLeaderboardNativeWindowRequest(built.manifest)).toMatchObject({
      state: 'request_verified',
      diagnostic: 'provider_window_boundary_unavailable',
    })
  })

  it('excludes headers and rejects unknown query/body request semantics', () => {
    const projection = projectBinanceLeaderboardRequest({
      url: 'https://www.binance.com/bapi/query-list',
      method: 'POST',
      headers: { authorization: 'SUPERSECRET' },
      body: {
        pageNumber: 1,
        pageSize: 20,
        timeRange: '30D',
        dataType: 'ROI',
        favoriteOnly: false,
        hideFull: false,
        nickname: '',
        order: 'DESC',
        userAsset: 0,
        portfolioType: 'ALL',
        useAiRecommended: false,
      },
    })

    expect(projection.url).toBe('https://www.binance.com/bapi/query-list')
    expect(JSON.stringify(projection)).not.toContain('SUPERSECRET')

    expect(() =>
      projectBinanceLeaderboardRequest({
        ...projection,
        url: `${projection.url}?sig=SUPERSECRET`,
        headers: {},
      })
    ).toThrow('must not contain query parameters')
    expect(() =>
      projectBinanceLeaderboardRequest({
        ...projection,
        headers: {},
        body: { ...(projection.body as Record<string, unknown>), ticket: 'SUPERSECRET' },
      })
    ).toThrow('contains non-public fields')
  })

  it('fails closed on malformed source reports and invalid smoke caps', async () => {
    const original = fixture('leaderboard-p1.json')
    const rows = (original.data as { list: Array<Record<string, unknown>> }).list.slice(0, 1)
    const malformed = withRows('leaderboard-p1.json', rows, '9806')
    const malformedSession = session(async () => ({ status: 200, json: malformed }))

    let malformedError: unknown
    try {
      await binanceAdapter.captureLeaderboard!(malformedSession.session, source(), 30)
    } catch (error) {
      malformedError = error
    }
    expect(malformedError).toBeInstanceOf(LeaderboardCaptureUpstreamError)
    expect(malformedError).toMatchObject({
      status: 200,
      capture: {
        terminationReason: 'upstream_error',
        parsePages: [],
        sourcePages: [
          {
            sourceRowCount: 0,
            httpStatus: 200,
            rawPage: { payload: { data: { total: '9806' } } },
          },
        ],
      },
    })
    expect((malformedError as Error).message).toContain('data.total must be numeric')

    const neverFetch = jest.fn(async () => ({ status: 200, json: malformed }))
    const invalidCapSession = session(neverFetch)
    await expect(
      binanceAdapter.captureLeaderboard!(invalidCapSession.session, source({ max_pages: 0 }), 30)
    ).rejects.toThrow('meta.max_pages must be a positive safe integer')
    expect(invalidCapSession.page.goto).not.toHaveBeenCalled()
    expect(neverFetch).not.toHaveBeenCalled()
  })

  it('yields replayable history before rejecting an unproven page-cap stop', async () => {
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: `position-${index}`,
      closed: Date.parse('2026-07-20T00:00:00.000Z') - index,
    }))
    const { session: fetchSession } = session(async () => ({
      status: 200,
      json: historyEnvelope(rows, 100),
    }))

    const captured = []
    let failure: unknown = null
    try {
      for await (const page of binanceAdapter.getHistory(
        fetchSession,
        source({ history_max_pages: 1 }),
        'portfolio-1',
        'position_history',
        '2026-07-01T00:00:00.000Z'
      )) {
        captured.push(page)
      }
    } catch (error) {
      failure = error
    }

    expect(captured).toHaveLength(1)
    expect(captured[0].payload).toMatchObject({
      portfolioId: 'portfolio-1',
      sort: 'CLOSING',
    })
    expect(failure).toEqual(
      expect.objectContaining({
        name: 'PositionHistoryPageCapReachedError',
        message: '[binance_futures] position_history reached page cap 1 without terminal proof',
      })
    )
  })

  it('raises the typed copier cap error when the copier table exceeds its page budget', async () => {
    const rows = Array.from({ length: BINANCE_FUTURES_COPIER_PAGE_SIZE }, (_, index) => ({
      id: `copier-${index}`,
    }))
    const { session: fetchSession } = session(async () => ({
      status: 200,
      json: historyEnvelope(rows, 100),
    }))

    let failure: unknown = null
    try {
      for await (const _page of binanceAdapter.getHistory(
        fetchSession,
        source({ copier_max_pages: 1 }),
        'portfolio-1',
        'copiers',
        null
      )) {
        // drain
      }
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(CopierPageCapReachedError)
    expect(failure).toMatchObject({ pageCap: 1 })
  })

  it('pages futures copiers 30 at a time until the reported total (#1650)', async () => {
    const all = Array.from({ length: 49 }, (_, index) => ({ id: `copier-${index}` }))
    const requests: Array<Record<string, unknown>> = []
    const { session: fetchSession } = session(async (request) => {
      const body = request.body as Record<string, unknown>
      requests.push(body)
      const size = Number(body.pageSize)
      const start = (Number(body.pageNumber) - 1) * size
      return { status: 200, json: historyEnvelope(all.slice(start, start + size), all.length) }
    })

    const pages = []
    const terminal = await (async () => {
      const it = binanceAdapter.getHistory(fetchSession, source(), 'portfolio-1', 'copiers', null)
      for (;;) {
        const next = await it.next()
        if (next.done) return next.value
        pages.push(next.value)
      }
    })()

    expect(requests.map((body) => [body.pageNumber, body.pageSize])).toEqual([
      [1, 30],
      [2, 30],
    ])
    expect(pages).toHaveLength(2)
    expect(JSON.stringify(terminal)).toContain('reported_end')
  })

  it('keeps 50-row pages for spot copiers', async () => {
    const requests: Array<Record<string, unknown>> = []
    const { session: fetchSession } = session(async (request) => {
      requests.push(request.body as Record<string, unknown>)
      return { status: 200, json: historyEnvelope([{ id: 'copier-0' }], 1) }
    })
    for await (const _page of binanceAdapter.getHistory(
      fetchSession,
      source({ boardKey: 'spot' }),
      'portfolio-1',
      'copiers',
      null
    )) {
      // drain
    }
    expect(requests[0]).toMatchObject({ pageNumber: 1, pageSize: 50 })
  })

  it('names a server page cap instead of failing later on an empty page (#1650)', async () => {
    // The 2026-12-18 shape: 50 requested, 30 returned, total 49.
    const { session: fetchSession } = session(async () => ({
      status: 200,
      json: historyEnvelope(
        Array.from({ length: 30 }, (_, index) => ({ id: `copier-${index}` })),
        49
      ),
    }))
    const drain = async () => {
      for await (const _page of binanceAdapter.getHistory(
        fetchSession,
        source({ boardKey: 'spot' }),
        'portfolio-1',
        'copiers',
        null
      )) {
        // drain
      }
    }
    await expect(drain()).rejects.toThrow(
      '[binance] copiers default page capped at 30 rows (requested 50) before its reported total'
    )
  })

  it('selects terminal verification only for the reviewed futures endpoint', () => {
    const futures = source()
    expect(binanceAdapter.historyTerminalVerifier?.(futures, 'position_history')).toMatchObject({
      contract: 'arena.ingest.history-terminal-verifier.binance.position_history@1',
    })
    expect(binanceAdapter.historyTerminalVerifier?.(futures, 'orders')).toBeNull()
    expect(
      binanceAdapter.historyTerminalVerifier?.(source({ boardKey: 'spot' }), 'position_history')
    ).toBeNull()
    expect(
      binanceAdapter.historyTerminalVerifier?.(
        source({ endpoints: { positionHistory: 'https://proxy.example.test/history' } }),
        'position_history'
      )
    ).toBeNull()
  })

  it('returns separate CLOSING and OPENING terminal observations on first sight', async () => {
    const requestSorts: unknown[] = []
    const closing = fixture('position-history-closing-p1.json')
    const opening = fixture('position-history-opening-p1.json')
    ;(closing.data as Record<string, unknown>).total = (
      (closing.data as Record<string, unknown>).list as unknown[]
    ).length
    ;(opening.data as Record<string, unknown>).total = (
      (opening.data as Record<string, unknown>).list as unknown[]
    ).length
    const { session: fetchSession } = session(async (request) => {
      const sort = (request.body as Record<string, unknown>).sort
      requestSorts.push(sort)
      return { status: 200, json: sort === 'CLOSING' ? closing : opening }
    })
    const src = source()

    const acquisition = await captureHistoryAcquisition({
      source: src,
      traderId: 11,
      exchangeTraderId: 'portfolio-1',
      kind: 'position_history',
      cursor: null,
      attemptStartedAt: new Date(Date.now() - 1_000).toISOString(),
      stream: binanceAdapter.getHistory(fetchSession, src, 'portfolio-1', 'position_history', null),
      terminalVerifier: historyVerifier(src),
    })

    expect(requestSorts).toEqual(['CLOSING', 'OPENING'])
    expect(acquisition.pages).toHaveLength(2)
    expect(acquisition.artifact.termination).toMatchObject({
      evidence_state: 'verified',
      claim_observations: [
        { segment_id: 'closing', reason: 'reported_end', page_ordinal: 1 },
        { segment_id: 'opening', reason: 'reported_end', page_ordinal: 2 },
      ],
      scan_terminal_state: 'exhausted',
    })
  })

  it('verifies an incremental CLOSING cursor overlap without an OPENING segment', async () => {
    const closeBase = Date.parse('2026-07-20T00:00:00.000Z')
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: `position-${index}`,
      symbol: 'BTCUSDT',
      side: 'Long',
      status: 'All Closed',
      opened: closeBase - index - 60_000,
      closed: closeBase - index,
    }))
    const cursor = new Date(closeBase - 25).toISOString()
    const src = source({ history_max_pages: 1 })

    const acquisition = await captureHistoryAcquisition({
      source: src,
      traderId: 11,
      exchangeTraderId: 'portfolio-1',
      kind: 'position_history',
      cursor,
      attemptStartedAt: new Date(Date.now() - 1_000).toISOString(),
      stream: binanceAdapter.getHistory(
        session(async () => ({ status: 200, json: historyEnvelope(rows, 100) })).session,
        src,
        'portfolio-1',
        'position_history',
        cursor
      ),
      terminalVerifier: historyVerifier(src),
    })

    expect(acquisition.pages).toHaveLength(1)
    expect(acquisition.artifact.termination).toMatchObject({
      evidence_state: 'verified',
      claim_observations: [{ segment_id: 'closing', reason: 'cursor_overlap', page_ordinal: 1 }],
      scan_terminal_state: 'cursor_overlap',
      overlap_event_at: new Date(closeBase - 49).toISOString(),
    })
  })

  it('rejects a dual-sort proof when CLOSING and OPENING identify different facts', async () => {
    const closeTime = Date.parse('2026-07-02T00:00:00.000Z')
    const row = (id: string) => ({
      id,
      symbol: 'BTCUSDT',
      side: 'Long',
      status: 'All Closed',
      opened: closeTime - 60_000,
      closed: closeTime,
    })
    const src = source()
    const fetchSession = session(async (request) => {
      const sort = (request.body as Record<string, unknown>).sort
      return {
        status: 200,
        json: historyEnvelope([row(sort === 'CLOSING' ? 'closing-id' : 'opening-id')], 1),
      }
    }).session

    const acquisition = await captureHistoryAcquisition({
      source: src,
      traderId: 11,
      exchangeTraderId: 'portfolio-1',
      kind: 'position_history',
      cursor: null,
      attemptStartedAt: new Date(Date.now() - 1_000).toISOString(),
      stream: binanceAdapter.getHistory(fetchSession, src, 'portfolio-1', 'position_history', null),
      terminalVerifier: historyVerifier(src),
    })

    expect(acquisition.artifact.termination).toMatchObject({
      evidence_state: 'rejected',
      scan_terminal_state: 'unknown',
      blocker_reasons: ['terminal_claim_rejected'],
    })
  })

  it('does not mistake a 20-row response for the end when total reports 56', async () => {
    const pageNumbers: unknown[] = []
    const allRows = Array.from({ length: 56 }, (_, index) => ({
      id: `position-${index}`,
      closed: Date.parse('2026-07-20T00:00:00.000Z') - index,
    }))
    const { session: fetchSession } = session(async (request) => {
      const pageNumber = (request.body as Record<string, unknown>).pageNumber as number
      pageNumbers.push(pageNumber)
      const start = (pageNumber - 1) * 20
      return { status: 200, json: historyEnvelope(allRows.slice(start, start + 20), 56) }
    })
    const src = source({ history_max_pages: 3 })

    const acquisition = await captureHistoryAcquisition({
      source: src,
      traderId: 11,
      exchangeTraderId: 'portfolio-1',
      kind: 'position_history',
      cursor: '2020-01-01T00:00:00.000Z',
      attemptStartedAt: new Date(Date.now() - 1_000).toISOString(),
      stream: binanceAdapter.getHistory(
        fetchSession,
        src,
        'portfolio-1',
        'position_history',
        '2020-01-01T00:00:00.000Z'
      ),
    })

    expect(pageNumbers).toEqual([1, 2, 3])
    expect(acquisition.pages).toHaveLength(3)
    expect(acquisition.artifact.termination).toMatchObject({
      evidence_state: 'verifier_missing',
      claim_observations: [{ segment_id: 'closing', reason: 'reported_end', page_ordinal: 3 }],
    })
  })

  it('keeps captured pages partial when the reported total changes mid-crawl', async () => {
    let requestCount = 0
    const rows = Array.from({ length: 20 }, (_, index) => ({
      id: `position-${index}`,
      closed: Date.parse('2026-07-20T00:00:00.000Z') - index,
    }))
    const { session: fetchSession } = session(async () => ({
      status: 200,
      json: historyEnvelope(rows, requestCount++ === 0 ? 56 : 57),
    }))
    const src = source({ history_max_pages: 3 })

    const acquisition = await captureHistoryAcquisition({
      source: src,
      traderId: 11,
      exchangeTraderId: 'portfolio-1',
      kind: 'position_history',
      cursor: '2020-01-01T00:00:00.000Z',
      attemptStartedAt: new Date(Date.now() - 1_000).toISOString(),
      stream: binanceAdapter.getHistory(
        fetchSession,
        src,
        'portfolio-1',
        'position_history',
        '2020-01-01T00:00:00.000Z'
      ),
    })

    expect(acquisition.pages).toHaveLength(2)
    expect(acquisition.error).toBeInstanceOf(Error)
    expect(acquisition.artifact.termination).toMatchObject({
      evidence_state: 'upstream_error',
      scan_terminal_state: 'partial',
    })
  })
})
