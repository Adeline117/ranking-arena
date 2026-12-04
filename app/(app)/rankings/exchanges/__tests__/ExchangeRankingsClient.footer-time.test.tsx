import { render } from '@testing-library/react'
import ExchangeRankingsClient from '../ExchangeRankingsClient'
import type { ExchangeRankingRow, ExchangeRankings } from '@/lib/data/serving/exchange-rankings'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))
jest.mock('@/lib/utils/date', () => ({
  formatTimeAgo: (timestamp: string) => `ago:${timestamp}`,
}))

const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const NEWEST = '2026-12-03T10:00:00.000Z'
const MIDDLE = '2026-12-03T09:00:00.000Z'
const OLDEST = '2026-12-03T06:00:00.000Z'

function row(source: string, asOf: string): ExchangeRankingRow {
  return {
    source,
    exchangeSlug: source,
    exchangeName: source,
    productType: 'futures',
    currency: 'USDT',
    rankedTraders: 20,
    medianRoi: 12,
    topDecileRoi: 42,
    pctProfitable: 60,
    copierPnl: null,
    botShare: 0,
    provenance: { source, asOf, derived: false },
  }
}

const result = (timeframe: 7 | 30 | 90, rows: ExchangeRankingRow[] = []): ExchangeRankings => ({
  nonLegacyCount: 5,
  timeframe,
  rows,
})

describe('exchange rankings footer time (#907)', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }))
  afterEach(() => jest.useRealTimers())

  it('states the oldest-to-newest span of the row times it sits under', () => {
    const { container } = render(
      <ExchangeRankingsClient
        byTimeframe={{
          7: result(7),
          30: result(30),
          90: result(90, [row('binance', MIDDLE), row('okx', NEWEST), row('bybit', OLDEST)]),
        }}
      />
    )
    const rowTimes = Array.from(container.querySelectorAll('tbody time')).map((time) =>
      time.getAttribute('dateTime')
    )
    const footerTimes = Array.from(container.querySelectorAll('time')).filter(
      (time) => !time.closest('tbody')
    )

    expect(rowTimes.sort()).toEqual([OLDEST, MIDDLE, NEWEST])
    // Same field as the rows: the footer is their oldest and newest value.
    expect(footerTimes.map((time) => time.textContent)).toEqual([`ago:${OLDEST} – ago:${NEWEST}`])
  })

  it('states a single time when every row shares it', () => {
    const { container } = render(
      <ExchangeRankingsClient
        byTimeframe={{
          7: result(7),
          30: result(30),
          90: result(90, [row('binance', NEWEST), row('okx', NEWEST)]),
        }}
      />
    )
    const footerTimes = Array.from(container.querySelectorAll('time')).filter(
      (time) => !time.closest('tbody')
    )
    expect(footerTimes.map((time) => time.getAttribute('dateTime'))).toEqual([NEWEST])
  })
})
