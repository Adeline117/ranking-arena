import {
  formatVerifiedPnl,
  parsePnlCurrency,
  PNL_SETTLEMENT_CURRENCIES,
  publishedPnlCurrency,
} from '../pnl-currency'

describe('pnl-currency (#802)', () => {
  it('accepts exactly the four registry units', () => {
    expect(PNL_SETTLEMENT_CURRENCIES).toEqual(['USDT', 'USDC', 'USDx', 'USD'])
    for (const unit of PNL_SETTLEMENT_CURRENCIES) expect(parsePnlCurrency(unit)).toBe(unit)
    for (const other of ['usdt', 'USDX', 'BTC', '', '$', null, undefined, 1]) {
      expect(parsePnlCurrency(other)).toBeNull()
    }
  })

  it('formats with the unit as a suffix and never with "$"', () => {
    expect(formatVerifiedPnl(82_200, 'USDT')).toBe('+82.2K USDT')
    expect(formatVerifiedPnl(-1_250_000, 'USD')).toBe('-1.25M USD')
    expect(formatVerifiedPnl(950, 'USDC')).toBe('+950.00 USDC')
    expect(formatVerifiedPnl(0, 'USDx')).toBe('+0.00 USDx')
    for (const value of [formatVerifiedPnl(82_200, 'USDT'), formatVerifiedPnl(-3, 'USD')]) {
      expect(value).not.toContain('$')
    }
  })

  it('renders "—" without a verified unit or a finite value', () => {
    expect(formatVerifiedPnl(82_200, null)).toBe('—')
    expect(formatVerifiedPnl(82_200, 'BTC')).toBe('—')
    expect(formatVerifiedPnl(null, 'USDT')).toBe('—')
    expect(formatVerifiedPnl(Number.POSITIVE_INFINITY, 'USDT')).toBe('—')
  })

  it('drops a currency that has no PnL next to it', () => {
    expect(publishedPnlCurrency(10, 'USDT')).toBe('USDT')
    expect(publishedPnlCurrency(null, 'USDT')).toBeNull()
    expect(publishedPnlCurrency(Number.NaN, 'USDT')).toBeNull()
    expect(publishedPnlCurrency(10, 'EUR')).toBeNull()
  })
})
