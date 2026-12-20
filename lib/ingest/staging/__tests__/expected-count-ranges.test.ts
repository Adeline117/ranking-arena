import { getRegisteredMetricSourceContract } from '@/lib/metric-trust'
import { EXPECTED_COUNT_RANGES, evaluateExpectedCountRange } from '../expected-count-ranges'

describe('EXPECTED_COUNT_RANGES', () => {
  const slugs = Object.keys(EXPECTED_COUNT_RANGES)

  it('registers only slugs that are registered source contracts', () => {
    const unknown = slugs.filter((slug) => getRegisteredMetricSourceContract(slug) === null)
    expect(unknown).toEqual([])
  })

  it('holds well-formed ranges on ranking windows only', () => {
    expect(slugs.length).toBeGreaterThan(0)
    for (const slug of slugs) {
      const windows = Object.entries(EXPECTED_COUNT_RANGES[slug])
      expect(windows.length).toBeGreaterThan(0)
      for (const [window, range] of windows) {
        expect(['7', '30', '90']).toContain(window)
        expect(Number.isInteger(range.min)).toBe(true)
        expect(Number.isInteger(range.max)).toBe(true)
        expect(range.min).toBeGreaterThan(0)
        expect(range.max).toBeGreaterThanOrEqual(range.min)
      }
    }
  })

  it('leaves sources without a stable or captured board unregistered', () => {
    for (const slug of [
      'kucoin_futures',
      'bitmart_futures',
      'hyperliquid',
      'coinex_futures',
      'bingx_spot',
      'xt_spot',
      'btcc_futures',
    ]) {
      expect(slugs).not.toContain(slug)
    }
  })

  it('keeps the canonical-list decisions of 2026-12-18', () => {
    expect(EXPECTED_COUNT_RANGES.htx_spot).toEqual({ 90: { min: 1250, max: 1500 } })
    expect(EXPECTED_COUNT_RANGES.htx_futures).toEqual({ 90: { min: 500, max: 600 } })
    expect(EXPECTED_COUNT_RANGES.gmx[90]).toEqual({ min: 4500, max: 5500 })
    for (const window of [7, 30, 90] as const) {
      expect(EXPECTED_COUNT_RANGES.gtrade[window]).toEqual({ min: 24, max: 25 })
    }
  })

  it('derives ±10% around the measurement for within-10% sources', () => {
    expect(EXPECTED_COUNT_RANGES.binance_spot[30]).toEqual({ min: 2177, max: 2661 })
    expect(EXPECTED_COUNT_RANGES.xt_futures[7]).toEqual({ min: 1780, max: 2176 })
  })

  it('registers binance_web3_bsc from the two-week measurement, not one reading (#1678)', () => {
    expect(EXPECTED_COUNT_RANGES.binance_web3_bsc).toEqual({
      7: { min: 75, max: 125 },
      30: { min: 100, max: 160 },
      90: { min: 170, max: 260 },
    })
    expect(evaluateExpectedCountRange('binance_web3_bsc', 7, 102)?.inRange).toBe(true)
  })
})

describe('evaluateExpectedCountRange', () => {
  it('is in range at both inclusive bounds', () => {
    expect(evaluateExpectedCountRange('gate_futures', 30, 640)).toEqual({
      inRange: true,
      min: 640,
      max: 780,
    })
    expect(evaluateExpectedCountRange('gate_futures', 30, 780)?.inRange).toBe(true)
  })

  it('is out of range one row past either bound', () => {
    expect(evaluateExpectedCountRange('gate_futures', 30, 639)?.inRange).toBe(false)
    expect(evaluateExpectedCountRange('gate_futures', 30, 781)?.inRange).toBe(false)
  })

  it('uses the range of the requested window', () => {
    expect(evaluateExpectedCountRange('gate_futures', 90, 603)?.inRange).toBe(true)
    expect(evaluateExpectedCountRange('gate_futures', 30, 603)?.inRange).toBe(false)
  })

  it('registers one measured range for every bitget_cfd window (#1667)', () => {
    for (const window of [7, 30, 90] as const) {
      expect(EXPECTED_COUNT_RANGES.bitget_cfd[window]).toEqual({ min: 150, max: 260 })
    }
    expect(evaluateExpectedCountRange('bitget_cfd', 7, 231)?.inRange).toBe(true)
  })

  it('returns null for a source or window without a registered range', () => {
    expect(evaluateExpectedCountRange('kucoin_futures', 30, 155)).toBeNull()
    expect(evaluateExpectedCountRange('not_a_source', 30, 1)).toBeNull()
    expect(evaluateExpectedCountRange('mexc_futures', 30, 6659)).toBeNull()
    expect(evaluateExpectedCountRange('bitget_futures', 7, 895)).toBeNull()
    expect(evaluateExpectedCountRange('gate_futures', 1, 900)).toBeNull()
    // No stable size: the 7D board is deliberately not registered (#1667).
    expect(evaluateExpectedCountRange('gate_futures', 7, 1226)).toBeNull()
    expect(evaluateExpectedCountRange('toString', 7, 1)).toBeNull()
  })
})
