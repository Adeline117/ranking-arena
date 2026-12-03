import {
  formatWeeklyRange,
  formatWeeklyWinRate,
  isWeeklyPodiumEligible,
  isWeeklyRoiCapped,
  isWeeklyRoiContradictory,
  weeklyTraderHref,
} from './weekly-format'
import { formatPnlWithUnit, formatROI } from '@/lib/utils/format'

describe('weekly ranking display formatting', () => {
  it('uses deterministic number formatting instead of the host locale', () => {
    expect(formatWeeklyWinRate(60.52)).toBe('60.5%')
    // #875: whole win rates keep ".0" so "64%" never sits next to "58.3%".
    expect(formatWeeklyWinRate(64)).toBe('64.0%')
    expect(formatWeeklyWinRate(58.3)).toBe('58.3%')
    expect(formatWeeklyWinRate(0)).toBe('0.0%')
    expect(formatWeeklyWinRate(100)).toBe('100.0%')
    expect(formatWeeklyWinRate(null)).toBe('—')
  })

  it('shows weekly ROI and PnL with the site-wide rule (#826)', () => {
    // Was "+2,241.86%" here while the homepage showed "+1178%" for the same scale.
    expect(formatROI(2241.86)).toBe('+2,242%')
    expect(formatROI(93.55)).toBe('+93.6%')
    expect(formatPnlWithUnit(12_345, 'USDT')).toBe('+12.3K USDT')
    expect(formatPnlWithUnit(350.94, 'USDT')).toBe('+350.94 USDT')
  })

  it('keeps the UTC week boundary stable across equivalent offsets', () => {
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'en')).toBe('Jul 10 – Jul 16')
    expect(formatWeeklyRange('2026-07-15T17:30:00-07:00', 'en')).toBe('Jul 10 – Jul 16')
  })

  it('uses an explicit locale for every supported app language', () => {
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'zh')).toBe('7月10日 – 7月16日')
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'ja')).toBe('7月10日 – 7月16日')
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'ko')).toBe('7월 10일 – 7월 16일')
  })

  it('rejects a missing or invalid snapshot timestamp', () => {
    expect(formatWeeklyRange(null, 'en')).toBeNull()
    expect(formatWeeklyRange('not-a-date', 'en')).toBeNull()
  })

  it('keeps the complete exchange-account identity in weekly trader links', () => {
    expect(weeklyTraderHref('shared/id', 'bybit futures')).toBe(
      '/trader/shared%2Fid?platform=bybit%20futures'
    )
    expect(weeklyTraderHref('shared-id', 'binance_futures')).not.toBe(
      weeklyTraderHref('shared-id', 'bybit_futures')
    )
  })
})

describe('weekly podium eligibility (#785)', () => {
  it('reads a ROI at or above 10,000% as capped', () => {
    expect(isWeeklyRoiCapped(10_000)).toBe(true)
    expect(isWeeklyRoiCapped(12_345)).toBe(true)
    expect(isWeeklyRoiCapped(9_999.99)).toBe(false)
    expect(isWeeklyRoiCapped(Number.NaN)).toBe(false)
  })

  it('needs ROI below the cap and a known PnL of at least $1,000', () => {
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: 1_000 } })).toBe(true)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: 999.99 } })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 10_000, pnl: { value: 50_000 } })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: null })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: Number.NaN } })).toBe(false)
    // #821: a negative ROI cannot pair with a profit, whatever its size.
    expect(isWeeklyPodiumEligible({ roi: -5, pnl: { value: 2_000 } })).toBe(false)
  })
})

describe('weekly ROI/PnL contradiction (#821)', () => {
  it('flags a week whose ROI and PnL have opposite signs', () => {
    expect(isWeeklyRoiContradictory({ roi: 10_000, pnl: { value: -14_100 } })).toBe(true)
    expect(isWeeklyRoiContradictory({ roi: 996.62, pnl: { value: -10.6 } })).toBe(true)
    expect(isWeeklyRoiContradictory({ roi: -5, pnl: { value: 2_000 } })).toBe(true)
  })

  it('keeps same-sign, zero and unknown-PnL weeks', () => {
    expect(isWeeklyRoiContradictory({ roi: 10_000, pnl: { value: 3_400 } })).toBe(false)
    expect(isWeeklyRoiContradictory({ roi: 120, pnl: { value: 0 } })).toBe(false)
    expect(isWeeklyRoiContradictory({ roi: 120, pnl: null })).toBe(false)
  })
})
