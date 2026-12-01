import { computeAntiGamingFlags } from '../anti-gaming'

describe('computeAntiGamingFlags', () => {
  describe('implausible_win_rate', () => {
    it('flags ≥98% win rate over a meaningful sample (≥30 trades)', () => {
      expect(computeAntiGamingFlags({ winRate: 98, tradesCount: 30 })).toContain(
        'implausible_win_rate'
      )
      expect(computeAntiGamingFlags({ winRate: 100, tradesCount: 500 })).toContain(
        'implausible_win_rate'
      )
    })

    it('does NOT flag small-sample luck (<30 trades) even at 100%', () => {
      // 5/5 wins = 100% but statistically meaningless — must not be flagged.
      expect(computeAntiGamingFlags({ winRate: 100, tradesCount: 5 })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: 100, tradesCount: 29 })).toEqual([])
    })

    it('does NOT flag realistic win rates', () => {
      expect(computeAntiGamingFlags({ winRate: 97.9, tradesCount: 200 })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: 65, tradesCount: 1000 })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: 0, tradesCount: 100 })).toEqual([])
    })

    it('does NOT flag when data is missing or non-finite (no false positives)', () => {
      expect(computeAntiGamingFlags({})).toEqual([])
      expect(computeAntiGamingFlags({ winRate: null, tradesCount: 100 })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: 99, tradesCount: null })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: NaN, tradesCount: 100 })).toEqual([])
      expect(computeAntiGamingFlags({ winRate: 99, tradesCount: Infinity })).toEqual([])
    })
  })

  describe('implausible_roi_drawdown (#785)', () => {
    it('flags ROI > 1000% with |max drawdown| < 2%', () => {
      expect(computeAntiGamingFlags({ roi: 1472, maxDrawdown: 0.01 })).toEqual([
        'implausible_roi_drawdown',
      ])
      expect(computeAntiGamingFlags({ roi: 8534.6, maxDrawdown: 1.52 })).toEqual([
        'implausible_roi_drawdown',
      ])
      expect(computeAntiGamingFlags({ roi: 1258, maxDrawdown: 0 })).toEqual([
        'implausible_roi_drawdown',
      ])
    })

    it('does NOT flag at or past the thresholds, or with a missing value', () => {
      expect(computeAntiGamingFlags({ roi: 1000, maxDrawdown: 0.5 })).toEqual([])
      expect(computeAntiGamingFlags({ roi: 5000, maxDrawdown: 2 })).toEqual([])
      expect(computeAntiGamingFlags({ roi: 5000, maxDrawdown: null })).toEqual([])
      expect(computeAntiGamingFlags({ roi: null, maxDrawdown: 0.5 })).toEqual([])
      expect(computeAntiGamingFlags({ roi: NaN, maxDrawdown: 0.5 })).toEqual([])
    })

    it('combines with the win-rate flag', () => {
      expect(
        computeAntiGamingFlags({ winRate: 99, tradesCount: 100, roi: 2000, maxDrawdown: 1 })
      ).toEqual(['implausible_win_rate', 'implausible_roi_drawdown'])
    })
  })
})
