/**
 * The curve's roi is cumulative since the window start, so copying from a
 * later day compounds as (1+E)/(1+S) - 1 rather than E - S.
 */
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

import { simulateCopyTrade } from '../CopyTradeSimulator'

const curve = (...rois: number[]) =>
  rois.map((roi, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, roi }))

describe('simulateCopyTrade', () => {
  it('matches the plain return when copying from the window start', () => {
    const sim = simulateCopyTrade(curve(0, 10, 80), 0, 1000)
    expect(sim?.returnPct).toBeCloseTo(80)
    expect(sim?.finalValue).toBeCloseTo(1800)
  })

  it('compounds from a later start instead of subtracting returns', () => {
    // +50% → +80% is 1.8 / 1.5 = +20%, not +30%.
    const sim = simulateCopyTrade(curve(0, 50, 80), 1, 1000)
    expect(sim?.returnPct).toBeCloseTo(20)
    expect(sim?.finalValue).toBeCloseTo(1200)
    expect(sim?.profit).toBeCloseTo(200)
    expect(sim?.portfolioCurve.map((p) => p.value)).toEqual([
      expect.closeTo(1000),
      expect.closeTo(1200),
    ])
  })

  it('handles a drawdown start', () => {
    // -20% → +20% is 1.2 / 0.8 = +50%.
    expect(simulateCopyTrade(curve(0, -20, 20), 1, 1000)?.returnPct).toBeCloseTo(50)
  })

  it('gives no result when start equity is not positive or the curve is too short', () => {
    expect(simulateCopyTrade(curve(0, -100, 20), 1, 1000)).toBeNull()
    expect(simulateCopyTrade(curve(5), 0, 1000)).toBeNull()
    expect(simulateCopyTrade(null, 0, 1000)).toBeNull()
  })
})
