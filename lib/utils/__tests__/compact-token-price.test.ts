import { COMPACT_TOKEN_PRICE_MAX_CHARS, formatCompactTokenPrice } from '../compact-token-price'
import { formatTokenPrice } from '../format'

describe('formatCompactTokenPrice (#875 phone market price column)', () => {
  it('is the shared token price whenever that already fits', () => {
    expect(formatCompactTokenPrice(0.0000072)).toBe('$0.000007200')
    expect(formatCompactTokenPrice(3641.73)).toBe('$3,641.73')
    expect(formatCompactTokenPrice(115000)).toBe('$115,000')
    expect(formatCompactTokenPrice(0.8994)).toBe('$0.8994')
    expect(formatCompactTokenPrice(66.9)).toBe('$66.90')
    expect(formatCompactTokenPrice(0)).toBe('$0.00')
    for (const price of [0.0000072, 3641.73, 115000, 0.8994, 66.9, 0]) {
      expect(formatCompactTokenPrice(price)).toBe(formatTokenPrice(price))
    }
  })

  it('gives up a significant digit instead of overflowing below $0.000001', () => {
    // formatTokenPrice gives the 13-character "$0.0000007200".
    expect(formatTokenPrice(0.00000072)).toHaveLength(13)
    expect(formatCompactTokenPrice(0.00000072)).toBe('$0.000000720')
    expect(formatCompactTokenPrice(0.000000072)).toBe('$0.000000072')
    expect(formatCompactTokenPrice(0.0000000072)).toBe('$0.000000007')
  })

  it('switches to scientific notation when even one digit does not fit', () => {
    expect(formatCompactTokenPrice(0.00000000072)).toBe('$7.20e-10')
    expect(formatCompactTokenPrice(7.2e-15)).toBe('$7.20e-15')
  })

  it('drops cents, then uses a suffix, for very large prices', () => {
    expect(formatCompactTokenPrice(1_234_567.89)).toBe('$1,234,568')
    expect(formatCompactTokenPrice(99_999.99)).toBe('$99,999.99')
    expect(formatCompactTokenPrice(12_345_678_901.5)).toBe('$12.35B')
    expect(formatCompactTokenPrice(5e13)).toBe('$50.00T')
  })

  it('never returns more characters than the column holds', () => {
    const prices = [0.00000072, 0.0000072, 3641.73, 115000]
    for (let exponent = -18; exponent <= 15; exponent++) {
      for (const mantissa of [1, 1.2345678, 7.2, 9.9999999]) {
        prices.push(mantissa * 10 ** exponent)
      }
    }
    for (const price of prices) {
      const text = formatCompactTokenPrice(price)
      expect(text.length).toBeLessThanOrEqual(COMPACT_TOKEN_PRICE_MAX_CHARS)
      expect(text.startsWith('$')).toBe(true)
    }
  })

  it('shows missing and non-finite prices as unknown', () => {
    expect(formatCompactTokenPrice(null)).toBe('—')
    expect(formatCompactTokenPrice(undefined)).toBe('—')
    expect(formatCompactTokenPrice(Number.NaN)).toBe('—')
    expect(formatCompactTokenPrice(Number.POSITIVE_INFINITY)).toBe('—')
  })
})
