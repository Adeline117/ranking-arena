import { render, screen } from '@testing-library/react'
import FundingRatesClient, { splitFreshFundingRows } from '../FundingRatesClient'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

const rates = [
  {
    platform: 'binance',
    symbol: 'BTCUSDT',
    funding_rate: 0.0001,
    funding_time: '2026-11-17T08:00:00Z',
  },
  {
    platform: 'bybit',
    symbol: 'ETHUSDT',
    funding_rate: 0.0002,
    funding_time: '2026-11-17T00:00:00Z',
  },
  // 停更数月的行:年化 +387% 若不剔除会排第一(#695)。
  {
    platform: 'okx',
    symbol: 'TON-USDT-SWAP',
    funding_rate: 0.00353,
    funding_time: '2026-06-23T08:00:00Z',
  },
]

describe('funding rates stale rows (#695)', () => {
  it('drops rows older than 24h behind the freshest row', () => {
    const { freshRows, staleCount, freshestTs } = splitFreshFundingRows(rates)
    expect(freshRows.map((r) => r.symbol)).toEqual(['BTCUSDT', 'ETHUSDT'])
    expect(staleCount).toBe(1)
    expect(new Date(freshestTs).toISOString()).toBe('2026-11-17T08:00:00.000Z')
  })

  it('shows the data-as-of line and never renders the stale row', () => {
    render(<FundingRatesClient rates={rates} />)
    expect(screen.getByTestId('funding-rates-as-of')).toHaveTextContent('dataAsOf')
    expect(screen.getByTestId('funding-rates-as-of')).toHaveTextContent('staleRowsHidden')
    expect(screen.queryByText('TONUSDT')).toBeNull()
    expect(screen.getByText('BTCUSDT')).toBeInTheDocument()
  })
})
