import {
  validateLeaderboardRows,
  validateStats,
  roiCrossCheckComparable,
  roiCrossCheckOk,
} from '../validate'
import type { ParsedLeaderboardRow, ParsedStats } from '../../core/types'

function row(overrides: Partial<ParsedLeaderboardRow> = {}): ParsedLeaderboardRow {
  return {
    exchangeTraderId: 'uid-1',
    rank: 1,
    nickname: 'trader',
    avatarUrlOrigin: null,
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    headlineRoi: 50,
    headlinePnl: 1000,
    headlineWinRate: 60,
    raw: {},
    ...overrides,
  }
}

function stats(overrides: Partial<ParsedStats> = {}): ParsedStats {
  return {
    timeframe: 30,
    asOf: '2026-07-03T00:00:00Z',
    roi: 50,
    pnl: 1000,
    sharpe: 1.5,
    mdd: 20,
    winRate: 60,
    winPositions: 6,
    totalPositions: 10,
    copierPnl: null,
    copierCount: null,
    aum: null,
    volume: null,
    profitShareRate: null,
    holdingDurationAvgHours: null,
    tradingPreferences: null,
    extras: {},
    ...overrides,
  }
}

describe('validateLeaderboardRows — 指标消毒边界', () => {
  it('合法行通过，正常值不变', () => {
    const { valid, rejects } = validateLeaderboardRows([row()])
    expect(rejects).toHaveLength(0)
    expect(valid).toHaveLength(1)
    expect(valid[0].headlineRoi).toBe(50)
  })

  it('roi 爆表（kucoin 2.19e9%）→ clamp 到 10000', () => {
    const { valid } = validateLeaderboardRows([row({ headlineRoi: 2.19e9 })])
    expect(valid[0].headlineRoi).toBe(10000)
  })

  it('roi 极端负 → clamp 到 -10000', () => {
    const { valid } = validateLeaderboardRows([row({ headlineRoi: -999999 })])
    expect(valid[0].headlineRoi).toBe(-10000)
  })

  it('winRate 越界 [0,100] → NULL（不是 clamp）', () => {
    const { valid } = validateLeaderboardRows([row({ headlineWinRate: 140 })])
    expect(valid[0].headlineWinRate).toBeNull()
    const neg = validateLeaderboardRows([row({ headlineWinRate: -5 })])
    expect(neg.valid[0].headlineWinRate).toBeNull()
  })

  it('mdd 越界（exchange 报 140665%）→ NULL', () => {
    const { valid } = validateLeaderboardRows([row({ headlineMdd: 140665 })])
    expect(valid[0].headlineMdd).toBeNull()
  })

  it('合法边界值保留（roi=10000/winRate=100/mdd=0）', () => {
    const { valid } = validateLeaderboardRows([
      row({ headlineRoi: 10000, headlineWinRate: 100, headlineMdd: 0 }),
    ])
    expect(valid[0].headlineRoi).toBe(10000)
    expect(valid[0].headlineWinRate).toBe(100)
    expect(valid[0].headlineMdd).toBe(0)
  })
})

describe('validateLeaderboardRows — zod + 必填 + 去重', () => {
  it('rank 非正 → zod reject（不进 valid）', () => {
    const { valid, rejects } = validateLeaderboardRows([row({ rank: 0 })])
    expect(valid).toHaveLength(0)
    expect(rejects[0].reason).toMatch(/^zod:/)
  })

  it('exchangeTraderId 空串 → zod reject', () => {
    const { rejects } = validateLeaderboardRows([row({ exchangeTraderId: '' })])
    expect(rejects[0].reason).toMatch(/^zod:/)
  })

  it('headlineRoi=Infinity → zod reject（finite 守卫）', () => {
    const { rejects } = validateLeaderboardRows([row({ headlineRoi: Infinity })])
    expect(rejects[0].reason).toMatch(/^zod:/)
  })

  it('rejects self-asserted trust, unknown metrics, and empty field paths', () => {
    const invalidSources = [
      {
        roi: {
          fieldPath: 'data.list[].roi',
          provenance: 'source_reported',
          verified: true,
        },
      },
      { volatility: { fieldPath: 'data.list[].volatility' } },
      { roi: { fieldPath: ' ' } },
      { roi: { fieldPath: 'data.list[].roi', sourcePageOrdinal: 0 } },
    ]
    for (const headlineMetricSources of invalidSources) {
      const { valid, rejects } = validateLeaderboardRows([
        row({
          headlineMetricSources: headlineMetricSources as never,
        }),
      ])
      expect(valid).toHaveLength(0)
      expect(rejects[0].reason).toMatch(/^zod:/)
    }
  })

  it('rejects a field source attached to a missing metric', () => {
    const { valid, rejects } = validateLeaderboardRows([
      row({
        headlineRoi: null,
        headlineMetricSources: { roi: { fieldPath: 'data.list[].roi' } },
      }),
    ])
    expect(valid).toHaveLength(0)
    expect(rejects[0].reason).toMatch(/^zod:/)
  })

  it('drops field lineage when staging changes the upstream metric value', () => {
    const { valid } = validateLeaderboardRows([
      row({
        headlineRoi: 2.19e9,
        headlineWinRate: 140,
        headlineMdd: 140665,
        headlineMetricSources: {
          roi: { fieldPath: 'data.list[].roi' },
          pnl: { fieldPath: 'data.list[].pnl' },
          win_rate: { fieldPath: 'data.list[].winRate' },
          mdd: { fieldPath: 'data.list[].mdd' },
        },
      }),
    ])
    expect(valid[0].headlineMetricSources).toEqual({
      pnl: { fieldPath: 'data.list[].pnl' },
    })
  })

  it('必填字段缺失 → missing_required_field reject', () => {
    const { valid, rejects } = validateLeaderboardRows(
      [row({ headlinePnl: null })],
      ['headlinePnl']
    )
    expect(valid).toHaveLength(0)
    expect(rejects[0].reason).toBe('missing_required_field:headlinePnl')
  })

  it('同 exchangeTraderId 去重，保留更优（更低）rank', () => {
    const { valid } = validateLeaderboardRows([
      row({
        exchangeTraderId: 'dup',
        rank: 5,
        headlineMetricSources: {
          roi: { fieldPath: 'data.list[].roi', sourcePageOrdinal: 2 },
        },
      }),
      row({
        exchangeTraderId: 'dup',
        rank: 2,
        headlineMetricSources: {
          roi: { fieldPath: 'data.list[].roi', sourcePageOrdinal: 1 },
        },
      }),
    ])
    expect(valid).toHaveLength(1)
    expect(valid[0].rank).toBe(2)
    expect(valid[0].headlineMetricSources?.roi?.sourcePageOrdinal).toBe(1)
  })

  it('输出按 rank 升序排序', () => {
    const { valid } = validateLeaderboardRows([
      row({ exchangeTraderId: 'a', rank: 3 }),
      row({ exchangeTraderId: 'b', rank: 1 }),
      row({ exchangeTraderId: 'c', rank: 2 }),
    ])
    expect(valid.map((r) => r.rank)).toEqual([1, 2, 3])
  })
})

describe('validateStats', () => {
  it('roi clamp + mdd/winRate bound', () => {
    const { valid, nulledMetrics } = validateStats([stats({ roi: 5e9, mdd: 200, winRate: 150 })])
    // The nulled values are reported, not dropped unseen.
    expect(nulledMetrics).toEqual([
      { timeframe: valid[0].timeframe, metric: 'mdd', value: 200 },
      { timeframe: valid[0].timeframe, metric: 'win_rate', value: 150 },
    ])
    expect(validateStats([stats({ mdd: 100, winRate: 0 })]).nulledMetrics).toEqual([])
    expect(validateStats([stats({ mdd: null, winRate: null })]).nulledMetrics).toEqual([])
    expect(valid[0].roi).toBe(10000)
    expect(valid[0].mdd).toBeNull()
    expect(valid[0].winRate).toBeNull()
  })

  it('非法 timeframe → zod reject', () => {
    const { valid, rejects } = validateStats([stats({ timeframe: 45 as unknown as 30 })])
    expect(valid).toHaveLength(0)
    expect(rejects[0].reason).toMatch(/^zod:/)
  })

  it('必填缺失 → reject', () => {
    const { rejects } = validateStats([stats({ pnl: null })], ['pnl'])
    expect(rejects[0].reason).toBe('missing_required_field:pnl')
  })

  it('winPositions > totalPositions（不可能）→ null winPositions，保留 total', () => {
    const { valid } = validateStats([stats({ winPositions: 20, totalPositions: 10 })])
    expect(valid[0].winPositions).toBeNull()
    expect(valid[0].totalPositions).toBe(10)
  })

  it('winPositions ≤ totalPositions → 原样保留', () => {
    const { valid } = validateStats([stats({ winPositions: 6, totalPositions: 10 })])
    expect(valid[0].winPositions).toBe(6)
  })
})

describe('roiCrossCheckComparable', () => {
  const profile = '2026-11-25T12:00:00.000Z'
  it('compares reads up to 30 minutes apart, in either order', () => {
    expect(roiCrossCheckComparable('2026-11-25T11:30:00.000Z', profile)).toBe(true)
    expect(roiCrossCheckComparable('2026-11-25T12:29:59.000Z', profile)).toBe(true)
  })
  it('does not compare reads further apart (a live ROI moves in between)', () => {
    expect(roiCrossCheckComparable('2026-11-25T11:29:59.000Z', profile)).toBe(false)
    expect(roiCrossCheckComparable('2026-11-23T12:00:00.000Z', profile)).toBe(false)
  })
  it('does not compare without a usable board time', () => {
    expect(roiCrossCheckComparable(undefined, profile)).toBe(false)
    expect(roiCrossCheckComparable('not a time', profile)).toBe(false)
  })
  it('accepts the database text form of a timestamp', () => {
    expect(roiCrossCheckComparable('2026-11-25 11:50:00.123456+00', profile)).toBe(true)
  })
})

describe('roiCrossCheckOk', () => {
  it('任一为 null → null（无法判定）', () => {
    expect(roiCrossCheckOk(null, 50)).toBeNull()
    expect(roiCrossCheckOk(50, null)).toBeNull()
  })

  it('容差内 → true', () => {
    expect(roiCrossCheckOk(100, 103, 5)).toBe(true) // 3% 差 < 5%
  })

  it('容差外 → false', () => {
    expect(roiCrossCheckOk(100, 120, 5)).toBe(false) // 20% 差 > 5%
  })

  it('完全相等 → true', () => {
    expect(roiCrossCheckOk(42, 42)).toBe(true)
  })

  it('小数值用 scale=1 避免放大微小绝对差', () => {
    // headline=0.1, profile=0.2 → 绝对差 0.1，scale=max(0.1,0.2,1)=1 → 10% 差
    expect(roiCrossCheckOk(0.1, 0.2, 5)).toBe(false)
    expect(roiCrossCheckOk(0.1, 0.14, 5)).toBe(true) // 4% 差
  })
})

describe('validateLeaderboardRows identity merge annotation', () => {
  const board = [
    row({ exchangeTraderId: 'a', rank: 3, raw: { portfolio: 'a-2' } }),
    row({ exchangeTraderId: 'b', rank: 2, raw: { portfolio: 'b-1' } }),
    row({ exchangeTraderId: 'a', rank: 1, raw: { portfolio: 'a-1' } }),
    row({ exchangeTraderId: 'a', rank: 7, raw: { portfolio: 'a-3' } }),
  ]

  it('keeps the best rank per identity and hands the annotation every dropped row', () => {
    const calls: Array<[string, string[]]> = []
    const { valid } = validateLeaderboardRows(board, [], {
      annotateIdentityMerge: (kept, merged) => {
        calls.push([
          String(kept.raw.portfolio),
          merged.map((other) => String(other.raw.portfolio)).sort(),
        ])
        return { ...kept, headlineExtras: { merged: merged.length } }
      },
    })
    expect(valid.map((kept) => [kept.raw.portfolio, kept.headlineExtras])).toEqual([
      ['a-1', { merged: 2 }],
      ['b-1', { merged: 0 }],
    ])
    expect(calls.sort()).toEqual([
      ['a-1', ['a-2', 'a-3']],
      ['b-1', []],
    ])
  })

  it('is the plain dedupe without the option', () => {
    const plain = validateLeaderboardRows(board)
    expect(plain.valid.map((kept) => kept.raw.portfolio)).toEqual(['a-1', 'b-1'])
    expect(plain.valid.every((kept) => kept.headlineExtras === undefined)).toBe(true)
  })
})
