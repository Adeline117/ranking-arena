import { render, within } from '@testing-library/react'
import ExchangeRankingsClient from '../ExchangeRankingsClient'
import type { ExchangeRankingRow, ExchangeRankings } from '@/lib/data/serving/exchange-rankings'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))
jest.mock('@/lib/utils/date', () => ({
  formatTimeAgo: (value: string) => value,
}))

function exchangeRow(source: string, overrides: Partial<ExchangeRankingRow>): ExchangeRankingRow {
  return {
    source,
    exchangeSlug: source,
    exchangeName: source,
    productType: 'futures',
    currency: 'USDT',
    rankedTraders: 100,
    medianRoi: 1,
    topDecileRoi: 10,
    pctProfitable: 50,
    copierPnl: null,
    botShare: 0,
    provenance: { source, asOf: '2026-12-01T00:00:00.000Z', derived: false },
    ...overrides,
  }
}

const result = (rows: ExchangeRankingRow[]): ExchangeRankings => ({
  nonLegacyCount: 5,
  timeframe: 90,
  rows,
})

function renderRows(rows: ExchangeRankingRow[]) {
  return render(
    <ExchangeRankingsClient byTimeframe={{ 7: result([]), 30: result([]), 90: result(rows) }} />
  )
}

function cellsOf(container: HTMLElement, exchangeName: string): HTMLElement[] {
  const link = within(container).getByRole('link', { name: exchangeName })
  const row = link.closest('tr')
  if (!row) throw new Error(`Missing row for ${exchangeName}`)
  return within(row).getAllByRole('cell')
}

describe('ExchangeRankingsClient missing values (#822)', () => {
  it('renders missing ROI and profitable share as "—", never as 0%', () => {
    const { container } = renderRows([
      exchangeRow('blank', { medianRoi: null, topDecileRoi: null, pctProfitable: null }),
    ])
    const [, , median, topDecile, profitable, copierPnl] = cellsOf(container, 'blank')
    for (const cell of [median, topDecile, profitable, copierPnl]) {
      expect(cell).toHaveTextContent(/^—$/)
      expect(cell).not.toHaveTextContent(/[▲▼]/)
    }
  })

  it('shows a tiny positive ROI with its digits instead of "▲+0%"', () => {
    const { container } = renderRows([exchangeRow('tiny', { topDecileRoi: 0.02 })])
    const topDecile = cellsOf(container, 'tiny')[3]
    expect(topDecile).toHaveTextContent('▲+0.02%')
    expect(topDecile).not.toHaveTextContent(/\+0%/)
  })

  it('drops the bot-share column (0% meant "not classified" on most boards)', () => {
    const { container } = renderRows([
      exchangeRow('plain', {}),
      exchangeRow('bots', { botShare: 7.6 }),
    ])
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent)
    expect(headers).toHaveLength(7)
    expect(headers.join('|')).not.toMatch(/BotShare/)
    expect(cellsOf(container, 'bots')).toHaveLength(7)
    expect(container.querySelector('tbody')).not.toHaveTextContent('7.6%')
  })
})

describe('ExchangeRankingsClient profitable-share scope note (#1391)', () => {
  it('says what the profitable share counts, on the column and below the table', () => {
    const { container } = renderRows([exchangeRow('wallet', { pctProfitable: 100 })])
    const sortButton = within(container).getByRole('button', {
      name: 'sortBy exchangeRankingsColProfitable',
    })
    expect(sortButton).toHaveAttribute('title', 'exchangeRankingsProfitableNote')
    const noteId = sortButton.getAttribute('aria-describedby')
    expect(noteId).toBeTruthy()
    const note = container.querySelector(`#${noteId}`)
    expect(note).toHaveTextContent('exchangeRankingsProfitableNote')
    // The figure itself is still shown, never hidden per source.
    expect(cellsOf(container, 'wallet')[4]).toHaveTextContent('100')
  })
})
