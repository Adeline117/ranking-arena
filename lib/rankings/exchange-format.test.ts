import { formatExchangePercent, formatExchangeTraderCount } from './exchange-format'
import { formatPnlWithUnit, formatROI } from '@/lib/utils/format'

describe('exchange ranking display formatting', () => {
  it('formats exchange ROI with the site-wide rule (#826)', () => {
    expect(formatROI(9396.99)).toBe('+9,397%')
    expect(formatROI(-12.34)).toBe('-12.3%')
    expect(formatROI(null)).toBe('—')
  })

  it('never shows a non-zero ROI as a signed 0% (#822)', () => {
    expect(formatROI(0.02)).toBe('+0.02%')
    expect(formatROI(0.0049)).toBe('+0.005%')
    expect(formatROI(-0.01)).toBe('-0.01%')
    expect(formatROI(0.05)).toBe('+0.1%')
    // A measured zero stays a plain, unsigned 0%; missing stays "—".
    expect(formatROI(0)).toBe('0%')
    expect(formatROI(Number.NaN)).toBe('—')
  })

  it('keeps unsigned shares locale-independent', () => {
    expect(formatExchangePercent(61.25)).toBe('61.3%')
    // #875: one decimal everywhere, so "2%" / "23%" no longer sit next to "2.1%".
    expect(formatExchangePercent(2)).toBe('2.0%')
    expect(formatExchangePercent(23)).toBe('23.0%')
    expect(formatExchangePercent(2.1)).toBe('2.1%')
    expect(formatExchangePercent(100)).toBe('100.0%')
    // #822: a non-zero share is never shown as zero.
    expect(formatExchangePercent(0.02)).toBe('<0.1%')
    expect(formatExchangePercent(0)).toBe('0.0%')
    expect(formatExchangePercent(null)).toBe('—')
  })

  it('uses one deterministic format for money and trader counts', () => {
    expect(formatPnlWithUnit(12_345, 'USDT')).toBe('+12.3K USDT')
    expect(formatExchangeTraderCount(12_345)).toBe('12,345')
  })
})
