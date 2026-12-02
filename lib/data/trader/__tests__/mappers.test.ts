jest.mock('@/lib/constants/exchanges', () => ({
  SOURCE_TYPE_MAP: { binance_futures: 'futures', hyperliquid: 'web3' },
}))

import {
  normalizePeriod,
  normalizeWinRate,
  publishedWinRatePercent,
  normalizeScoreConfidence,
  getSourceAliases,
  mapLeaderboardRow,
  mapV1Snapshot,
  mapV2Snapshot,
} from '../mappers'

describe('normalizePeriod', () => {
  it('7D/30D/90D（大小写不敏感）', () => {
    expect(normalizePeriod('7d')).toBe('7D')
    expect(normalizePeriod('30D')).toBe('30D')
    expect(normalizePeriod('90d')).toBe('90D')
  })
  it('null/未知 → 90D 兜底', () => {
    expect(normalizePeriod(null)).toBe('90D')
    expect(normalizePeriod('weird')).toBe('90D')
  })
})

describe('normalizeWinRate（ratio↔percentage 单位）', () => {
  it('≤1 视为 ratio → ×100', () => {
    expect(normalizeWinRate(0.5)).toBe(50)
    expect(normalizeWinRate(0.01)).toBe(1)
    expect(normalizeWinRate(1)).toBe(100) // 边界：1 当 ratio → 100%
  })
  it('>1 视为已是百分比 → 原样', () => {
    expect(normalizeWinRate(55)).toBe(55)
    expect(normalizeWinRate(99.9)).toBe(99.9)
  })
  it('clamp 到 0-100', () => {
    expect(normalizeWinRate(150)).toBe(100)
  })
  it('null → null', () => {
    expect(normalizeWinRate(null)).toBeNull()
    expect(normalizeWinRate(undefined)).toBeNull()
  })
})

describe('normalizeScoreConfidence', () => {
  it('preserves current confidence labels including insufficient', () => {
    expect(normalizeScoreConfidence('full')).toBe('full')
    expect(normalizeScoreConfidence('partial')).toBe('partial')
    expect(normalizeScoreConfidence('minimal')).toBe('minimal')
    expect(normalizeScoreConfidence('insufficient')).toBe('insufficient')
  })

  it('normalizes bounded legacy numeric values', () => {
    expect(normalizeScoreConfidence(80)).toBe('full')
    expect(normalizeScoreConfidence('50')).toBe('partial')
    expect(normalizeScoreConfidence(0)).toBe('minimal')
  })

  it.each([
    null,
    undefined,
    '',
    '  ',
    ' 50',
    '0x50',
    '1e2',
    '+80',
    'unknown',
    false,
    {},
    Number.NaN,
    -1,
    101,
  ])('keeps invalid confidence %p unknown', (value) => {
    expect(normalizeScoreConfidence(value)).toBeNull()
  })
})

describe('getSourceAliases（遗留源名映射）', () => {
  it('已知平台 → 别名数组（含旧名）', () => {
    expect(getSourceAliases('binance_futures')).toEqual(['binance', 'binance_futures'])
    expect(getSourceAliases('okx_web3')).toEqual(['okx', 'okx_web3'])
  })
  it('未知平台 → [platform] 兜底', () => {
    expect(getSourceAliases('brandnew')).toEqual(['brandnew'])
  })
})

describe('v1 vs v2 ROI 单位（关键：v1 是 ratio×100，v2 已是 %）', () => {
  it('mapV1Snapshot：roi 是 ratio → ×100', () => {
    // v1 存 0.5 = 50%
    expect(mapV1Snapshot({ roi: 0.5 }, '30D').roi).toBe(50)
    expect(mapV1Snapshot({ roi: 2 }, '30D').roi).toBe(200)
  })
  it('mapV2Snapshot：roi_pct 已是百分比 → 原样', () => {
    // v2 存 50 = 50%
    expect(mapV2Snapshot({ roi_pct: 50 }).roi).toBe(50)
  })
  it('mapLeaderboardRow：roi 已是百分比 → 原样', () => {
    expect(mapLeaderboardRow({ roi: 50 }).roi).toBe(50)
  })
})

describe('mapLeaderboardRow — 列名兼容 + 字段映射', () => {
  it('胜率口径只跟着有值的胜率走 (#630)', () => {
    expect(
      mapLeaderboardRow({ win_rate: 60, win_rate_basis: 'profitable_days' }).winRateBasis
    ).toBe('profitable_days')
    expect(mapLeaderboardRow({ win_rate: 60, win_rate_basis: null }).winRateBasis).toBeNull()
    expect(
      mapLeaderboardRow({ win_rate: null, win_rate_basis: 'profitable_days' }).winRateBasis
    ).toBeNull()
  })

  it('结算币种只在核验过且有 PnL 时带出 (#802)', () => {
    expect(mapLeaderboardRow({ pnl: 82_200, pnl_currency: 'USDT' }).pnlCurrency).toBe('USDT')
    expect(mapLeaderboardRow({ pnl: 82_200, pnl_currency: null }).pnlCurrency).toBeNull()
    expect(mapLeaderboardRow({ pnl: 82_200, pnl_currency: 'BTC' }).pnlCurrency).toBeNull()
    expect(mapLeaderboardRow({ pnl: null, pnl_currency: 'USDT' }).pnlCurrency).toBeNull()
  })

  it('兼容 source/platform 两种列名', () => {
    expect(mapLeaderboardRow({ source: 'binance_futures' }).platform).toBe('binance_futures')
    expect(mapLeaderboardRow({ platform: 'hyperliquid' }).platform).toBe('hyperliquid')
  })

  it('兼容 source_trader_id/trader_key', () => {
    expect(mapLeaderboardRow({ source_trader_id: 'abc' }).traderKey).toBe('abc')
    expect(mapLeaderboardRow({ trader_key: 'xyz' }).traderKey).toBe('xyz')
  })

  it('period 从 period 或 season_id 归一化', () => {
    expect(mapLeaderboardRow({ season_id: '7d' }).period).toBe('7D')
    expect(mapLeaderboardRow({ period: '30D' }).period).toBe('30D')
  })

  it('sourceType 从 SOURCE_TYPE_MAP 推导', () => {
    expect(mapLeaderboardRow({ platform: 'hyperliquid' }).sourceType).toBe('web3')
  })

  it('web3_bot 平台 → traderType=bot', () => {
    expect(mapLeaderboardRow({ platform: 'web3_bot' }).traderType).toBe('bot')
  })

  it('数值型 score_completeness → 置信度字符串（≥80 full/≥50 partial/else minimal）', () => {
    expect(mapLeaderboardRow({ score_completeness: 90 }).scoreConfidence).toBe('full')
    expect(mapLeaderboardRow({ score_completeness: 60 }).scoreConfidence).toBe('partial')
    expect(mapLeaderboardRow({ score_completeness: 30 }).scoreConfidence).toBe('minimal')
  })

  it('字符串型 score_completeness → 已知标签保留', () => {
    expect(mapLeaderboardRow({ score_completeness: 'full' }).scoreConfidence).toBe('full')
    expect(mapLeaderboardRow({ score_completeness: 'insufficient' }).scoreConfidence).toBe(
      'insufficient'
    )
    expect(mapLeaderboardRow({ score_completeness: 'corrupt' }).scoreConfidence).toBeNull()
  })

  it('null 字段 → null（不崩、不 NaN）', () => {
    const t = mapLeaderboardRow({})
    expect(t.roi).toBeNull()
    expect(t.pnl).toBeNull()
    expect(t.arenaScore).toBeNull()
    expect(t.isOutlier).toBe(false)
  })

  it('is_outlier 严格 === true', () => {
    expect(mapLeaderboardRow({ is_outlier: true }).isOutlier).toBe(true)
    expect(mapLeaderboardRow({ is_outlier: 'true' }).isOutlier).toBe(false) // 非严格 true
  })
})

describe('publishedWinRatePercent (ranking rows are already percent)', () => {
  it('keeps small real win rates instead of reading them as ratios', () => {
    expect(publishedWinRatePercent(0.5)).toBe(0.5)
    expect(publishedWinRatePercent(1)).toBe(1)
    expect(publishedWinRatePercent(0)).toBe(0)
    expect(publishedWinRatePercent(62.5)).toBe(62.5)
    expect(publishedWinRatePercent('55')).toBe(55)
  })

  it('is unknown for missing or out-of-range values, never clamped into range', () => {
    for (const value of [null, undefined, Number.NaN, -1, 100.01, 'abc']) {
      expect(publishedWinRatePercent(value)).toBeNull()
    }
  })

  it('is what a ranking row maps through', () => {
    const base = { source: 'binance_futures', source_trader_id: 't', season_id: '90D', rank: 1 }
    expect(mapLeaderboardRow({ ...base, win_rate: 0.5 }).winRate).toBe(0.5)
    expect(mapLeaderboardRow({ ...base, win_rate: 60 }).winRate).toBe(60)
    expect(mapLeaderboardRow({ ...base, win_rate: null }).winRate).toBeNull()
  })
})
