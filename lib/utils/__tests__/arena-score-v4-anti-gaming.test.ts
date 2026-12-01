/**
 * #785 anti-gaming options of the v4 batch scorer: small-capital confidence
 * cap, implausible ROI/drawdown neutral drawdown, and the display mapping
 * weight. All default off; the signed v4/v5 contracts never read them.
 */
import {
  ARENA_ANTI_GAMING_CONFIG,
  ARENA_V4_CONFIG,
  computeArenaScoresV4,
  computeArenaScoresV4WithOptions,
  computeArenaScoresV5,
  hasImplausibleRoiDrawdown,
  hasSmallImpliedCapital,
  impliedCapitalUsd,
  type ArenaScoreV4Options,
  type TraderScoreInputV4,
} from '../arena-score'

const publication: ArenaScoreV4Options = {
  zeroRiskMetricsAreKnown: true,
  missingRiskPolicy: 'zero',
  neutralDrawdownInputs: true,
}

const base: TraderScoreInputV4 = {
  roi: 200,
  pnl: 90_000,
  maxDrawdown: 20,
  winRate: 70,
  sharpeRatio: 2,
  profitFactor: 2,
  tradesCount: 400,
  source: 'binance_futures',
}

const filler: TraderScoreInputV4[] = Array.from({ length: 40 }, (_, i) => ({
  ...base,
  roi: 5 + i * 10,
  pnl: 5_000 + i * 2_000,
  maxDrawdown: 3 + i * 2,
  winRate: 40 + i,
  sharpeRatio: 0.2 + i * 0.05,
}))

describe('impliedCapitalUsd / hasSmallImpliedCapital', () => {
  it('is PnL / (ROI/100) only when ROI > 0 and PnL > 0', () => {
    expect(impliedCapitalUsd(8535, 42_700)).toBeCloseTo(500.3, 1)
    expect(impliedCapitalUsd(100, 2_000)).toBe(2_000)
    expect(impliedCapitalUsd(0, 2_000)).toBeNull()
    expect(impliedCapitalUsd(-10, 2_000)).toBeNull()
    expect(impliedCapitalUsd(10, -2_000)).toBeNull()
    expect(impliedCapitalUsd(10, 0)).toBeNull()
    expect(impliedCapitalUsd(10, null)).toBeNull()
    expect(impliedCapitalUsd(Number.NaN, 10)).toBeNull()
  })

  it('flags capital strictly below $1,000', () => {
    expect(hasSmallImpliedCapital(1472, 7_400)).toBe(true) // ~$503
    expect(hasSmallImpliedCapital(100, 1_000)).toBe(false) // exactly $1,000
    expect(hasSmallImpliedCapital(100, 999)).toBe(true)
    expect(hasSmallImpliedCapital(-50, -400)).toBe(false) // losses: no cap
  })
})

describe('hasImplausibleRoiDrawdown', () => {
  it('needs ROI > 1000% and a present |drawdown| < 2%', () => {
    expect(hasImplausibleRoiDrawdown(1472, 0.01)).toBe(true)
    expect(hasImplausibleRoiDrawdown(1472, 0)).toBe(true)
    expect(hasImplausibleRoiDrawdown(1472, -1.5)).toBe(true)
    expect(hasImplausibleRoiDrawdown(1000, 0.01)).toBe(false) // not above 1000
    expect(hasImplausibleRoiDrawdown(1472, 2)).toBe(false) // not below 2
    expect(hasImplausibleRoiDrawdown(1472, null)).toBe(false)
  })
})

describe('smallCapitalConfidenceCap', () => {
  // Same row, high confidence otherwise (many trades, all risk metrics present).
  const small: TraderScoreInputV4 = { ...base, roi: 8535, pnl: 42_700 } // ~$500 capital
  const large: TraderScoreInputV4 = { ...base, roi: 8535, pnl: 4_270_000 } // ~$50K capital

  it('caps confidence at 0.6 for small implied capital; the row stays scored', () => {
    const [off] = computeArenaScoresV4WithOptions([small, ...filler], '90D', publication)
    const [on] = computeArenaScoresV4WithOptions([small, ...filler], '90D', {
      ...publication,
      smallCapitalConfidenceCap: true,
    })
    expect(off.confidence).toBeGreaterThan(ARENA_ANTI_GAMING_CONFIG.SMALL_CAPITAL_MAX_CONFIDENCE)
    expect(on.confidence).toBe(ARENA_ANTI_GAMING_CONFIG.SMALL_CAPITAL_MAX_CONFIDENCE)
    expect(on.quality).toBe(off.quality)
    expect(on.totalScore).toBeLessThan(off.totalScore)
    expect(on.totalScore).toBeGreaterThan(0)
  })

  it('leaves large-capital, losing, and already-low-confidence rows alone', () => {
    const losing: TraderScoreInputV4 = { ...base, roi: -40, pnl: -200 }
    const lowConf: TraderScoreInputV4 = {
      ...base,
      roi: 500,
      pnl: 2_000, // $400 capital
      tradesCount: 1,
      sharpeRatio: null,
      profitFactor: null,
      winRate: null,
      maxDrawdown: null,
    }
    const rows = [large, losing, lowConf, ...filler]
    const off = computeArenaScoresV4WithOptions(rows, '90D', publication)
    const on = computeArenaScoresV4WithOptions(rows, '90D', {
      ...publication,
      smallCapitalConfidenceCap: true,
    })
    expect(on[0]).toEqual(off[0])
    expect(on[1]).toEqual(off[1])
    expect(off[2].confidence).toBeLessThan(0.6)
    expect(on[2]).toEqual(off[2])
  })
})

describe('implausibleRoiDrawdownNeutral', () => {
  const suspicious: TraderScoreInputV4 = { ...base, roi: 1472, pnl: 7_400, maxDrawdown: 0.01 }

  it('scores the drawdown neutrally: factor null, weight out, not counted for confidence', () => {
    const [off] = computeArenaScoresV4WithOptions([suspicious, ...filler], '90D', publication)
    const [on] = computeArenaScoresV4WithOptions([suspicious, ...filler], '90D', {
      ...publication,
      implausibleRoiDrawdownNeutral: true,
    })
    expect(off.factors.drawdown).toBe(1) // best drawdown in the cohort
    expect(on.factors.drawdown).toBeNull()
    const f = on.factors
    expect(on.quality).toBeCloseTo(
      (0.3 * f.pnl + 0.2 * f.roi + 0.2 * f.sharpe! + 0.1 * f.consistency!) / 0.8,
      2
    )
    expect(on.confidence).toBeLessThan(off.confidence)
    expect(on.totalScore).toBeLessThan(off.totalScore)
  })

  it('is the same treatment as maxDrawdownNeutral and leaves the others drawdown cohort', () => {
    const viaFlag = computeArenaScoresV4WithOptions(
      [{ ...suspicious, maxDrawdownNeutral: true }, ...filler],
      '90D',
      publication
    )
    const viaRule = computeArenaScoresV4WithOptions([suspicious, ...filler], '90D', {
      ...publication,
      implausibleRoiDrawdownNeutral: true,
    })
    expect(viaRule).toEqual(viaFlag)
  })

  it('does not touch rows outside the rule', () => {
    const normal: TraderScoreInputV4 = { ...base, roi: 900, maxDrawdown: 0.5 }
    const rows = [normal, ...filler]
    expect(
      computeArenaScoresV4WithOptions(rows, '90D', {
        ...publication,
        implausibleRoiDrawdownNeutral: true,
      })
    ).toEqual(computeArenaScoresV4WithOptions(rows, '90D', publication))
  })
})

describe('displayPct', () => {
  it('defaults to ARENA_V4_CONFIG.DISPLAY_PCT', () => {
    const rows = [base, ...filler]
    expect(
      computeArenaScoresV4WithOptions(rows, '90D', {
        ...publication,
        displayPct: ARENA_V4_CONFIG.DISPLAY_PCT,
      })
    ).toEqual(computeArenaScoresV4WithOptions(rows, '90D', publication))
  })

  it('a lower weight spreads the top of a large cohort apart and keeps the order', () => {
    // A large cohort: the top 31 all sit above the 97th percentile, so the
    // percentile term alone squeezes them together.
    const rows: TraderScoreInputV4[] = Array.from({ length: 1_000 }, (_, i) => ({
      ...base,
      roi: 1 + ((i * 37) % 1_000),
      pnl: 1_200 + ((i * 7_919) % 1_000) * 300,
      maxDrawdown: 1 + ((i * 13) % 90),
      winRate: 30 + ((i * 17) % 60),
      sharpeRatio: ((i * 29) % 300) / 100,
      tradesCount: 10 + ((i * 11) % 500),
    }))
    const old = computeArenaScoresV4WithOptions(rows, '90D', publication)
    const neu = computeArenaScoresV4WithOptions(rows, '90D', { ...publication, displayPct: 0.4 })
    const order = (r: typeof old) =>
      r
        .map((x, i) => [x.totalScore, i] as const)
        .sort((a, b) => b[0] - a[0] || a[1] - b[1])
        .map(([, i]) => i)
    expect(order(neu)).toEqual(order(old))
    const top31 = (r: typeof old) =>
      r
        .map((x) => x.totalScore)
        .sort((a, b) => b - a)
        .slice(0, 31)
    const spread = (xs: number[]) => xs[0] - xs[xs.length - 1]
    expect(spread(top31(neu))).toBeGreaterThan(spread(top31(old)) * 1.5)
    // The maximum composite still maps to 100.
    expect(Math.max(...neu.map((x) => x.totalScore))).toBe(100)
  })

  it('rejects an out-of-range weight', () => {
    for (const displayPct of [0, -0.1, 1.5, Number.NaN]) {
      expect(() =>
        computeArenaScoresV4WithOptions([base, ...filler], '90D', { ...publication, displayPct })
      ).toThrow(RangeError)
    }
  })
})

describe('signed contracts are unchanged', () => {
  it('computeArenaScoresV4 / V5 ignore the anti-gaming inputs entirely', () => {
    const rows = [{ ...base, roi: 1472, pnl: 7_400, maxDrawdown: 0.01 }, ...filler]
    expect(computeArenaScoresV4(rows, '90D')).toEqual(
      computeArenaScoresV4WithOptions(rows, '90D', {
        zeroRiskMetricsAreKnown: false,
        missingRiskPolicy: 'renormalize',
        neutralDrawdownInputs: false,
      })
    )
    expect(computeArenaScoresV5(rows, '90D')).toEqual(
      computeArenaScoresV4WithOptions(rows, '90D', {
        zeroRiskMetricsAreKnown: true,
        missingRiskPolicy: 'renormalize',
        neutralDrawdownInputs: false,
      })
    )
  })
})
