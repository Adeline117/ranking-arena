import { readFileSync } from 'fs'
import { join } from 'path'
import {
  bitgetHistorySide,
  parseBitgetHistory,
  parseBitgetLeaderboardPage,
  parseBitgetPositions,
  parseBitgetProfile,
} from '../parsers'
import type { ParseCtx } from '../../../core/types'
import { resolveHeadlineLineage } from '../../../testing/headline-lineage'
import { parsedPositionHistoryRowSchema } from '../../../core/schemas'
import { BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT } from '../history-terminal'

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'))
}

const ctx: ParseCtx = {
  sourceSlug: 'bitget_futures',
  currency: 'USDT',
  tfLabelMap: {},
  scrapedAt: '2026-06-11T00:00:00.000Z',
  meta: {},
}

describe('parseBitgetLeaderboardPage', () => {
  it.each([
    ['bitget_futures', 'uta-board-futures-7d-p1.json', 2],
    ['bitget_cfd', 'uta-board-cfd-30d-tail.json', 1],
  ])('%s: UTA board lineage resolves against the registered contract', (slug, file, fields) => {
    const page = parseBitgetLeaderboardPage(fixture(file), ctx)
    expect(page.rows.length).toBeGreaterThan(0)
    expect(resolveHeadlineLineage(page.rows, slug)).toEqual({
      resolved: page.rows.length * fields,
      unresolved: [],
    })
  })

  it('keeps every board field except the daily PnL series in the entry raw', () => {
    const payload = fixture('uta-board-futures-7d-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    const klineProfit = { rows: [{ amount: '-14.76', dataTime: 1787760000000 }] }
    const withSeries = {
      ...payload,
      data: { ...payload.data, rows: payload.data.rows.map((row) => ({ ...row, klineProfit })) },
    }
    const page = parseBitgetLeaderboardPage(withSeries, ctx)
    expect(page.rows.length).toBe(payload.data.rows.length)
    page.rows.forEach((row, index) => {
      expect(row.raw).toEqual(payload.data.rows[index])
    })
  })

  it('reads the leader PnL under either column code, never the copiers profit', () => {
    const futures = parseBitgetLeaderboardPage(fixture('uta-board-futures-7d-p1.json'), ctx).rows
    // Futures names the column total_income (total_follow_profit there is 2538.76).
    expect(futures[0].headlinePnl).toBe(285.61)

    const cfd = parseBitgetLeaderboardPage(fixture('uta-board-cfd-30d-tail.json'), ctx).rows
    // Spot and cfd name the same column total_profit (total_follow_profit there is 0).
    expect(cfd[0].headlinePnl).toBe(6.71)
    expect(cfd.every((row) => typeof row.headlinePnl === 'number')).toBe(true)
  })

  it('lifts the max drawdown the futures board carries; spot and cfd have none', () => {
    const futures = parseBitgetLeaderboardPage(fixture('uta-board-futures-7d-p1.json'), ctx).rows
    expect(futures.map((row) => row.headlineMdd)).toEqual([0, 0, 71.02])

    const cfd = parseBitgetLeaderboardPage(fixture('uta-board-cfd-30d-tail.json'), ctx).rows
    expect(cfd.map((row) => row.headlineMdd)).toEqual([null, null, null])
  })

  it('lifts the current copier count of a UTA board row, zeros included (#953)', () => {
    const futures = parseBitgetLeaderboardPage(fixture('uta-board-futures-7d-p1.json'), ctx).rows
    expect(futures.map((row) => row.headlineCopierCount)).toEqual([82, 75, 1])

    const cfd = parseBitgetLeaderboardPage(fixture('uta-board-cfd-30d-tail.json'), ctx).rows
    expect(cfd.map((row) => row.headlineCopierCount)).toEqual([0, 1, 1])

    // Never above the cap reported on the same row.
    const rawRows = [
      ...(
        fixture('uta-board-futures-7d-p1.json') as { data: { rows: Array<Record<string, number>> } }
      ).data.rows,
      ...(
        fixture('uta-board-cfd-30d-tail.json') as { data: { rows: Array<Record<string, number>> } }
      ).data.rows,
    ]
    expect(rawRows.every((row) => row.followCount <= row.maxFollowCount)).toBe(true)
  })

  it('leaves the copier count empty when a UTA row does not report one', () => {
    const payload = fixture('uta-board-futures-7d-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    payload.data.rows[0].followCount = null
    delete payload.data.rows[1].followCount
    const rows = parseBitgetLeaderboardPage(payload, ctx).rows
    expect(rows.map((row) => row.headlineCopierCount)).toEqual([null, null, 1])
  })

  it('claims no copier count from a legacy list row', () => {
    const page = parseBitgetLeaderboardPage(
      {
        data: {
          total: 1,
          list: [{ traderId: '123', roi: 15.5, followCount: 9, copyTraderNum: 28 }],
        },
      },
      ctx
    )
    expect(page.rows).toHaveLength(1)
    expect(page.rows[0].headlineCopierCount).toBeUndefined()
  })

  it('parses the currentTrader/list shape (percent values)', () => {
    const payload = {
      data: {
        total: 1860,
        list: [
          {
            traderId: '123',
            traderName: 'Alpha',
            headUrl: 'https://img.bitgetimg.com/a.png',
            roi: 15.5,
            profit: 1234.56,
            winRate: 62.5,
            drawDown: 8.2,
            followerNum: 100,
            copyTraderNum: 28,
          },
          { traderId: '456', traderName: 'Beta', roi: -3.2, profit: -50, winRate: 40 },
        ],
      },
    }
    const page = parseBitgetLeaderboardPage(payload, ctx)
    expect(page.reportedTotal).toBe(1860)
    expect(page.rows).toHaveLength(2)
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '123',
      rank: 1,
      nickname: 'Alpha',
      headlineRoi: 15.5,
      headlinePnl: 1234.56,
      headlineWinRate: 62.5,
      traderKind: 'human',
    })
    expect(page.rows[1].rank).toBe(2)
    expect(page.rows[0].raw).toMatchObject({ drawDown: 8.2 })
    // Legacy keys are not the registered UTA field paths: no lineage claim.
    expect(page.rows[0].headlineMetricSources).toEqual({})
  })

  it('parses the legacy traderList shape (decimal ratios → percent)', () => {
    const payload = {
      data: {
        traderList: [
          {
            traderUid: '789',
            traderNickName: 'Gamma',
            headPic: 'https://img.bitgetimg.com/g.png',
            profitRate: 0.155,
            totalProfit: 999,
            winningRate: 0.625,
          },
        ],
      },
    }
    const page = parseBitgetLeaderboardPage(payload, ctx)
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '789',
      nickname: 'Gamma',
      headlineRoi: 15.5,
      headlinePnl: 999,
      headlineWinRate: 62.5,
    })
  })

  it('parses the UTA traderView shape (rows + itemVoList, verified live 2026-06)', () => {
    const payload = {
      code: '200',
      data: {
        containActModel: false,
        maxShowSizes: 30,
        nextFlag: true,
        totals: 30, // page row count, NOT a global total
        rows: [
          {
            traderUid: 'beb24d718eb23b54ac91',
            portfolioId: '1446487090121363456',
            userName: 'BGUSER-FFAEKKR0',
            displayName: 'AI-HUB',
            headPic: 'https://qrc.bgstatic.com/otc/images/a.png',
            followCount: 72,
            itemVoList: [
              { showColumnCode: 'profit_rate', comparedValue: '305513.07', percentColumn: true },
              { showColumnCode: 'total_income', comparedValue: '7350.77' },
              { showColumnCode: 'total_follow_profit', comparedValue: '1209.79' },
              { showColumnCode: 'max_retracement', comparedValue: '4.83' },
              { showColumnCode: 'winning_rate', comparedValue: '58.33' },
            ],
          },
        ],
      },
    }
    const page = parseBitgetLeaderboardPage(payload, ctx)
    expect(page.reportedTotal).toBeNull() // UTA has nextFlag, no global total
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: 'beb24d718eb23b54ac91', // traderUid = identity
      nickname: 'AI-HUB',
      avatarUrlOrigin: 'https://qrc.bgstatic.com/otc/images/a.png',
      headlineRoi: 305513.07,
      headlinePnl: 7350.77,
      headlineWinRate: 58.33,
    })
    expect(page.rows[0].raw).toMatchObject({ portfolioId: '1446487090121363456' })
  })

  it('skips rows without an id and returns empty for junk payloads', () => {
    expect(parseBitgetLeaderboardPage({ data: { list: [{ roi: 5 }] } }, ctx).rows).toHaveLength(0)
    expect(parseBitgetLeaderboardPage(null, ctx).rows).toHaveLength(0)
    expect(parseBitgetLeaderboardPage({ code: '500' }, ctx).rows).toHaveLength(0)
  })
})

describe('parseBitgetProfile (live-captured fixtures, 2026-06-11)', () => {
  const detailV2 = fixture('profile-detail-v2.json')

  it('parses detailV2 + cycleData 30d into a full stats block', () => {
    const raw = { detailV2, cycleData: fixture('profile-cycle-30.json'), timeframe: 30 }
    const profile = parseBitgetProfile(raw, ctx)

    expect(profile.nickname).toBe('杰辰资本')
    expect(profile.avatarUrlOrigin).toContain('bgstatic.com')
    expect(profile.stats).toHaveLength(1)
    expect(profile.stats[0]).toMatchObject({
      timeframe: 30,
      roi: -57.48, // statisticsDTO.profitRate, already percent
      pnl: -284.97, // statisticsDTO.profit
      mdd: 63.76,
      winRate: 59.73,
      winPositions: 267,
      totalPositions: 447,
      copierPnl: -81591.52,
      copierCount: 4,
      aum: 75085.31,
      profitShareRate: 10,
      sharpe: null, // Bitget doesn't expose it — NULL-collapse downstream
    })
    expect(profile.stats[0].holdingDurationAvgHours).toBeCloseTo(225888 / 3600, 3)
    expect(profile.stats[0].tradingPreferences).toMatchObject({ totalAmount: 447 })
    expect(profile.stats[0].extras).toMatchObject({
      settled_in_days: 891,
      copier_count_current: 91,
      copier_count_max: 100,
      long_short_ratio: 0.68, // {longOrder:181, shortOrder:266} → 181/266 (was a non-numeric object → never displayed)
      long_short_orders: { long: 181, short: 266 },
    })
    expect(profile.stats[0].extras.style_labels).toContain('高频')
    // P1: loss_trades + longest_holding + holding-duration distribution captured.
    expect(typeof profile.stats[0].extras.loss_trades).toBe('number')
    expect(typeof profile.stats[0].extras.longest_holding_time_secs).toBe('number')
    expect(Array.isArray(profile.stats[0].extras.holding_distribution)).toBe(true)
  })

  it('parses roi + pnl cumulative chart series consistent with the stats block', () => {
    const raw = { detailV2, cycleData: fixture('profile-cycle-30.json'), timeframe: 30 }
    const profile = parseBitgetProfile(raw, ctx)

    const roi = profile.series.find((s) => s.metric === 'roi')
    const pnl = profile.series.find((s) => s.metric === 'pnl')
    expect(roi?.points).toHaveLength(30)
    expect(pnl?.points).toHaveLength(30)
    // Verified invariant: chart endpoints equal the stats block values.
    expect(roi?.points.at(-1)?.value).toBe(-57.48)
    expect(pnl?.points.at(-1)?.value).toBe(-284.97)
    // dataTime ms → UTC ISO (Bitget daily buckets close at midnight UTC+8 = 16:00Z)
    expect(roi?.points[0].ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/)
  })

  it('parses 7d and 90d cycles with the requested timeframe tag', () => {
    for (const tf of [7, 90] as const) {
      const raw = { detailV2, cycleData: fixture(`profile-cycle-${tf}.json`), timeframe: tf }
      const profile = parseBitgetProfile(raw, ctx)
      expect(profile.stats[0]?.timeframe).toBe(tf)
      expect(profile.series.find((s) => s.metric === 'roi')?.points.length).toBeGreaterThan(0)
    }
  })

  it('handles missing payloads without throwing', () => {
    expect(parseBitgetProfile({ timeframe: 7 }, ctx).stats).toHaveLength(0)
    expect(
      parseBitgetProfile({ timeframe: 7, cycleData: { data: null } }, ctx).series
    ).toHaveLength(0)
    expect(parseBitgetProfile(null, ctx)).toBeTruthy()
  })
})

describe('parseBitgetPositions (live-captured fixture, 2026-06-11)', () => {
  it('parses public/traderPosition rows', () => {
    const positions = parseBitgetPositions(fixture('positions.json'), ctx)
    expect(positions).toHaveLength(2)
    expect(positions[0]).toMatchObject({
      symbol: 'SOLUSDT',
      side: 'short', // holdSide 2
      leverage: 25,
      markPrice: null, // not exposed on this endpoint — NULL-collapse
      unrealizedPnl: null,
    })
    // size = openMarginCount (quote-unit margin), entryPrice = avgPrice
    expect(positions[0].size).toBe(Number(positions[0].raw.openMarginCount))
    expect(positions[0].entryPrice).toBe(Number(positions[0].raw.avgPrice))
    expect(positions[0].size).toBeGreaterThan(0)
    expect(positions[0].raw).toMatchObject({ symbolId: 'SOLUSDT_UMCBL' })
  })

  it('throws on junk/blocked/business-error payloads instead of reporting a flat book', () => {
    // Tier-D replaces the whole open-position set: [] would erase real positions.
    expect(() => parseBitgetPositions(null, ctx)).toThrow(/non-success/)
    expect(() => parseBitgetPositions({ code: '30066', msg: '仓位保护' }, ctx)).toThrow(
      /code=30066/
    )
    expect(() => parseBitgetPositions({ data: null }, ctx)).toThrow(/non-success/)
    expect(() => parseBitgetPositions({ code: '200', data: null }, ctx)).toThrow(/malformed/)
  })

  it('accepts a genuine empty book only from a success envelope', () => {
    expect(parseBitgetPositions({ code: '200', data: [] }, ctx)).toEqual([])
    expect(parseBitgetPositions({ code: '00000', data: [] }, ctx)).toEqual([])
  })
})

describe('parseBitgetHistory (live-captured fixtures, 2026-06-11)', () => {
  it('parses position_history rows from order/historyList', () => {
    const rows = parseBitgetHistory(fixture('position-history-p1.json'), 'position_history', ctx)
    expect(rows).toHaveLength(20)
    const first = rows[0]
    if (first.kind !== 'position_history') throw new Error('wrong kind')
    expect(first.symbol).toBe('SOLUSDT')
    expect(first.side).toBe('long') // position: 1 ↔ positionDesc 多仓
    expect(first.leverage).toBe(25)
    expect(first.openedAt).toMatch(/Z$/)
    expect(first.closedAt).toMatch(/Z$/)
    expect(first.entryPrice).toBe(Number(first.raw.openAvgPrice))
    expect(first.exitPrice).toBe(Number(first.raw.closeAvgPrice))
    expect(first.realizedPnl).toBe(Number(first.raw.netProfit))
    expect(first.sourceFactId).toBe(String(first.raw.orderNo))
    expect(first.sourceLifecycleMarker).toBe(String(first.raw.closeTime))
    expect(first.sourceReturn).toBe(Number(first.raw.returnRate))
    expect(first.fieldSources).toEqual({
      sourceFactId: { fieldPaths: ['data.rows[].orderNo'] },
      sourceLifecycleMarker: { fieldPaths: ['data.rows[].closeTime'] },
      sourceReturn: { fieldPaths: ['data.rows[].returnRate'] },
      openedAt: { fieldPaths: ['data.rows[].openTime'] },
      closedAt: { fieldPaths: ['data.rows[].closeTime'] },
      symbol: { fieldPaths: ['data.rows[].symbolDisplayName'] },
      side: { fieldPaths: ['data.rows[].position'] },
      leverage: { fieldPaths: ['data.rows[].openLevel'] },
      size: { fieldPaths: ['data.rows[].closeDealCount'] },
      entryPrice: { fieldPaths: ['data.rows[].openAvgPrice'] },
      exitPrice: { fieldPaths: ['data.rows[].closeAvgPrice'] },
      realizedPnl: { fieldPaths: ['data.rows[].netProfit'] },
    })
    expect(first.limitations).toEqual([])
    expect(first).not.toHaveProperty('pnlTrustState')
    expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
    // orderNo-keyed dedupe is deterministic and unique per row
    expect(new Set(rows.map((r) => r.dedupeHash)).size).toBe(20)
    const again = parseBitgetHistory(fixture('position-history-p1.json'), 'position_history', ctx)
    expect(again[0].dedupeHash).toBe(first.dedupeHash)
  })

  it('reads historyList position 0 as short and 1 as long, agreeing with positionDesc (#1557)', () => {
    const rows = parseBitgetHistory(fixture('position-history-p1.json'), 'position_history', ctx)
    const sides = rows.map((r) => (r.kind === 'position_history' ? r.side : 'wrong-kind'))
    expect(sides.filter((s) => s === 'short')).toHaveLength(13)
    expect(sides.filter((s) => s === 'long')).toHaveLength(7)
    for (const r of rows) {
      if (r.kind !== 'position_history') continue
      expect(r.side).toBe(r.raw.positionDesc === '空仓' ? 'short' : 'long')
    }
  })

  it('leaves the side unknown when position and positionDesc disagree or the code is unknown', () => {
    expect(bitgetHistorySide({ position: 0, positionDesc: '多仓' })).toBeNull()
    expect(bitgetHistorySide({ position: 2 })).toBeNull()
    expect(bitgetHistorySide({ position: '' })).toBeNull()
    expect(bitgetHistorySide({ position: '0' })).toBe('short')
    expect(bitgetHistorySide({ holdSide: 2 })).toBe('short')
    expect(bitgetHistorySide({})).toBeNull()
  })

  it('replays the evidence envelope without changing source-row semantics', () => {
    const response = fixture('position-history-p1.json')
    const legacy = parseBitgetHistory(response, 'position_history', ctx)
    const wrapped = parseBitgetHistory(
      {
        contract: BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT,
        historyTraderIdentity: 'bitget-trader-1',
        request: { pageNo: 1, pageSize: 20, traderUid: 'bitget-trader-1' },
        response,
      },
      'position_history',
      ctx
    )

    expect(wrapped).toEqual(legacy)
  })

  it('keeps realized PnL unknown when the reviewed netProfit field is absent', () => {
    const raw = fixture('position-history-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    raw.data.rows[0] = {
      ...raw.data.rows[0],
      netProfit: null,
      achievedProfits: '999.99',
    }

    const rows = parseBitgetHistory(raw, 'position_history', ctx)
    const first = rows[0]
    if (first.kind !== 'position_history') throw new Error('wrong kind')
    expect(first.realizedPnl).toBeNull()
    expect(first.raw.achievedProfits).toBe('999.99')
    expect(first.fieldSources).not.toHaveProperty('realizedPnl')
    expect(first.limitations).toContain('source_realized_pnl_missing')
    expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
  })

  it('rejects unsafe numeric ids and keeps whitespace numerics unknown instead of inventing zero', () => {
    const raw = fixture('position-history-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    raw.data.rows[0] = {
      ...raw.data.rows[0],
      orderNo: Number.MAX_SAFE_INTEGER + 1,
      openTime: '   ',
      returnRate: '   ',
      netProfit: '   ',
    }

    const rows = parseBitgetHistory(raw, 'position_history', ctx)
    const first = rows[0]
    if (first.kind !== 'position_history') throw new Error('wrong kind')
    expect(first.sourceFactId).toBeNull()
    expect(first.openedAt).toBeNull()
    expect(first.sourceReturn).toBeNull()
    expect(first.realizedPnl).toBeNull()
    expect(first.fieldSources).not.toHaveProperty('sourceFactId')
    expect(first.fieldSources).not.toHaveProperty('openedAt')
    expect(first.fieldSources).not.toHaveProperty('sourceReturn')
    expect(first.fieldSources).not.toHaveProperty('realizedPnl')
    expect(first.limitations).toEqual(
      expect.arrayContaining([
        'source_fact_id_missing',
        'source_return_missing',
        'source_realized_pnl_missing',
      ])
    )
    expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
  })

  it('preserves genuine numeric and numeric-string zero return/PnL evidence', () => {
    const raw = fixture('position-history-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    raw.data.rows[0] = { ...raw.data.rows[0], returnRate: 0, netProfit: '0' }

    const rows = parseBitgetHistory(raw, 'position_history', ctx)
    const first = rows[0]
    if (first.kind !== 'position_history') throw new Error('wrong kind')
    expect(first.sourceReturn).toBe(0)
    expect(first.realizedPnl).toBe(0)
    expect(first.fieldSources?.sourceReturn).toEqual({ fieldPaths: ['data.rows[].returnRate'] })
    expect(first.fieldSources?.realizedPnl).toEqual({ fieldPaths: ['data.rows[].netProfit'] })
    expect(first.limitations).not.toContain('source_return_missing')
    expect(first.limitations).not.toContain('source_realized_pnl_missing')
    expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
  })

  it.each([
    ['boolean', true],
    ['array', []],
    ['object', {}],
  ])('rejects %s values as numeric source evidence', (_case, invalidValue) => {
    const raw = fixture('position-history-p1.json') as {
      data: { rows: Array<Record<string, unknown>> }
    }
    raw.data.rows[0] = {
      ...raw.data.rows[0],
      returnRate: invalidValue,
      netProfit: invalidValue,
    }

    const rows = parseBitgetHistory(raw, 'position_history', ctx)
    const first = rows[0]
    if (first.kind !== 'position_history') throw new Error('wrong kind')
    expect(first.sourceReturn).toBeNull()
    expect(first.realizedPnl).toBeNull()
    expect(first.limitations).toEqual(
      expect.arrayContaining(['source_return_missing', 'source_realized_pnl_missing'])
    )
    expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
  })

  it.each([
    ['empty string', ''],
    ['whitespace', '   '],
    ['zero sentinel', 0],
  ])(
    'preserves a %s closeTime as a partial row without false epoch evidence',
    (_case, closeTime) => {
      const raw = fixture('position-history-p1.json') as {
        data: { rows: Array<Record<string, unknown>> }
      }
      raw.data.rows[0] = { ...raw.data.rows[0], closeTime }

      const rows = parseBitgetHistory(raw, 'position_history', ctx)
      const first = rows[0]
      if (first.kind !== 'position_history') throw new Error('wrong kind')
      expect(first.closedAt).toBeNull()
      expect(first.sourceLifecycleMarker).toBeNull()
      expect(first.fieldSources).not.toHaveProperty('sourceLifecycleMarker')
      expect(first.fieldSources).not.toHaveProperty('closedAt')
      expect(first.limitations).toContain('source_lifecycle_marker_missing')
      expect(first.limitations).toContain('source_lifecycle_marker_partial')
      expect(() => parsedPositionHistoryRowSchema.parse(first)).not.toThrow()
    }
  )

  it('parses copiers rows from trader/followerList with scrape-time ts', () => {
    const rows = parseBitgetHistory(fixture('copiers-p1.json'), 'copiers', ctx)
    expect(rows.length).toBeGreaterThan(0)
    const first = rows[0]
    if (first.kind !== 'copiers') throw new Error('wrong kind')
    expect(first.ts).toBe(ctx.scrapedAt)
    expect(first.copierLabel).toMatch(/^BGUSER/)
    expect(first.copierInvested).toBe(Number(first.raw.totalMargin))
    expect(first.copierPnl).toBe(Number(first.raw.totalProfit))
    expect(first.copyDurationDays).toBeNull()
  })

  it('throws for unsupported kinds and tolerates junk payloads', () => {
    expect(() => parseBitgetHistory({}, 'transfers', ctx)).toThrow(/not supported/)
    expect(() => parseBitgetHistory({}, 'orders', ctx)).toThrow(/not supported/)
    expect(parseBitgetHistory(null, 'position_history', ctx)).toHaveLength(0)
    expect(parseBitgetHistory({ data: {} }, 'copiers', ctx)).toHaveLength(0)
  })
})

describe('parseBitgetProfile UTA branch (live-captured fixtures, 2026-06-11)', () => {
  it('parses uta details + performance + chart into a stats block', () => {
    const raw = {
      utaDetails: fixture('uta-details.json'),
      utaPerformance: fixture('uta-performance-30.json'),
      utaChart: fixture('uta-cycle-chart-30.json'),
      timeframe: 30,
    }
    const profile = parseBitgetProfile(raw, ctx)
    expect(profile.nickname).toBe('AI-HUB')
    expect(profile.stats).toHaveLength(1)
    expect(profile.stats[0]).toMatchObject({
      timeframe: 30,
      roi: 503183.61, // perf.roi is already percent
      pnl: 7415.46,
      winPositions: 23,
      totalPositions: 38,
      copierPnl: 1204.17,
      copierCount: 70,
      aum: 1400.02,
      profitShareRate: 10,
      sharpe: null,
    })
    expect(profile.stats[0].winRate).toBeCloseTo(60.52, 6) // DECIMAL 0.6052 → ×100
    expect(profile.stats[0].mdd).toBeCloseTo(4.8319, 3) // decimal 0.0483 → percent
    expect(profile.stats[0].extras).toMatchObject({ bitget_trader_type: 2, trading_days: 7 })
    const roi = profile.series.find((s) => s.metric === 'roi')
    const pnl = profile.series.find((s) => s.metric === 'pnl')
    expect(roi?.points).toHaveLength(30)
    expect(pnl?.points).toHaveLength(30)
  })

  it('tags UTA board rows with portfolio_id routing meta', () => {
    const payload = {
      data: {
        nextFlag: true,
        rows: [
          { traderUid: 'u1', type: 2, portfolioId: 'p123', displayName: 'X', itemVoList: [] },
          { traderUid: 'u2', type: 1, displayName: 'Y', itemVoList: [] },
        ],
      },
    }
    const page = parseBitgetLeaderboardPage(payload, ctx)
    expect(page.rows[0].traderMeta).toEqual({ bitget_trader_type: 2, portfolio_id: 'p123' })
    expect(page.rows[1].traderMeta).toEqual({ bitget_trader_type: 1 })
  })
})
