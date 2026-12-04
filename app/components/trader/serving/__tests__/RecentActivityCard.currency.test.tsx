import React from 'react'
import { render, screen } from '@testing-library/react'
import { RecentActivityCard } from '../RecentActivityCard'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'

jest.mock('@/lib/hooks/useTraderRecords', () => ({ useTraderRecords: jest.fn() }))
jest.mock('@/lib/i18n', () => ({
  t: (key: string) => key,
  getLanguage: () => 'en',
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

const props = { source: 'mexc', exchangeTraderId: 'trader-a', enabled: true }

function renderRows(rows: Array<Record<string, unknown>>) {
  ;(useTraderRecords as jest.Mock).mockReturnValue({ rows, completeness: null })
  return render(<RecentActivityCard {...props} />)
}

describe('RecentActivityCard per-trade PnL unit (#870)', () => {
  beforeEach(() => jest.clearAllMocks())

  it('shows the amount with the currency recorded on the row, without "$"', () => {
    renderRows([
      {
        ts: '2026-11-30T00:00:00Z',
        symbol: 'BTCUSDT',
        side: 'sell',
        realized_pnl: 325,
        currency: 'USDT',
      },
      {
        ts: '2026-11-29T00:00:00Z',
        symbol: 'ETHUSDC',
        side: 'sell',
        realized_pnl: -1300,
        currency: 'USDC',
      },
    ])

    expect(screen.getByText('+325.00 USDT')).toBeInTheDocument()
    expect(screen.getByText('-1.3K USDC')).toBeInTheDocument()
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
  })

  it('does not derive a unit from the symbol: an unrecorded currency withholds the amount', () => {
    renderRows([
      { ts: '2026-11-30T00:00:00Z', symbol: 'MUUSDT', side: 'sell', realized_pnl: 325 },
      {
        ts: '2026-11-29T00:00:00Z',
        symbol: 'BTCUSD',
        side: 'buy',
        realized_pnl: 12,
        currency: 'BTC',
      },
    ])

    expect(screen.getAllByRole('img', { name: 'pnlCurrencyUnverified' })).toHaveLength(2)
    expect(screen.queryByText(/325/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\d USDT$/)).not.toBeInTheDocument()
  })

  it('keeps opening orders (zero realized PnL) free of a PnL cell', () => {
    renderRows([{ ts: '2026-11-30T00:00:00Z', symbol: 'BTCUSDT', side: 'buy', realized_pnl: 0 }])

    expect(screen.queryByRole('img', { name: 'pnlCurrencyUnverified' })).not.toBeInTheDocument()
    expect(screen.queryByText(/0\.00/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-activity-no-pnl')).not.toBeInTheDocument()
  })

  it('shows "—" for a row without a PnL when other rows have one (#907)', () => {
    renderRows([
      {
        ts: '2026-11-30T00:00:00Z',
        symbol: 'LITEUSDT',
        side: 'short',
        realized_pnl: 68.8,
        currency: 'USDT',
      },
      { ts: '2026-11-29T00:00:00Z', symbol: 'GOOGLUSDT', side: 'long', realized_pnl: 0 },
      { ts: '2026-11-29T00:00:00Z', symbol: 'AAPLUSDT', side: 'short', realized_pnl: null },
    ])

    expect(screen.getByText('+68.80 USDT')).toBeInTheDocument()
    const dashes = screen.getAllByTestId('recent-activity-no-pnl')
    expect(dashes).toHaveLength(2)
    for (const dash of dashes) expect(dash).toHaveTextContent(/^—$/)
  })
})
