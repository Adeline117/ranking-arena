/**
 * bridge — TraderDetail → 遗留 TraderPageData 映射。
 * 70/25/5 综合分、持仓数交叉校验(enrichment 终身数据 vs 周期数据)、
 * 持仓时长 m/h/d/w 格式化、bio 'null' 字符串守卫。喂 trader 详情三页。
 */
import { toTraderPageData } from '../bridge'
import type { TraderDetail } from '@/lib/types/unified-trader'

type DeepPartial<T> = { [K in keyof T]?: unknown }

function detail(overrides: DeepPartial<TraderDetail> = {}): TraderDetail {
  return {
    trader: {
      platform: 'bybit',
      traderKey: 'tk-1',
      handle: 'whale',
      avatarUrl: null,
      roi: 50,
      pnl: 10000,
      winRate: 60,
      maxDrawdown: 20,
      tradesCount: 100,
      arenaScore: 80,
      followers: null,
      copiers: null,
      ...(overrides.trader as object),
    },
    periods: { '90D': null, '30D': null, '7D': null, ...(overrides.periods as object) },
    equityCurve: { '90D': [], '30D': [], '7D': [], ...(overrides.equityCurve as object) },
    assetBreakdown: { '90D': [], '30D': [], '7D': [], ...(overrides.assetBreakdown as object) },
    stats: (overrides.stats as TraderDetail['stats']) ?? null,
    portfolio: (overrides.portfolio as TraderDetail['portfolio']) ?? [],
    positionHistory: (overrides.positionHistory as TraderDetail['positionHistory']) ?? [],
    similarTraders: (overrides.similarTraders as TraderDetail['similarTraders']) ?? [],
    trackedSince: (overrides.trackedSince as string) ?? null,
    bio: (overrides.bio as string) ?? null,
  } as TraderDetail
}

function stats(overrides: Record<string, unknown> = {}): NonNullable<TraderDetail['stats']> {
  return {
    sharpeRatio: null,
    copiersPnl: null,
    copiersCount: null,
    winningPositions: null,
    totalPositions: null,
    avgHoldingHours: null,
    avgProfit: null,
    avgLoss: null,
    largestWin: null,
    largestLoss: null,
    aum: null,
    ...overrides,
  } as NonNullable<TraderDetail['stats']>
}

const perf = (d: TraderDetail) => toTraderPageData(d).performance as Record<string, unknown>

describe('overall_score 70/25/5 综合（calculateOverallScore，与 window=composite 同一规则）', () => {
  const score = (s90: number | null, s30: number | null, s7: number | null) =>
    perf(
      detail({
        periods: {
          '90D': s90 == null ? null : { arenaScore: s90 },
          '30D': s30 == null ? null : { arenaScore: s30 },
          '7D': s7 == null ? null : { arenaScore: s7 },
        },
      })
    ).overall_score

  it('三期齐全 → 70/25/5 加权（7D 与 30D 持平时无动量项）', () => {
    expect(score(80, 60, 60)).toBe(74) // 56 + 15 + 3
  })

  it('三期齐全时 7D 相对 30D 的动量项计入（下限 −1）', () => {
    expect(score(80, 60, 40)).toBe(72) // 73 − 1
  })

  it('缺 30D/7D 不借 90D：只有 90D → 0.9 × S90', () => {
    expect(score(80, null, null)).toBe(72)
  })

  it('缺 7D → 0.70 × S90 + 0.30 × S30；缺 30D → 0.70 × S90 + 0.30 × S7', () => {
    expect(score(80, 60, null)).toBe(74)
    expect(score(80, null, 50)).toBe(71)
  })

  it('没有 90D → null（综合分需要 90D）', () => {
    expect(score(null, 60, 40)).toBeNull()
  })
})

describe('90D fields never borrow the primary (30D/7D) period', () => {
  it('30D-only trader: roi_90d / arena_score_90d / overall_score are null', () => {
    const d = detail({
      trader: { roi: 42, arenaScore: 77 },
      periods: { '90D': null, '30D': { roi: 42, arenaScore: 77 }, '7D': null },
    })
    const p = perf(d)
    expect(p.roi_90d).toBeNull()
    expect(p.arena_score_90d).toBeNull()
    expect(p.overall_score).toBeNull()
    // 30D values remain on their own labels
    expect(p.roi_30d).toBe(42)
    expect(p.arena_score_30d).toBe(77)
  })

  it('uses the 90D period values when present', () => {
    const d = detail({
      trader: { roi: 10, arenaScore: 50 },
      periods: { '90D': { roi: 120, arenaScore: 88 }, '30D': null, '7D': null },
    })
    expect(perf(d).roi_90d).toBe(120)
    expect(perf(d).arena_score_90d).toBe(88)
  })
})

describe('score confidence provenance', () => {
  it('keeps missing confidence unknown instead of inventing full', () => {
    expect(perf(detail({ trader: { scoreConfidence: null } })).score_confidence).toBeNull()
  })

  it('keeps confidence attached to its own timeframe', () => {
    const output = perf(
      detail({
        trader: { scoreConfidence: 'full' },
        periods: {
          '7D': { scoreConfidence: 'partial' },
          '30D': { scoreConfidence: 'insufficient' },
          '90D': { scoreConfidence: 'full' },
        },
      })
    )

    expect(output.score_confidence).toBe('full')
    expect(output.score_confidence_7d).toBe('partial')
    expect(output.score_confidence_30d).toBe('insufficient')
  })

  it('does not relabel a shorter primary period as 90D confidence', () => {
    const output = perf(
      detail({
        trader: { scoreConfidence: 'full' },
        periods: {
          '7D': { scoreConfidence: 'minimal' },
          '30D': { scoreConfidence: 'full' },
          '90D': null,
        },
      })
    )

    expect(output.score_confidence).toBeNull()
    expect(output.score_confidence_30d).toBe('full')
    expect(output.score_confidence_7d).toBe('minimal')
  })
})

describe('持仓数交叉校验', () => {
  it('enrichment winning > 周期 trades(终身数据混入)→ 用 winRate×trades 重算', () => {
    const d = detail({
      trader: { winRate: 60, tradesCount: 100 },
      stats: stats({ winningPositions: 500 }), // 500 > 100 → 是终身数据
    })
    expect(perf(d).winning_positions).toBe(60) // 60%×100
  })

  it('enrichment 合理 → 直接用', () => {
    const d = detail({
      trader: { winRate: 60, tradesCount: 100 },
      stats: stats({ winningPositions: 55 }),
    })
    expect(perf(d).winning_positions).toBe(55)
  })

  it('enrichment total >> 周期 trades(2 倍以上)→ 用周期 trades', () => {
    const d = detail({
      trader: { tradesCount: 100 },
      stats: stats({ totalPositions: 500 }), // 500 > 200
    })
    expect(perf(d).total_positions).toBe(100)
  })

  it('total < winning(自相矛盾)→ 用周期 trades 保一致', () => {
    const d = detail({
      trader: { winRate: 60, tradesCount: 100 },
      stats: stats({ winningPositions: 90, totalPositions: 50 }), // 50 < 90 矛盾
    })
    expect(perf(d).total_positions).toBe(100)
  })
})

describe('profile 映射', () => {
  it('handle 缺失回退 traderKey;followers null 保持 unknown', () => {
    const d = detail({ trader: { handle: null, followers: null } })
    const profile = toTraderPageData(d).profile as Record<string, unknown>
    expect(profile.handle).toBe('tk-1')
    expect(profile.id).toBe('tk-1')
    expect(profile.followers).toBeUndefined()
    expect(profile.isRegistered).toBe(false)
  })

  it("bio 字符串 'null'/'undefined'(脏数据)→ null", () => {
    expect((toTraderPageData(detail({ bio: 'null' })).profile as { bio: unknown }).bio).toBeNull()
    expect(
      (toTraderPageData(detail({ bio: 'undefined' })).profile as { bio: unknown }).bio
    ).toBeNull()
    expect((toTraderPageData(detail({ bio: 'real bio' })).profile as { bio: unknown }).bio).toBe(
      'real bio'
    )
  })
})

describe('avgHoldingTime 格式化(m/h/d/w)', () => {
  const holdingOf = (hours: number) => {
    const d = detail({ trader: { avgHoldingHours: hours }, stats: stats() })
    const s = toTraderPageData(d).stats as { additionalStats: { avgHoldingTime: string } }
    return s.additionalStats.avgHoldingTime
  }

  it('<1h → 分钟;<24h → 小时;<168h → 天;>=168h → 周', () => {
    expect(holdingOf(0.5)).toBe('30m')
    expect(holdingOf(5.25)).toBe('5.3h')
    expect(holdingOf(48)).toBe('2.0d')
    expect(holdingOf(336)).toBe('2.0w')
  })
})

describe('集合映射', () => {
  it('equityCurve 缺 roi/pnl → 不向只接受完整数值的旧消费者发送该点', () => {
    const d = detail({
      equityCurve: {
        '90D': [{ date: '2026-07-01', roi: null, pnl: null }],
        '30D': [],
        '7D': [],
      },
    })
    const ec = toTraderPageData(d).equityCurve as { '90D': Array<{ roi: number; pnl: number }> }
    expect(ec['90D']).toEqual([])
  })

  it('equityCurve 不用已知 ROI 或 PnL 伪造缺失的另一列', () => {
    const d = detail({
      equityCurve: {
        '90D': [
          { date: '2026-07-01', roi: 4.5, pnl: null },
          { date: '2026-07-02', roi: null, pnl: 120 },
        ],
        '30D': [],
        '7D': [],
      },
    })
    const ec = toTraderPageData(d).equityCurve as { '90D': Array<{ roi: number; pnl: number }> }
    expect(ec['90D']).toEqual([])
  })

  it('equityCurve 保留实测 0 和完整数值点', () => {
    const d = detail({
      equityCurve: {
        '90D': [
          { date: '2026-07-01', roi: 0, pnl: 0 },
          { date: '2026-07-02', roi: 4.5, pnl: 120 },
        ],
        '30D': [],
        '7D': [],
      },
    })
    const ec = toTraderPageData(d).equityCurve as { '90D': Array<{ roi: number; pnl: number }> }
    expect(ec['90D']).toEqual([
      { date: '2026-07-01', roi: 0, pnl: 0 },
      { date: '2026-07-02', roi: 4.5, pnl: 120 },
    ])
  })

  it('keeps portfolio fallback but quarantines legacy position history', () => {
    const d = detail({
      portfolio: [{ symbol: 'BTCUSDT', direction: null, pnlUsd: 100, entryPrice: null }],
      positionHistory: [{ symbol: 'ETHUSDT', direction: null, pnlUsd: null, pnlPct: null }],
    })
    const out = toTraderPageData(d)
    expect((out.portfolio as Array<{ direction: string }>)[0].direction).toBe('long')
    expect(out.positionHistory).toEqual([])
  })

  it('public profile mode removes legacy curves, stats, and price/PnL portfolio values', () => {
    const d = detail({
      equityCurve: {
        '90D': [{ date: '2026-08-17', roi: 9, pnl: 42 }],
        '30D': [],
        '7D': [],
      },
      stats: stats({ avgProfit: 42 }),
      portfolio: [{ symbol: 'BTCUSDT', direction: 'long', entryPrice: 100, pnlUsd: 42 }],
      positionSummary: { totalUnrealizedPnl: 42 },
    })

    const out = toTraderPageData(d, { publicProfileHistoryQuarantine: true })

    expect(out).toMatchObject({
      equityCurve: undefined,
      assetBreakdown: undefined,
      stats: null,
      portfolio: [],
      positionHistory: [],
      positionSummary: null,
      historyCompleteness: { state: 'unknown', reason: 'history_evidence_not_bound' },
    })
    expect(out.performance).toMatchObject({
      avg_profit: null,
      avg_loss: null,
      largest_win: null,
      largest_loss: null,
    })
  })

  it('stats 为 null → 输出 stats null(不伪造)', () => {
    expect(toTraderPageData(detail()).stats).toBeNull()
  })

  it('similarTraders 映射 handle 回退 + followers unknown 不伪造为 0', () => {
    const d = detail({
      similarTraders: [
        {
          platform: 'okx',
          traderKey: 'sk1',
          handle: null,
          avatarUrl: null,
          followers: null,
          roi: 5,
          arenaScore: 70,
        },
      ],
    })
    const st = toTraderPageData(d).similarTraders as Array<Record<string, unknown>>
    expect(st[0]).toMatchObject({ handle: 'sk1', id: 'sk1', followers: undefined, source: 'okx' })
  })
})

describe('rank placement (read by the trader page header)', () => {
  it('exposes rank at the top level, not inside performance', () => {
    const page = toTraderPageData(detail({ trader: { rank: 42 } }))
    expect(page.rank).toBe(42)
    expect(perf(detail({ trader: { rank: 42 } }))).not.toHaveProperty('rank')
  })

  it('the trader page reads the top-level rank', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const page = readFileSync('app/(app)/trader/[handle]/page.tsx', 'utf8')
    expect(page).toContain('rank: (serverTraderData.rank as number | null | undefined) ?? null')
    expect(page).not.toMatch(/performance as Record<string, unknown>\)\.rank\b/)
  })
})

describe('has_period_90d', () => {
  it('flags a trader without a 90D period row so the 90D tab is not filled from 30D', () => {
    expect(perf(detail({ periods: { '30D': { roi: 12 }, '90D': null } })).has_period_90d).toBe(
      false
    )
    expect(perf(detail({ periods: { '90D': { roi: 50 } } })).has_period_90d).toBe(true)
  })
})

describe('#802 PnL 结算币种随 pnl 一起透传', () => {
  it('已核验的币种与 pnl 同行透传', () => {
    const p = perf(detail({ trader: { pnl: 200000, pnlCurrency: 'USDT' } }))
    expect(p.pnl).toBe(200000)
    expect(p.pnl_currency).toBe('USDT')
  })

  it('未核验(缺省)为 null，不猜 "$"', () => {
    expect(perf(detail()).pnl_currency).toBeNull()
  })

  it('7D/30D 的盈亏各带本周期榜单行核验的币种，不借用 90D 的', () => {
    const p = perf(
      detail({
        trader: { pnl: 200000, pnlCurrency: 'USDT' },
        periods: {
          '30D': { pnl: 300, pnlCurrency: 'USDC' },
          '7D': { pnl: 70, pnlCurrency: null },
        },
      })
    )
    expect(p.pnl_currency_30d).toBe('USDC')
    expect(p.pnl_currency_7d).toBeNull()
  })
})
