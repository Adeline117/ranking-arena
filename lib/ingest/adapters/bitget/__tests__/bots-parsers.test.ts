import { readFileSync } from 'fs'
import { join } from 'path'
import {
  assertBitgetBotsLeaderboardPublication,
  assertCanonicalBitgetBotsSource,
  parseBitgetBotsBoardPage,
  parseBitgetBotsCopiers,
  parseBitgetBotsProfile,
} from '../bots-parsers'
import type { ParseCtx, ParsedLeaderboardRow, SourceRow } from '../../../core/types'

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'))
}

const ctx: ParseCtx = {
  sourceSlug: 'bitget_bots_futures',
  currency: 'USDT',
  tfLabelMap: {},
  scrapedAt: '2026-06-11T00:00:00.000Z',
  meta: {},
}

function source(overrides: Partial<SourceRow> = {}): SourceRow {
  return {
    id: 41,
    slug: 'bitget_bots_futures',
    exchange_id: 5,
    product_type: 'futures',
    trader_kind_scope: 'bot',
    adapter_slug: 'bitget_bots',
    leaderboard_url: 'https://www.bitget.com/zh-CN/copy-trading/bot',
    timeframes_native: [30],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: 180,
    deep_profile_topn: 200,
    positions_topn: 0,
    profile_cache_ttl: '01:00:00',
    copier_table_depth: 'full',
    currency: 'USDT',
    page_size: 20,
    pagination_kind: 'numeric',
    cadence_tier_a: '01:00:00',
    cadence_tier_b: '06:00:00',
    cadence_tier_d: '01:00:00',
    fetch_region: 'local',
    rate_budget_ms: 0,
    phase: 0,
    serving_mode: 'serving',
    status: 'active',
    meta: {
      boards: ['futures_grid', 'futures_martingale'],
      inception_tf: true,
    },
    ...overrides,
  }
}

function clonedBoardFixture(name: string): { data: { data: Array<Record<string, unknown>> } } {
  return JSON.parse(JSON.stringify(fixture(name))) as {
    data: { data: Array<Record<string, unknown>> }
  }
}

function fullFuturesRows(): ParsedLeaderboardRow[] {
  const grid = parseBitgetBotsBoardPage(
    { board: 'futures_grid', payload: fixture('bots-board-futures-grid.json') },
    ctx
  ).rows
  const martingalePayload = clonedBoardFixture('bots-board-futures-grid.json')
  for (const card of martingalePayload.data.data) {
    card.strategyType = 4
    card.strategyId = `${String(card.strategyId)}4`
  }
  const martingale = parseBitgetBotsBoardPage(
    { board: 'futures_martingale', payload: martingalePayload },
    ctx
  ).rows.map((row, index) => ({ ...row, rank: grid.length + index + 1 }))
  return [...grid, ...martingale]
}

function publicationResult(rows = fullFuturesRows()) {
  return { parsedRows: rows, validRows: rows, rejectedRowCount: 0 }
}

describe('parseBitgetBotsBoardPage (live-captured fixtures, 2026-06-11)', () => {
  it('parses futures grid cards into shadow-trader rows with bot meta', () => {
    const page = parseBitgetBotsBoardPage(
      { board: 'futures_grid', payload: fixture('bots-board-futures-grid.json') },
      ctx
    )
    expect(page.reportedTotal).toBe(100)
    expect(page.rows).toHaveLength(20)
    const first = page.rows[0]
    expect(first.traderKind).toBe('bot')
    expect(first.botStrategy).toBe('grid')
    expect(first.exchangeTraderId).toMatch(/^\d+$/) // strategyId
    expect(first.nickname).toBe('RIVERUSDT') // pair is the card title
    expect(first.headlineRoi).toBeNull()
    expect(first.headlinePnl).toBeNull()
    expect(first.raw).toEqual({
      strategyId: first.exchangeTraderId,
      strategyType: 2,
      productId: expect.any(String),
      strAccountId: expect.any(String),
      status: expect.any(String),
    })
    expect(first.raw).not.toHaveProperty('profitRate')
    expect(first.raw).not.toHaveProperty('profitAmount')
    expect(first.headlineWinRate).toBeNull()
    // 最大回撤 now captured from thirtyMaxDrawdown (was dropped) — spec §11.5
    expect(typeof first.headlineMdd).toBe('number')
    const bot = first.traderMeta?.bot as Record<string, unknown>
    expect(bot).toMatchObject({
      exchange_bot_id: first.exchangeTraderId,
      pair: 'RIVERUSDT',
      product_type: 'futures',
      strategy: 'grid',
      direction: 'long',
      profit_share_rate: 30,
    })
    expect(bot.owner_account_id).toMatch(/^b/)
    expect(typeof bot.runtime_days).toBe('number')
    expect(bot.created_at_origin).toMatch(/Z$/)
  })

  it('parses spot martingale cards with the right strategy/product split', () => {
    const page = parseBitgetBotsBoardPage(
      { board: 'spot_martingale', payload: fixture('bots-board-spot-martingale.json') },
      ctx
    )
    expect(page.rows.length).toBeGreaterThan(0)
    expect(page.rows[0].botStrategy).toBe('martingale')
    const bot = page.rows[0].traderMeta?.bot as Record<string, unknown>
    expect(bot.product_type).toBe('spot')
  })

  it('rejects malformed envelopes instead of treating them as empty boards', () => {
    expect(() => parseBitgetBotsBoardPage(null, ctx)).toThrow('board page wrapper')
    expect(() => parseBitgetBotsBoardPage({ board: 'futures_grid', payload: {} }, ctx)).toThrow(
      'response code must be 200'
    )
  })

  it('parses the exact V4 partition projection while rejecting envelope drift', () => {
    const payload = fixture('bots-board-futures-grid.json')
    const envelope = {
      data_contract: 'arena.ingest.partitioned-numeric-parser-page@1',
      partition_id: 'futures_grid',
      request_page_index: 1,
      request_page_size: 20,
      payload,
    }
    expect(parseBitgetBotsBoardPage(envelope, ctx).rows).toHaveLength(20)
    expect(() =>
      parseBitgetBotsBoardPage({ ...envelope, partition_id: 'futures_martingale' }, ctx)
    ).toThrow('board identity and card strategyType must match')
    expect(() => parseBitgetBotsBoardPage({ ...envelope, unexpected: true }, ctx)).toThrow(
      'fields must match the reviewed contract exactly'
    )
    expect(() =>
      parseBitgetBotsBoardPage(
        { ...envelope, data_contract: 'arena.ingest.partitioned-numeric-parser-page@2' },
        ctx
      )
    ).toThrow('data contract is unsupported')

    for (const request_page_index of ['1', 0, -1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseBitgetBotsBoardPage({ ...envelope, request_page_index }, ctx)).toThrow(
        'request_page_index must be a positive safe-integer number'
      )
    }
    for (const request_page_size of ['20', 0, -1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseBitgetBotsBoardPage({ ...envelope, request_page_size }, ctx)).toThrow(
        'request_page_size must be a positive safe-integer number'
      )
    }
  })

  it('fails closed instead of silently swallowing cards without exact board identity', () => {
    const missingBoard = clonedBoardFixture('bots-board-futures-grid.json')
    expect(() => parseBitgetBotsBoardPage({ payload: missingBoard }, ctx)).toThrow('wrapper.board')

    const missingId = clonedBoardFixture('bots-board-futures-grid.json')
    delete missingId.data.data[0].strategyId
    expect(() =>
      parseBitgetBotsBoardPage({ board: 'futures_grid', payload: missingId }, ctx)
    ).toThrow('every board card requires a decimal strategyId string')

    const crossedStrategy = clonedBoardFixture('bots-board-futures-grid.json')
    crossedStrategy.data.data[0].strategyType = 4
    expect(() =>
      parseBitgetBotsBoardPage({ board: 'futures_grid', payload: crossedStrategy }, ctx)
    ).toThrow('board identity and card strategyType must match')

    const wrongPage = clonedBoardFixture('bots-board-futures-grid.json')
    expect(() =>
      parseBitgetBotsBoardPage(
        {
          board: 'futures_grid',
          requestPageIndex: 2,
          requestPageSize: 20,
          payload: wrongPage,
        },
        ctx
      )
    ).toThrow('pageNo must match its exact request')

    const falseTerminal = clonedBoardFixture('bots-board-futures-grid.json')
    falseTerminal.data.data.splice(10)
    expect(() =>
      parseBitgetBotsBoardPage(
        {
          board: 'futures_grid',
          requestPageIndex: 1,
          requestPageSize: 20,
          payload: falseTerminal,
        },
        ctx
      )
    ).toThrow('must exactly cover totalRecord')
  })
})

describe('assertCanonicalBitgetBotsSource derived windows (#1067)', () => {
  it('accepts no derived window or derived 7D; the native board stays 30D', () => {
    expect(assertCanonicalBitgetBotsSource(source(), 30).product).toBe('futures')
    expect(assertCanonicalBitgetBotsSource(source({ timeframes_derived: [7] }), 30).product).toBe(
      'futures'
    )
  })

  it.each([[[90]], [[7, 90]], [[30]], [[7, 30]], [[7, 7]]])(
    'refuses derived %j',
    (timeframes_derived) => {
      expect(() => assertCanonicalBitgetBotsSource(source({ timeframes_derived }), 30)).toThrow(
        'leaderboard publication contract failed'
      )
    }
  )

  it('still captures only the native 30D board when 7D is derived', () => {
    expect(() =>
      assertCanonicalBitgetBotsSource(source({ timeframes_derived: [7] }), 7 as never)
    ).toThrow('leaderboard publication contract failed')
  })
})

describe('assertBitgetBotsLeaderboardPublication', () => {
  it('accepts one complete canonical 30D product board', () => {
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(), source(), 30)
    ).not.toThrow()
  })

  it('rejects rejected, deduplicated, empty, or missing-partition populations', () => {
    const complete = fullFuturesRows()
    expect(() =>
      assertBitgetBotsLeaderboardPublication(
        { parsedRows: complete, validRows: complete, rejectedRowCount: 1 },
        source(),
        30
      )
    ).toThrow('zero rejected rows')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(
        { parsedRows: complete, validRows: complete.slice(1), rejectedRowCount: 0 },
        source(),
        30
      )
    ).toThrow('changed the board population')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(
        { parsedRows: [], validRows: [], rejectedRowCount: 0 },
        source(),
        30
      )
    ).toThrow('cannot be empty')
    const gridOnly = complete.filter((row) => row.botStrategy === 'grid')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(gridOnly), source(), 30)
    ).toThrow('both configured strategy partitions')
  })

  it('validates partial upstream-error evidence without claiming a complete publication', () => {
    const gridOnly = fullFuturesRows().filter((row) => row.botStrategy === 'grid')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(gridOnly), source(), 30, {
        purpose: 'evidence_only',
      })
    ).not.toThrow()
    expect(() =>
      assertBitgetBotsLeaderboardPublication(
        { parsedRows: [], validRows: [], rejectedRowCount: 0 },
        source(),
        30,
        { purpose: 'evidence_only' }
      )
    ).not.toThrow()
    expect(() =>
      assertBitgetBotsLeaderboardPublication(
        { parsedRows: gridOnly, validRows: gridOnly.slice(1), rejectedRowCount: 0 },
        source(),
        30,
        { purpose: 'evidence_only' }
      )
    ).toThrow('changed the board population')
  })

  it('rejects malformed or crossed bot metadata before publication', () => {
    const missingMeta = fullFuturesRows()
    missingMeta[0] = { ...missingMeta[0], traderMeta: null }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(missingMeta), source(), 30)
    ).toThrow('traderMeta must be a plain data object')

    const crossedIdentity = fullFuturesRows()
    crossedIdentity[0] = {
      ...crossedIdentity[0],
      traderMeta: {
        bot: {
          ...(crossedIdentity[0].traderMeta?.bot as Record<string, unknown>),
          exchange_bot_id: '999',
        },
      },
    }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(crossedIdentity), source(), 30)
    ).toThrow('bot identity mismatch')

    const invalidRuntime = fullFuturesRows()
    invalidRuntime[0] = {
      ...invalidRuntime[0],
      traderMeta: {
        bot: {
          ...(invalidRuntime[0].traderMeta?.bot as Record<string, unknown>),
          runtime_days: -1,
        },
      },
    }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(invalidRuntime), source(), 30)
    ).toThrow('runtime_days must be non-negative')
  })

  it('rejects duplicate identities and raw strategy/identity drift', () => {
    const duplicate = fullFuturesRows()
    duplicate[1] = { ...duplicate[1], exchangeTraderId: duplicate[0].exchangeTraderId }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(duplicate), source(), 30)
    ).toThrow('duplicate exchange_trader_id')

    const crossedRaw = fullFuturesRows()
    crossedRaw[0] = {
      ...crossedRaw[0],
      raw: { ...crossedRaw[0].raw, strategyType: 4 },
    }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(crossedRaw), source(), 30)
    ).toThrow('raw strategyType mismatch')

    const leakedRaw = fullFuturesRows()
    leakedRaw[0] = {
      ...leakedRaw[0],
      raw: { ...leakedRaw[0].raw, profitRate: '22869.74' },
    }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(leakedRaw), source(), 30)
    ).toThrow('raw fields must match the reviewed contract exactly')
  })

  it.each([
    ['headlineRoi', 123.45],
    ['headlinePnl', 678.9],
    ['headlineWinRate', 55],
  ] as const)('rejects cumulative board %s before it can reach serving stats', (field, value) => {
    const rows = fullFuturesRows()
    rows[0] = { ...rows[0], [field]: value }

    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), source(), 30)
    ).toThrow('cumulative ROI/PnL/win-rate headlines must remain null')
  })

  it('requires the exact active 30D source and pagination contract', () => {
    const cases: Array<[SourceRow, number]> = [
      [source({ timeframes_native: [7, 30, 90] }), 30],
      [source({ page_size: null }), 30],
      [source({ pagination_kind: 'infinite_scroll' }), 30],
      [source({ product_type: 'spot' }), 30],
      [source({ meta: { boards: ['futures_grid'] } }), 30],
      [source(), 90],
    ]
    for (const [src, timeframe] of cases) {
      expect(() =>
        assertBitgetBotsLeaderboardPublication(publicationResult(), src, timeframe as 30 | 90)
      ).toThrow('publication contract failed')
    }
  })

  it('rejects accessor-backed metadata', () => {
    const rows = fullFuturesRows()
    const bot = { ...(rows[0].traderMeta?.bot as Record<string, unknown>) }
    Object.defineProperty(bot, 'owner_name', { enumerable: true, get: () => 'unsafe' })
    rows[0] = { ...rows[0], traderMeta: { bot } }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), source(), 30)
    ).toThrow('must be an enumerable data property')
  })
})

interface SpotBoardFixturePage {
  partition_id: 'spot_grid' | 'spot_martingale' | 'futures_grid' | 'futures_martingale'
  request_page_index: number
  request_page_size: number
  payload: { data: { data: Array<Record<string, unknown>> } }
}

/** Live bitget_bots_spot 30D RAW from a failing 2026-11-29 attempt. */
function spotBoard2026_11_29(): SpotBoardFixturePage[] {
  const parsed = fixture('bots-board-spot-30d-2026-11-29.json') as { pages: SpotBoardFixturePage[] }
  return JSON.parse(JSON.stringify(parsed.pages)) as SpotBoardFixturePage[]
}

function parseSpotBoard(pages: readonly SpotBoardFixturePage[]): ParsedLeaderboardRow[] {
  const rows: ParsedLeaderboardRow[] = []
  for (const page of pages) {
    const parsed = parseBitgetBotsBoardPage(
      { data_contract: 'arena.ingest.partitioned-numeric-parser-page@1', ...page },
      { ...ctx, sourceSlug: 'bitget_bots_spot' }
    )
    for (const row of parsed.rows) rows.push({ ...row, rank: rows.length + 1 })
  }
  return rows
}

const spotSource = () =>
  source({
    slug: 'bitget_bots_spot',
    product_type: 'spot',
    meta: { boards: ['spot_grid', 'spot_martingale'], inception_tf: true },
  })

describe('bitget_bots_spot 30D live board (2026-11-29 regression)', () => {
  it('publishes cards whose upstream userDisplayName is an empty string', () => {
    const pages = spotBoard2026_11_29()
    const blankCards = pages.flatMap((page) =>
      page.payload.data.data.filter((card) => card.userDisplayName === '')
    )
    // The captured RAW really carries the shape that broke every 30D attempt.
    expect(blankCards.length).toBeGreaterThan(0)

    const rows = parseSpotBoard(pages)
    expect(rows).toHaveLength(23)
    for (const card of blankCards) {
      const row = rows.find((candidate) => candidate.exchangeTraderId === card.strategyId)
      const bot = (row?.traderMeta as { bot: Record<string, unknown> }).bot
      expect(bot.owner_name).toBe(card.userName)
    }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), spotSource(), 30)
    ).not.toThrow()
  })

  it('treats an owner with no display name and no user name as absent', () => {
    const pages = spotBoard2026_11_29()
    const card = pages[0].payload.data.data[0]
    card.userDisplayName = ''
    card.userName = '   '
    const rows = parseSpotBoard(pages)
    expect((rows[0].traderMeta as { bot: Record<string, unknown> }).bot.owner_name).toBeNull()
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), spotSource(), 30)
    ).not.toThrow()
  })

  it('still rejects a non-canonical owner name instead of normalizing it', () => {
    const pages = spotBoard2026_11_29()
    pages[0].payload.data.data[0].userDisplayName = ' padded owner '
    const rows = parseSpotBoard(pages)
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), spotSource(), 30)
    ).toThrow('bot.owner_name must be a non-empty canonical string')

    const emptyOwnerRows = parseSpotBoard(spotBoard2026_11_29())
    const bot = (emptyOwnerRows[0].traderMeta as { bot: Record<string, unknown> }).bot
    emptyOwnerRows[0] = { ...emptyOwnerRows[0], traderMeta: { bot: { ...bot, owner_name: '' } } }
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(emptyOwnerRows), spotSource(), 30)
    ).toThrow('bot.owner_name must be a non-empty canonical string')
  })
})

/** Live bitget_bots_futures 30D RAW from failing attempt 6295 (2026-11-30, #691). */
function futuresBoard2026_11_30(): SpotBoardFixturePage[] {
  const parsed = fixture('bots-board-futures-30d-2026-11-30.json') as {
    pages: SpotBoardFixturePage[]
  }
  return JSON.parse(JSON.stringify(parsed.pages)) as SpotBoardFixturePage[]
}

function parseFuturesBoard(pages: readonly SpotBoardFixturePage[]): ParsedLeaderboardRow[] {
  const rows: ParsedLeaderboardRow[] = []
  for (const page of pages) {
    const parsed = parseBitgetBotsBoardPage(
      { data_contract: 'arena.ingest.partitioned-numeric-parser-page@1', ...page },
      ctx
    )
    for (const row of parsed.rows) rows.push({ ...row, rank: rows.length + 1 })
  }
  return rows
}

function withBotMeta(
  row: ParsedLeaderboardRow,
  patch: Record<string, unknown>,
  rowPatch: Partial<ParsedLeaderboardRow> = {}
): ParsedLeaderboardRow {
  const bot = (row.traderMeta as { bot: Record<string, unknown> }).bot
  return { ...row, ...rowPatch, traderMeta: { bot: { ...bot, ...patch } } }
}

describe('bitget_bots_futures 30D live board (2026-11-30 regression, #691)', () => {
  it('maps upstream direction 3 (neutral futures grid) and publishes the board', () => {
    const pages = futuresBoard2026_11_30()
    const neutralCards = pages.flatMap((page) =>
      page.payload.data.data.filter((card) => card.direction === 3)
    )
    // The captured RAW really carries the card that failed every 30D attempt.
    expect(neutralCards.map((card) => card.strategyId)).toContain('1407441340463329280')
    for (const card of neutralCards) {
      expect(card.strategyType).toBe(2)
      expect(card.secondStrategyType).toBe(11)
    }

    const rows = parseFuturesBoard(pages)
    expect(rows).toHaveLength(40)
    const target = rows.find((row) => row.exchangeTraderId === '1407441340463329280')
    expect((target?.traderMeta as { bot: Record<string, unknown> }).bot.direction).toBe('neutral')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), source(), 30)
    ).not.toThrow()
  })

  it('keeps neutral outside the enum for every board where it was not reviewed', () => {
    const rows = parseFuturesBoard(futuresBoard2026_11_30())
    const martingaleIndex = rows.findIndex((row) => row.botStrategy === 'martingale')
    const neutralMartingale = [...rows]
    neutralMartingale[martingaleIndex] = withBotMeta(rows[martingaleIndex], {
      direction: 'neutral',
    })
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(neutralMartingale), source(), 30)
    ).toThrow('direction is outside the reviewed enum')

    const spotRows = parseSpotBoard(spotBoard2026_11_29())
    spotRows[0] = withBotMeta(spotRows[0], { direction: 'neutral' })
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(spotRows), spotSource(), 30)
    ).toThrow('direction is outside the reviewed enum')
  })

  it('still rejects an unknown upstream direction code instead of mapping it', () => {
    const pages = futuresBoard2026_11_30()
    pages[0].payload.data.data[0].direction = 4
    const rows = parseFuturesBoard(pages)
    expect((rows[0].traderMeta as { bot: Record<string, unknown> }).bot.direction).toBe('4')
    expect(() =>
      assertBitgetBotsLeaderboardPublication(publicationResult(rows), source(), 30)
    ).toThrow('direction is outside the reviewed enum')
  })
})

describe('parseBitgetBotsProfile (live-captured fixture, 2026-06-11)', () => {
  it('parses performances per TF plus an inception (timeframe 0) block', () => {
    const profile = parseBitgetBotsProfile(
      { strategyInfo: fixture('bots-strategy-info.json'), timeframe: 30 },
      ctx
    )
    const tfs = profile.stats.map((s) => s.timeframe).sort((a, b) => a - b)
    // performanceType 90 is the cumulative value, not a 90-day window (#972):
    // it is not stored as a 90D block. The cumulative value is timeframe 0.
    expect(tfs).toEqual([0, 7, 30])

    const tf7 = profile.stats.find((s) => s.timeframe === 7)
    expect(tf7?.roi).toBeCloseTo(-56.92, 2)
    expect(tf7?.pnl).toBeCloseTo(-29.05, 2)

    const inception = profile.stats.find((s) => s.timeframe === 0)
    const fixtureRoi = Number(
      (fixture('bots-strategy-info.json') as { data: { profitRate: string } }).data.profitRate
    )
    expect(inception?.roi).toBe(fixtureRoi) // cumulative since creation
    expect(inception?.copierCount).toBeGreaterThan(0)
    expect(inception?.aum).not.toBeNull()
    expect(inception?.extras.created_at_origin).toMatch(/Z$/)
    expect(inception?.extras.runtime_days).toBeGreaterThan(100)

    // This payload carries the copier-profit trend (profitChartDto); the
    // bot's own chart (strategySelfProfitChartDto) is null in this capture.
    const copierPnl = profile.series.find((s) => s.metric === 'copier_pnl')
    expect(copierPnl?.timeframe).toBe(30)
    expect(copierPnl?.points.length).toBeGreaterThan(10)
    expect(copierPnl?.points[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    expect(profile.nickname).toBe('RIVERUSDT')
  })

  describe('production detail captures of 2026-12-05 (#972)', () => {
    // arena.raw_objects, stored verbatim (one page each): a bot of each
    // strategy board. [7D, 30D, cumulative] as the exchange reports them.
    const CAPTURES = [
      ['futures_grid-raw-6981179', [0, 0], [0, 0], [13.56, 94.94]],
      ['futures_martingale-raw-6981171', [9.72, 7.28], [35.49, 26.58], [35.42, 26.53]],
      ['spot_grid-raw-6974819', [2.76, 27.69], [-5.27, -52.77], [5.98, 59.87]],
      ['spot_martingale-raw-6974789', [-6.97, -11.2], [-6.97, -11.2], [-7.49, -12.03]],
    ] as const
    const captured = (name: string) =>
      (fixture(`bots-detail-${name}.json`) as unknown as Array<{ payload: unknown }>)[0].payload

    it.each(CAPTURES)(
      '%s: stores the 7D and 30D windows and the cumulative block only',
      (name, d7, d30, all) => {
        const profile = parseBitgetBotsProfile(captured(name), ctx)
        const block = (timeframe: number) => {
          const stat = profile.stats.find((s) => s.timeframe === timeframe)
          return [stat?.roi, stat?.pnl]
        }
        expect(profile.stats.map((s) => s.timeframe).sort((a, b) => a - b)).toEqual([0, 7, 30])
        expect(block(7)).toEqual(d7)
        expect(block(30)).toEqual(d30)
        expect(block(0)).toEqual(all)
      }
    )

    it('the entry tagged 90 repeats the cumulative value of a bot older than 90 days', () => {
      // spot grid 6974819 had run 428 days: "90 days" 5.95 / 59.52 against a
      // cumulative 5.98 / 59.87, while its 30-day value is -5.27 / -52.77.
      const data = (
        captured('spot_grid-raw-6974819') as {
          strategyInfo: { data: { runTime: string; performances: Array<Record<string, unknown>> } }
        }
      ).strategyInfo.data
      expect(Number(data.runTime) / 86_400_000).toBeGreaterThan(400)
      expect(data.performances.find((p) => p.performanceType === 90)).toMatchObject({
        profitRate: '5.95',
        profitAmount: '59.52',
      })
    })

    it('a bot with no performances keeps only its cumulative block', () => {
      const raw = JSON.parse(JSON.stringify(captured('spot_grid-raw-6974819'))) as {
        strategyInfo: { data: { performances: unknown[] } }
      }
      raw.strategyInfo.data.performances = []
      expect(parseBitgetBotsProfile(raw, ctx).stats.map((s) => s.timeframe)).toEqual([0])
    })
  })

  it('handles missing payloads without throwing', () => {
    expect(parseBitgetBotsProfile(null, ctx).stats).toHaveLength(0)
    expect(parseBitgetBotsProfile({ strategyInfo: { data: null } }, ctx).stats).toHaveLength(0)
  })
})

describe('parseBitgetBotsCopiers (live-captured fixture, 2026-06-11)', () => {
  it('uses the page-disclosed lastUpdateTime as ts and parses durations', () => {
    const rows = parseBitgetBotsCopiers(fixture('bots-follow-rank.json'), ctx)
    expect(rows).toHaveLength(10)
    const first = rows[0]
    if (first.kind !== 'copiers') throw new Error('wrong kind')
    expect(first.ts).not.toBe(ctx.scrapedAt) // lastUpdateTime, not scrape time
    expect(first.ts).toMatch(/Z$/)
    expect(first.copierLabel).toMatch(/^BGUSER/)
    expect(first.copierInvested).toBe(Number(first.raw.followerInvestmentAmount))
    expect(typeof first.copyDurationDays).toBe('number')
    expect(new Set(rows.map((r) => r.dedupeHash)).size).toBe(rows.length)
  })

  it('tolerates junk payloads', () => {
    expect(parseBitgetBotsCopiers(null, ctx)).toHaveLength(0)
    expect(parseBitgetBotsCopiers({ data: {} }, ctx)).toHaveLength(0)
  })
})
