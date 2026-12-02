import {
  formatExchangeMoney,
  formatExchangePercent,
  formatExchangeTraderCount,
} from './exchange-format'

describe('exchange ranking display formatting', () => {
  it('keeps percentages independent from the browser locale', () => {
    expect(formatExchangePercent(9396.99, true)).toBe('+9,397%')
    expect(formatExchangePercent(-12.34, true)).toBe('-12.3%')
    expect(formatExchangePercent(null)).toBe('—')
  })

  it('never shows a non-zero value as a signed 0% (#822)', () => {
    expect(formatExchangePercent(0.02, true)).toBe('+0.02%')
    expect(formatExchangePercent(0.0049, true)).toBe('+0.005%')
    expect(formatExchangePercent(-0.01, true)).toBe('-0.01%')
    expect(formatExchangePercent(0.05, true)).toBe('+0.1%')
    // A measured zero stays a plain, unsigned 0%; missing stays "—".
    expect(formatExchangePercent(0, true)).toBe('0%')
    expect(formatExchangePercent(Number.NaN, true)).toBe('—')
  })

  it('uses one deterministic format for money and trader counts', () => {
    expect(formatExchangeMoney(12_345, 'USDT')).toBe('+12.3K USDT')
    expect(formatExchangeTraderCount(12_345)).toBe('12,345')
  })
})
