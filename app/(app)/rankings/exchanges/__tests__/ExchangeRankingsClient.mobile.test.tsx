import { render, screen } from '@testing-library/react'
import ExchangeRankingsClient from '../ExchangeRankingsClient'
import type { ExchangeRankingRow, ExchangeRankings } from '@/lib/data/serving/exchange-rankings'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))

const row: ExchangeRankingRow = {
  source: 'hyperliquid',
  exchangeSlug: 'hyperliquid',
  exchangeName: 'Hyperliquid',
  productType: 'onchain',
  currency: 'USDC',
  rankedTraders: 20,
  medianRoi: 12,
  topDecileRoi: 42,
  pctProfitable: 60,
  copierPnl: null,
  botShare: 5,
  provenance: { source: 'hyperliquid', asOf: '2026-07-18T12:00:00.000Z', derived: false },
}

const result = (timeframe: 7 | 30 | 90, rows: ExchangeRankingRow[] = []): ExchangeRankings => ({
  nonLegacyCount: 5,
  timeframe,
  rows,
})

describe('ExchangeRankingsClient on a phone (#696)', () => {
  it('stacks exchange name and product type in one block and keeps the scroller in the page', () => {
    const { container } = render(
      <ExchangeRankingsClient
        byTimeframe={{ 7: result(7), 30: result(30), 90: result(90, [row]) }}
      />
    )
    const name = screen.getByRole('link', { name: 'Hyperliquid' })
    const block = name.closest('.exr-name-block') as HTMLElement
    expect(block).not.toBeNull()
    expect(block.style.flexDirection).toBe('column')
    expect(block).toHaveTextContent('Hyperliquid')
    expect(block).toHaveTextContent('exchangeRankingsProductOnchain')

    const scroller = container.querySelector('table.exr-table')!.parentElement as HTMLElement
    expect(scroller.style.overflowX).toBe('auto')
    expect(scroller.style.minWidth).toBe('0')
    expect(scroller.style.maxWidth).toBe('100%')
    expect(container.querySelector('.exr-scroll-hint')).toHaveTextContent('tableSwipeHint')
  })

  it('keeps the name link a plain text line, opting out of the 44px phone link minimum (#907)', () => {
    render(
      <ExchangeRankingsClient
        byTimeframe={{ 7: result(7), 30: result(30), 90: result(90, [row]) }}
      />
    )
    const name = screen.getByRole('link', { name: 'Hyperliquid' })
    expect(name.style.minHeight).toBe('0')
    expect(name.style.minWidth).toBe('0')
    // The row itself is the tap target.
    expect(name.closest('tr')).toHaveClass('exr-row')
  })
})

describe('ExchangeRankingsClient period tabs (#906)', () => {
  it('labels the period tabs with the same translated wording as the homepage selector', () => {
    render(
      <ExchangeRankingsClient
        byTimeframe={{ 7: result(7), 30: result(30), 90: result(90, [row]) }}
      />
    )
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'days7',
      'days30',
      'days90',
    ])
  })
})
