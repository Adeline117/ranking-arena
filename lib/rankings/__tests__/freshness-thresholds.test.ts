/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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

  it('keeps the numbers out of the modules that used to restate them', () => {
    for (const file of [
      'lib/rankings/source-freshness.ts',
      'lib/rankings/public-cohort.ts',
      'lib/rankings/publication-policy.ts',
      'lib/rankings/build-freshness-report.ts',
    ]) {
      const text = readFileSync(join(process.cwd(), file), 'utf8')
      expect(text).not.toMatch(/\b(?:8|12|24|48|72) \* 60 \* 60 \* 1000\b/)
    }
  })

  it('states the same window in the methodology copy of every language', () => {
    for (const lang of ['en', 'zh', 'ja', 'ko']) {
      const text = readFileSync(join(process.cwd(), `lib/i18n/${lang}.ts`), 'utf8')
      const line = text.split('\n').find((row) => row.includes('methodologySec2List')) ?? ''
      const copy = text.slice(text.indexOf(line), text.indexOf(line) + 900)
      expect(copy).toContain('48')
      expect(copy).not.toContain('72')
    }
  })
})
