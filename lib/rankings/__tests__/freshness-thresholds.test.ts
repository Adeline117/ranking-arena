/**
 * @jest-environment node
 */
import {
  OPERATIONAL_CRITICAL_MS,
  OPERATIONAL_STALE_MS,
  PUBLIC_SERVING_MAX_AGE_MS,
  SOURCE_WATERMARK_FUTURE_TOLERANCE_MS,
  operationalThresholdsFor,
} from '../freshness-thresholds'
import { PUBLIC_COHORT_MAX_COMPUTED_AGE_MS } from '../public-cohort'
import {
  PUBLIC_RANKING_FUTURE_TOLERANCE_MS,
  PUBLIC_RANKING_MAX_COMPUTED_AGE_MS,
} from '../publication-policy'
import { RANKING_SOURCE_FUTURE_TOLERANCE_MS, RANKING_SOURCE_STALE_MS } from '../source-freshness'
import en from '@/lib/i18n/en'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import zh from '@/lib/i18n/zh'

const HOUR = 60 * 60 * 1000

describe('freshness thresholds are one table (R-09, #1239)', () => {
  it('serves every source for the same 48 hours, wherever the number is read', () => {
    expect(PUBLIC_SERVING_MAX_AGE_MS).toBe(48 * HOUR)
    expect(RANKING_SOURCE_STALE_MS).toBe(PUBLIC_SERVING_MAX_AGE_MS)
    expect(PUBLIC_COHORT_MAX_COMPUTED_AGE_MS).toBe(PUBLIC_SERVING_MAX_AGE_MS)
    expect(PUBLIC_RANKING_MAX_COMPUTED_AGE_MS).toBe(PUBLIC_SERVING_MAX_AGE_MS)
    expect(RANKING_SOURCE_FUTURE_TOLERANCE_MS).toBe(SOURCE_WATERMARK_FUTURE_TOLERANCE_MS)
    expect(PUBLIC_RANKING_FUTURE_TOLERANCE_MS).toBe(SOURCE_WATERMARK_FUTURE_TOLERANCE_MS)
  })

  it('alerts operators before the public loses a source', () => {
    expect(OPERATIONAL_STALE_MS).toBe(8 * HOUR)
    expect(OPERATIONAL_CRITICAL_MS).toBe(24 * HOUR)
    expect(OPERATIONAL_STALE_MS).toBeLessThan(OPERATIONAL_CRITICAL_MS)
    expect(OPERATIONAL_CRITICAL_MS).toBeLessThanOrEqual(PUBLIC_SERVING_MAX_AGE_MS)
    expect(operationalThresholdsFor('binance_futures')).toEqual({
      stale: 8 * HOUR,
      critical: 24 * HOUR,
    })
    expect(operationalThresholdsFor('bybit_mt5')).toEqual({ stale: 12 * HOUR, critical: 24 * HOUR })
    expect(operationalThresholdsFor('gmx')).toEqual({ stale: 48 * HOUR, critical: 72 * HOUR })
  })

  it('states the public serving window in the methodology copy of every language', () => {
    const hours = String(PUBLIC_SERVING_MAX_AGE_MS / HOUR)
    for (const dictionary of [en, zh, ja, ko]) {
      const staleLine = dictionary.methodologySec2List.split('\n').at(-1) ?? ''
      expect(staleLine).toContain(hours)
      // One window for every source: no second, longer threshold for DEX.
      expect(staleLine).not.toContain('72')
    }
  })
})
