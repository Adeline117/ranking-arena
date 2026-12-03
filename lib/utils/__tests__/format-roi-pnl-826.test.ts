import {
  formatPnL,
  formatPnlMagnitude,
  formatPnlWithUnit,
  formatROI,
  ROI_DISPLAY_CAP_PCT,
} from '../format'
import { formatVerifiedPnl } from '../pnl-currency'

/**
 * #826: one ROI / PnL number rule for every surface. These cases pin the step
 * boundaries so a surface can never again show "+1178%" next to "+1.2K%".
 */
describe('formatROI (#826 rule)', () => {
  it('shows one decimal below 1,000%', () => {
    expect(formatROI(93.55)).toBe('+93.6%')
    expect(formatROI(458.4)).toBe('+458.4%')
    expect(formatROI(5)).toBe('+5.0%')
    expect(formatROI(-12.34)).toBe('-12.3%')
    expect(formatROI(999.9)).toBe('+999.9%')
  })

  it('rounds 999.95% up into the integer step, never "1000.0%"', () => {
    expect(formatROI(999.95)).toBe('+1,000%')
    expect(formatROI(-999.96)).toBe('-1,000%')
  })

  it('shows a thousands-separated integer from 1,000% to below the cap', () => {
    expect(formatROI(1000)).toBe('+1,000%')
    expect(formatROI(1178.4)).toBe('+1,178%')
    expect(formatROI(2241.86)).toBe('+2,242%')
    expect(formatROI(-4321.5)).toBe('-4,322%')
    expect(formatROI(9999)).toBe('+9,999%')
  })

  it('never rounds a value below the cap up to the cap figure', () => {
    expect(formatROI(9999.6)).toBe('+9,999%')
  })

  it('keeps the clamp marker at and above ±10,000%', () => {
    expect(ROI_DISPLAY_CAP_PCT).toBe(10_000)
    expect(formatROI(10_000)).toBe('>10K%')
    expect(formatROI(25_000)).toBe('>10K%')
    expect(formatROI(-10_000)).toBe('<-10K%')
  })

  it('shows a measured zero as "0%" and keeps tiny non-zero values visible', () => {
    expect(formatROI(0)).toBe('0%')
    expect(formatROI(-0)).toBe('0%')
    expect(formatROI(0.02)).toBe('+0.02%')
    expect(formatROI(-0.004)).toBe('-0.004%')
    expect(formatROI(0.05)).toBe('+0.1%')
  })

  it('renders "—" for missing or non-finite values', () => {
    expect(formatROI(null)).toBe('—')
    expect(formatROI(undefined)).toBe('—')
    expect(formatROI(Number.NaN)).toBe('—')
    expect(formatROI(Number.POSITIVE_INFINITY)).toBe('—')
  })
})

describe('PnL number part (#826 rule)', () => {
  it('shows two decimals below 1,000', () => {
    expect(formatPnlMagnitude(350.94)).toBe('350.94')
    expect(formatPnlMagnitude(0)).toBe('0.00')
    expect(formatPnlMagnitude(999.99)).toBe('999.99')
  })

  it('compacts with K (one decimal) and M/B (two decimals) from 1,000', () => {
    expect(formatPnlMagnitude(1000)).toBe('1.0K')
    expect(formatPnlMagnitude(1300)).toBe('1.3K')
    expect(formatPnlMagnitude(82_200)).toBe('82.2K')
    expect(formatPnlMagnitude(2_710_000)).toBe('2.71M')
    expect(formatPnlMagnitude(1_050_000_000)).toBe('1.05B')
    expect(formatPnlMagnitude(5_000_000_000_000)).toBe('5000.00B')
  })

  it('promotes a value that rounds onto the next step', () => {
    expect(formatPnlMagnitude(999.995)).toBe('1.0K')
    expect(formatPnlMagnitude(999_950)).toBe('1.00M')
    expect(formatPnlMagnitude(999_995_000)).toBe('1.00B')
  })

  it('signs gains and losses, not zero, and keeps the caller unit', () => {
    expect(formatPnL(350.94)).toBe('+$350.94')
    expect(formatPnL(1300)).toBe('+$1.3K')
    expect(formatPnL(-2_710_000)).toBe('-$2.71M')
    expect(formatPnL(0)).toBe('$0.00')
    expect(formatPnlWithUnit(1300, 'USDT')).toBe('+1.3K USDT')
    expect(formatPnlWithUnit(-350.94, 'USDC')).toBe('-350.94 USDC')
    expect(formatVerifiedPnl(1300, 'USDT')).toBe('+1.3K USDT')
  })

  it('renders "—" for missing values and an unverified currency', () => {
    expect(formatPnL(null)).toBe('—')
    expect(formatPnL(Number.NaN)).toBe('—')
    expect(formatPnlWithUnit(undefined, 'USDT')).toBe('—')
    expect(formatVerifiedPnl(1300, null)).toBe('—')
  })
})
