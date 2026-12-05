/**
 * Binance parser tests — run against RAW fixtures captured live via the
 * SG remote browser (2026-06-11). Fixture values are real payloads, so
 * the assertions double as unit-semantics documentation (percent vs
 * decimal, ms epochs, signed sizes).
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import {
  dedupeHash,
  parseBinanceHistory,
  parseBinanceLeaderboardPage,
  parseBinancePositions,
  parseBinanceProfile,
} from '../parsers'
import type { ParseCtx } from '../../../core/types'
import { parsedPositionHistoryRowSchema } from '../../../core/schemas'

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'))
}

const ctx: ParseCtx = {
  sourceSlug: 'binance_futures',
  currency: 'USDT',
  tfLabelMap: {},
  scrapedAt: '2026-06-11T00:00:00.000Z',
  meta: { boardKey: 'futures' },
}

describe('parseBinanceLeaderboardPage', () => {
  it('parses the futures query-list shape', () => {
    const page = parseBinanceLeaderboardPage(fixture('leaderboard-p1.json'), ctx)
    expect(page.reportedTotal).toBe(9806)
    expect(page.rows).toHaveLength(20)
    const first = page.rows[0]
    expect(first.exchangeTraderId).toMatch(/^\d{16,}$/) // leadPortfolioId
    expect(first.rank).toBe(1)
    expect(first.traderKind).toBe('human')
    expect(typeof first.headlineRoi).toBe('number') // already percent
    expect(typeof first.headlinePnl).toBe('number')
    expect(first.headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.list[].roi' },
      pnl: { fieldPath: 'data.list[].pnl' },
      win_rate: { fieldPath: 'data.list[].winRate' },
    })
    expect(first.headlineMetricSources?.roi).not.toHaveProperty('provenance')
    expect(first.headlineAum).toBeCloseTo(85079.66905633, 2) // board aum (absolute USD)
    expect(first.raw).toHaveProperty('sharpRatio') // board card extras kept
  })

  it('keeps every board field except the chart series in the entry raw', () => {
    for (const name of ['leaderboard-p1.json', 'spot-leaderboard-p1.json']) {
      const payload = fixture(name) as { data: { list: Array<Record<string, unknown>> } }
      const page = parseBinanceLeaderboardPage(payload, ctx)
      expect(page.rows.length).toBe(payload.data.list.length)
      page.rows.forEach((row, index) => {
        const { chartItems, ...rest } = payload.data.list[index]
        expect(Array.isArray(chartItems)).toBe(true)
        expect(row.raw).toEqual(rest)
      })
    }
  })

  it('parses the spot home-page-list shape (no winRate on rows)', () => {
    const page = parseBinanceLeaderboardPage(fixture('spot-leaderboard-p1.json'), ctx)
    expect(page.reportedTotal).toBe(2509)
    expect(page.rows).toHaveLength(20)
    expect(page.rows[0].headlineWinRate).toBeNull()
    expect(page.rows[0].headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.list[].roi' },
      pnl: { fieldPath: 'data.list[].pnl' },
    })
    expect(page.rows[0].exchangeTraderId).toMatch(/^\d{16,}$/)
    expect(page.rows[5].rank).toBe(6)
  })

  it('lifts the board max drawdown on both boards, zeros included', () => {
    const futures = parseBinanceLeaderboardPage(fixture('leaderboard-p1.json'), ctx).rows
    // Already a percent; a 0 is a real zero drawdown, not a placeholder.
    expect(futures.slice(0, 5).map((row) => row.headlineMdd)).toEqual([
      0, 0, 0.0116843, 0, 13.556168,
    ])
    expect(futures.every((row) => typeof row.headlineMdd === 'number')).toBe(true)

    const spot = parseBinanceLeaderboardPage(fixture('spot-leaderboard-p1.json'), ctx).rows
    expect(spot.slice(0, 3).map((row) => row.headlineMdd)).toEqual([9.634565, 8.528591, 9.597714])
  })

  it('leaves the drawdown empty when the row does not report one', () => {
    const payload = fixture('leaderboard-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    payload.data.list[0].mdd = null
    delete payload.data.list[1].mdd
    const rows = parseBinanceLeaderboardPage(payload, ctx).rows
    expect(rows[0].headlineMdd).toBeNull()
    expect(rows[1].headlineMdd).toBeNull()
  })

  it('lifts the current copier count on both boards, zeros included (#953)', () => {
    const futures = parseBinanceLeaderboardPage(fixture('leaderboard-p1.json'), ctx).rows
    expect(futures.slice(0, 10).map((row) => row.headlineCopierCount)).toEqual([
      342, 32, 14, 275, 54, 4, 150, 53, 400, 0,
    ])
    expect(futures.every((row) => Number.isInteger(row.headlineCopierCount))).toBe(true)

    // The board value is the profile's own copier count: the spot fixtures
    // hold the board row and the detail of the same portfolio.
    const spotCtx: ParseCtx = { ...ctx, sourceSlug: 'binance_spot', meta: { boardKey: 'spot' } }
    const spot = parseBinanceLeaderboardPage(fixture('spot-leaderboard-p1.json'), spotCtx).rows
    const profile = parseBinanceProfile(
      {
        detail: fixture('spot-detail.json'),
        performance: fixture('spot-performance-7.json'),
        chartRoi: fixture('spot-chart-roi-7.json'),
        chartPnl: fixture('spot-chart-pnl-7.json'),
        coinPreference: fixture('spot-coin-preference-7.json'),
        timeframe: 7,
      },
      spotCtx
    )
    expect(spot[1].exchangeTraderId).toBe('4163883351504751104')
    expect(spot[1].headlineCopierCount).toBe(160)
    expect(profile.stats[0].copierCount).toBe(160)
  })

  it('leaves the copier count empty when the row does not report one', () => {
    const payload = fixture('leaderboard-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    payload.data.list[0].currentCopyCount = null
    delete payload.data.list[1].currentCopyCount
    payload.data.list[2].currentCopyCount = ''
    const rows = parseBinanceLeaderboardPage(payload, ctx).rows
    expect(rows.slice(0, 3).map((row) => row.headlineCopierCount)).toEqual([null, null, null])
  })

  it('returns empty rows for malformed payloads', () => {
    expect(parseBinanceLeaderboardPage(null, ctx).rows).toHaveLength(0)
    expect(parseBinanceLeaderboardPage({ data: {} }, ctx).rows).toHaveLength(0)
  })
})

describe('parseBinanceProfile', () => {
  it('parses the futures bundle — Sharpe mapped, percent units preserved', () => {
    const profile = parseBinanceProfile(
      {
        detail: fixture('detail.json'),
        performance: fixture('performance-7.json'),
        chartRoi: fixture('chart-roi-7.json'),
        chartPnl: fixture('chart-pnl-7.json'),
        coinPreference: fixture('coin-preference-7.json'),
        timeframe: 7,
      },
      ctx
    )
    expect(profile.stats).toHaveLength(1)
    const st = profile.stats[0]
    expect(st.timeframe).toBe(7)
    expect(st.roi).toBeCloseTo(45.60207166) // already percent
    expect(st.pnl).toBeCloseTo(6269.17835034)
    expect(st.sharpe).toBeCloseTo(3.16850933) // Binance exposes Sharpe
    expect(st.mdd).toBeCloseTo(11.839176)
    expect(st.winRate).toBeCloseTo(80)
    expect(st.winPositions).toBe(4)
    expect(st.totalPositions).toBe(5)
    expect(st.copierCount).toBe(500)
    expect(st.aum).toBeCloseTo(443307.236725) // from detail.aumAmount
    expect(st.profitShareRate).toBeCloseTo(15)
    expect(st.extras.margin_balance).toBeCloseTo(20155.89470914)
    expect(st.extras.lead_start_time).toBe('2026-04-04T11:08:58.506Z')
    expect(st.tradingPreferences).toMatchObject({ assets: [{ asset: 'ETH', volume: 100 }] })

    expect(profile.series).toHaveLength(2)
    const roi = profile.series.find((s) => s.metric === 'roi')!
    expect(roi.timeframe).toBe(7)
    expect(roi.points.length).toBeGreaterThanOrEqual(7)
    expect(roi.points[0].ts).toBe('2026-06-05T00:00:00.000Z') // UTC-midnight daily
    const pnl = profile.series.find((s) => s.metric === 'pnl')!
    expect(pnl.points[0].value).toBeCloseTo(-1782.460953)

    expect(profile.nickname).toBe('厦风')
  })

  it('parses the spot bundle — string numerics, winDays → extras', () => {
    const profile = parseBinanceProfile(
      {
        detail: fixture('spot-detail.json'),
        performance: fixture('spot-performance-7.json'),
        chartRoi: fixture('spot-chart-roi-7.json'),
        chartPnl: fixture('spot-chart-pnl-7.json'),
        coinPreference: fixture('spot-coin-preference-7.json'),
        timeframe: 7,
      },
      { ...ctx, sourceSlug: 'binance_spot', meta: { boardKey: 'spot' } }
    )
    const st = profile.stats[0]
    expect(st.roi).toBeCloseTo(57.96655022)
    expect(st.sharpe).toBeCloseTo(0.09533622)
    expect(st.aum).toBeCloseTo(40073.17838603) // spot perf exposes aum directly
    expect(st.winPositions).toBeNull() // spot has winDays, not winOrders
    expect(typeof st.extras.win_days).toBe('number')
    expect(st.extras.days_trading).toBe(637)
    // The spot ratio is lifetime (win days / join days), not this window's.
    expect(st.winRate).toBeNull()
    expect(typeof st.extras.lifetime_win_rate).toBe('number')
    expect(st.copierCount).toBe(160)
    expect(profile.series.map((s) => s.metric).sort()).toEqual(['pnl', 'roi'])
  })

  it('yields no stats when the performance block is missing', () => {
    const profile = parseBinanceProfile({ detail: fixture('detail.json'), timeframe: 30 }, ctx)
    expect(profile.stats).toHaveLength(0)
    expect(profile.nickname).toBe('厦风')
  })
})

describe('parseBinancePositions', () => {
  it('filters zero futures placeholder rows and signs the side', () => {
    const positions = parseBinancePositions(fixture('positions.json'), ctx)
    // fixture: 2 nonzero rows + 2 zero placeholders
    expect(positions).toHaveLength(2)
    for (const p of positions) {
      expect(p.size).not.toBe(0)
      expect(['long', 'short']).toContain(p.side)
      expect(p.entryPrice).toBeGreaterThan(0)
      expect(p.markPrice).toBeGreaterThan(0)
    }
    const short = positions.find((p) => (p.size ?? 0) < 0)
    if (short) expect(short.side).toBe('short')
  })

  it('parses spot holdings as long positions', () => {
    const positions = parseBinancePositions(fixture('spot-holdings-p1.json'), ctx)
    expect(positions.length).toBeGreaterThanOrEqual(5)
    const eth = positions.find((p) => p.symbol === 'ETHUSDT')!
    expect(eth.side).toBe('long')
    expect(eth.size).toBeCloseTo(1.4210775)
    expect(eth.entryPrice).toBeCloseTo(1622.61261261)
    expect(eth.leverage).toBeNull()
  })
})

describe('parseBinanceHistory', () => {
  const wrap = (response: unknown, sort?: string) => ({
    portfolioId: '4988579992261068032',
    sort,
    response,
  })

  it('parses position history and dedupes across OPENING/CLOSING sorts', () => {
    const opening = parseBinanceHistory(
      wrap(fixture('position-history-opening-p1.json'), 'OPENING'),
      'position_history',
      ctx
    )
    const closing = parseBinanceHistory(
      wrap(fixture('position-history-closing-p1.json'), 'CLOSING'),
      'position_history',
      ctx
    )
    expect(opening.length).toBeGreaterThan(0)
    const row = opening[0]
    expect(row.kind).toBe('position_history')
    if (row.kind === 'position_history') {
      expect(row.symbol).toBe('ETHUSDT')
      expect(row.openedAt).toBe('2026-06-09T15:26:03.608Z')
      expect(row.closedAt).toBe('2026-06-10T15:05:03.332Z')
      expect(row.side).toBe('long')
      expect(row.leverage).toBe(50)
      expect(row.realizedPnl).toBeCloseTo(368.88331987)
      expect(row.sourceFactId).toBe(
        JSON.stringify([
          '4988579992261068032',
          String(row.raw.id),
          String(row.raw.symbol),
          String(row.raw.side),
        ])
      )
      expect(row.sourceLifecycleMarker).toBe('All Closed')
      expect(row.sourceReturn).toBe(Number(row.raw.roi))
      expect(row.fieldSources).toEqual({
        sourceFactId: {
          fieldPaths: [
            'portfolioId',
            'response.data.list[].id',
            'response.data.list[].symbol',
            'response.data.list[].side',
          ],
        },
        sourceLifecycleMarker: { fieldPaths: ['response.data.list[].status'] },
        sourceReturn: { fieldPaths: ['response.data.list[].roi'] },
        openedAt: { fieldPaths: ['response.data.list[].opened'] },
        closedAt: { fieldPaths: ['response.data.list[].closed'] },
        symbol: { fieldPaths: ['response.data.list[].symbol'] },
        side: { fieldPaths: ['response.data.list[].side'] },
        leverage: { fieldPaths: ['response.data.list[].leverage'] },
        size: { fieldPaths: ['response.data.list[].closedVolume'] },
        entryPrice: { fieldPaths: ['response.data.list[].avgCost'] },
        exitPrice: { fieldPaths: ['response.data.list[].avgClosePrice'] },
        realizedPnl: { fieldPaths: ['response.data.list[].closingPnl'] },
      })
      expect(row.limitations).toEqual([])
      expect(row.fieldSources?.realizedPnl).not.toHaveProperty('sourcePageOrdinal')
      expect(row).not.toHaveProperty('provenance')
      expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
    }
    // Same rows fetched under both sorts collapse onto identical hashes.
    const openingHashes = new Set(opening.map((r) => r.dedupeHash))
    const overlap = closing.filter((r) => openingHashes.has(r.dedupeHash))
    expect(overlap.length).toBeGreaterThan(0)
  })

  it('preserves a source-marked partial close without claiming terminal trust', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    response.data.list = [{ ...response.data.list[0], status: 'Partially Closed' }]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const row = rows[0]
    if (row.kind !== 'position_history') throw new Error('wrong kind')

    expect(row.sourceLifecycleMarker).toBe('Partially Closed')
    expect(row.closedAt).not.toBeNull()
    expect(row.limitations).toContain('source_lifecycle_marker_partial')
    expect(row).not.toHaveProperty('rankEligible')
    expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
  })

  it('preserves rows with blank ids/status without inventing source evidence', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    response.data.list = [{ ...response.data.list[0], id: '   ', status: '   ' }]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const row = rows[0]
    if (row.kind !== 'position_history') throw new Error('wrong kind')

    expect(row.sourceFactId).toBeNull()
    expect(row.sourceLifecycleMarker).toBeNull()
    expect(row.fieldSources).not.toHaveProperty('sourceFactId')
    expect(row.fieldSources).not.toHaveProperty('sourceLifecycleMarker')
    expect(row.limitations).toEqual(
      expect.arrayContaining(['source_fact_id_missing', 'source_lifecycle_marker_missing'])
    )
    expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
  })

  it('keeps whitespace numerics and non-positive timestamps unknown instead of inventing zero or epoch', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    response.data.list = [
      {
        ...response.data.list[0],
        opened: '   ',
        closed: 0,
        roi: '   ',
        closingPnl: '   ',
      },
    ]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const row = rows[0]
    if (row.kind !== 'position_history') throw new Error('wrong kind')

    expect(row.openedAt).toBeNull()
    expect(row.closedAt).toBeNull()
    expect(row.sourceReturn).toBeNull()
    expect(row.realizedPnl).toBeNull()
    expect(row.fieldSources).not.toHaveProperty('openedAt')
    expect(row.fieldSources).not.toHaveProperty('closedAt')
    expect(row.fieldSources).not.toHaveProperty('sourceReturn')
    expect(row.fieldSources).not.toHaveProperty('realizedPnl')
    expect(row.limitations).toEqual(
      expect.arrayContaining(['source_return_missing', 'source_realized_pnl_missing'])
    )
    expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
  })

  it('preserves genuine numeric and numeric-string zero return/PnL evidence', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    response.data.list = [{ ...response.data.list[0], roi: 0, closingPnl: '0' }]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const row = rows[0]
    if (row.kind !== 'position_history') throw new Error('wrong kind')

    expect(row.sourceReturn).toBe(0)
    expect(row.realizedPnl).toBe(0)
    expect(row.fieldSources?.sourceReturn).toEqual({
      fieldPaths: ['response.data.list[].roi'],
    })
    expect(row.fieldSources?.realizedPnl).toEqual({
      fieldPaths: ['response.data.list[].closingPnl'],
    })
    expect(row.limitations).not.toContain('source_return_missing')
    expect(row.limitations).not.toContain('source_realized_pnl_missing')
    expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
  })

  it.each([
    ['boolean', true],
    ['array', []],
    ['object', {}],
  ])('rejects %s values as numeric source evidence', (_case, invalidValue) => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    response.data.list = [{ ...response.data.list[0], roi: invalidValue, closingPnl: invalidValue }]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const row = rows[0]
    if (row.kind !== 'position_history') throw new Error('wrong kind')

    expect(row.sourceReturn).toBeNull()
    expect(row.realizedPnl).toBeNull()
    expect(row.limitations).toEqual(
      expect.arrayContaining(['source_return_missing', 'source_realized_pnl_missing'])
    )
    expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
  })

  it('uses the same four-part natural identity for source facts and dedupe', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    const base = response.data.list[0]
    response.data.list = [base, { ...base, symbol: 'DIFFERENTUSDT' }]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const positionRows = rows.filter((row) => row.kind === 'position_history')

    expect(positionRows[0].sourceFactId).not.toBe(positionRows[1].sourceFactId)
    expect(positionRows[0].dedupeHash).not.toBe(positionRows[1].dedupeHash)
  })

  it('rejects unsafe numeric ids and keeps blank-id fallback rows distinct', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    const base = response.data.list[0]
    response.data.list = [
      { ...base, id: Number.MAX_SAFE_INTEGER + 1 },
      { ...base, id: '   ', opened: 1780000000000, closed: 1780000001000 },
      { ...base, id: '   ', opened: 1780000002000, closed: 1780000003000 },
    ]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const positionRows = rows.filter((row) => row.kind === 'position_history')

    expect(positionRows[0].sourceFactId).toBeNull()
    expect(positionRows[0].fieldSources).not.toHaveProperty('sourceFactId')
    expect(positionRows[0].limitations).toContain('source_fact_id_missing')
    expect(positionRows[1].sourceFactId).toBeNull()
    expect(positionRows[2].sourceFactId).toBeNull()
    expect(positionRows[1].dedupeHash).not.toBe(positionRows[2].dedupeHash)
    for (const row of positionRows) {
      expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
    }
  })

  it('keeps valid row ids in fallback identity when another identity component is missing', () => {
    const response = fixture('position-history-closing-p1.json') as {
      data: { list: Array<Record<string, unknown>> }
    }
    const base = response.data.list[0]
    response.data.list = [
      { ...base, id: 1780000000001, side: '   ' },
      { ...base, id: 1780000000002, side: '   ' },
    ]
    const rows = parseBinanceHistory(wrap(response), 'position_history', ctx)
    const positionRows = rows.filter((row) => row.kind === 'position_history')

    expect(positionRows[0].sourceFactId).toBeNull()
    expect(positionRows[1].sourceFactId).toBeNull()
    expect(positionRows[0].dedupeHash).not.toBe(positionRows[1].dedupeHash)
    for (const row of positionRows) {
      expect(() => parsedPositionHistoryRowSchema.parse(row)).not.toThrow()
    }
  })

  it('includes the portfolio id in dedupe hashes (ids are ms epochs, not unique)', () => {
    const a = parseBinanceHistory(
      wrap(fixture('position-history-opening-p1.json')),
      'position_history',
      ctx
    )
    const b = parseBinanceHistory(
      { portfolioId: 'другой', response: fixture('position-history-opening-p1.json') },
      'position_history',
      ctx
    )
    expect(a[0].dedupeHash).not.toBe(b[0].dedupeHash)
  })

  it('parses futures order history (Latest Records)', () => {
    const rows = parseBinanceHistory(wrap(fixture('order-history-p1.json')), 'orders', ctx)
    expect(rows.length).toBeGreaterThan(0)
    const row = rows[0]
    if (row.kind === 'orders') {
      expect(row.symbol).toBe('ETHUSDT')
      expect(row.side).toBe('short') // SELL
      expect(row.orderKind).toBe('LIMIT')
      expect(row.qty).toBe(10)
      expect(row.price).toBeCloseTo(1657.3)
      expect(row.ts).toBe(new Date(1781158716398).toISOString())
    }
  })

  it('parses spot trade history, disambiguating identical fills', () => {
    const rows = parseBinanceHistory(wrap(fixture('spot-trade-history-p1.json')), 'orders', ctx)
    expect(rows.length).toBeGreaterThan(0)
    // The real fixture contains byte-identical fills (same ts/qty/price) —
    // occurrence indexing must keep them distinct.
    const hashes = new Set(rows.map((r) => r.dedupeHash))
    expect(hashes.size).toBe(rows.length)
    const row = rows[0]
    if (row.kind === 'orders') {
      expect(row.side).toBe('long') // BUY
      expect(row.orderKind).toBe('TAKER')
    }
  })

  it('parses transfers with lead-account-relative direction', () => {
    const rows = parseBinanceHistory(wrap(fixture('transfer-history-p1.json')), 'transfers', ctx)
    expect(rows.length).toBeGreaterThan(0)
    const dirs = rows.map((r) => (r.kind === 'transfers' ? r.direction : null))
    expect(dirs).toContain('in') // LEAD_DEPOSIT
    expect(dirs).toContain('out') // LEAD_WITHDRAW
    const first = rows[0]
    if (first.kind === 'transfers') {
      expect(first.asset).toBe('USDT')
      expect(first.amount).toBeCloseTo(1452.91948368)
    }
  })

  it('parses futures copiers (copyPortfolioId label) and spot copiers (nickname label)', () => {
    const fut = parseBinanceHistory(wrap(fixture('copy-traders-p1.json')), 'copiers', ctx)
    expect(fut.length).toBeGreaterThan(0)
    const f = fut[0]
    if (f.kind === 'copiers') {
      expect(f.copierLabel).toMatch(/^\d{16,}$/) // stable copyPortfolioId
      expect(f.copierInvested).toBeGreaterThan(0)
      expect(f.copyDurationDays).toBeGreaterThanOrEqual(0)
      expect(f.ts).toBe(ctx.scrapedAt)
    }

    const spot = parseBinanceHistory(wrap(fixture('spot-copy-traders-p1.json')), 'copiers', ctx)
    expect(spot.length).toBeGreaterThan(0)
    const s = spot[0]
    if (s.kind === 'copiers') {
      expect(typeof s.copierLabel).toBe('string') // masked nickname fallback
      expect(s.copierPnl).not.toBeNull()
    }
  })
})

describe('dedupeHash', () => {
  it('is deterministic and order-sensitive', () => {
    expect(dedupeHash('a', 1, null)).toBe(dedupeHash('a', 1, null))
    expect(dedupeHash('a', 'b')).not.toBe(dedupeHash('b', 'a'))
  })
})
