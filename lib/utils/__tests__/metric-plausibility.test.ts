import { isContradictoryDrawdown, isContradictoryWinRate } from '../metric-plausibility'

describe('isContradictoryWinRate', () => {
  it('flags a 0 win rate on a profitable window', () => {
    expect(isContradictoryWinRate(0, 1234)).toBe(true)
    expect(isContradictoryWinRate('0', 0.01)).toBe(true)
  })

  it('keeps a 0 win rate on a losing, flat, or unknown-PnL window', () => {
    expect(isContradictoryWinRate(0, -50)).toBe(false)
    expect(isContradictoryWinRate(0, 0)).toBe(false)
    expect(isContradictoryWinRate(0, null)).toBe(false)
    expect(isContradictoryWinRate(0, undefined)).toBe(false)
    expect(isContradictoryWinRate(0, Number.NaN)).toBe(false)
  })

  it('never flags a non-zero or missing win rate', () => {
    expect(isContradictoryWinRate(0.4, 100)).toBe(false)
    expect(isContradictoryWinRate(55, 100)).toBe(false)
    expect(isContradictoryWinRate(null, 100)).toBe(false)
    expect(isContradictoryWinRate(undefined, 100)).toBe(false)
    expect(isContradictoryWinRate('', 100)).toBe(false)
  })
})

describe('isContradictoryDrawdown', () => {
  it('flags a 0 drawdown when PnL or ROI is negative, regardless of sign', () => {
    expect(isContradictoryDrawdown(0, -10, null)).toBe(true)
    expect(isContradictoryDrawdown(-0, null, -2.5)).toBe(true)
    expect(isContradictoryDrawdown('0', 5, -1)).toBe(true)
  })

  it('keeps a 0 drawdown on a non-losing or unknown window', () => {
    expect(isContradictoryDrawdown(0, 10, 3)).toBe(false)
    expect(isContradictoryDrawdown(0, 0, 0)).toBe(false)
    expect(isContradictoryDrawdown(0, null, null)).toBe(false)
  })

  it('never flags a non-zero or missing drawdown', () => {
    expect(isContradictoryDrawdown(-12.5, -10, -1)).toBe(false)
    expect(isContradictoryDrawdown(12.5, -10, -1)).toBe(false)
    expect(isContradictoryDrawdown(null, -10, -1)).toBe(false)
    expect(isContradictoryDrawdown(Number.NaN, -10, -1)).toBe(false)
  })
})
