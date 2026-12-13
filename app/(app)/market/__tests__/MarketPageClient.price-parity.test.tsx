/**
 * #873: the /market page and the watchlist widget (home / hot right column)
 * must show the same price and 24h change for a coin: both surfaces render
 * the one spot snapshot, and neither opens a stream.
 */
import { render, screen, waitFor } from '@testing-library/react'

const snapshot = [
  {
    id: 'bitcoin',
    symbol: 'BTC',
    name: 'Bitcoin',
    image: '',
    price: 55888,
    change24h: -6.88,
    high24h: 60000,
    low24h: 55000,
    volume24h: 1,
    marketCap: 1_000,
    rank: 1,
  },
  {
    id: 'ripple',
    symbol: 'XRP',
    name: 'XRP',
    image: '',
    price: 0.8994,
    change24h: -4.95,
    high24h: 1,
    low24h: 0.8,
    volume24h: 1,
    marketCap: 500,
    rank: 2,
  },
]

const mockEventSource = jest.fn()

jest.mock('@/lib/hooks/useMarketSpot', () => ({
  useMarketSpotData: () => ({
    data: snapshot,
    dataUpdatedAt: 1,
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}))

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: snapshot, isLoading: false, error: null, refetch: jest.fn() }),
}))

jest.mock('@/lib/hooks/useDeferredKey', () => ({
  useDeferredKey: (key: unknown) => key,
}))

jest.mock('@/lib/hooks/fetchers', () => ({ fetcher: jest.fn() }))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: () => Promise.resolve({ data: { user: null } }) } },
}))

type Row = { symbol: string; price: number; change24h: number }
const rowText = (r: Row) => `${r.symbol}|${r.price}|${r.change24h}`

jest.mock('@/app/components/market/CoreCards', () => ({
  __esModule: true,
  default: ({ rows }: { rows?: Row[] }) => (
    <div data-testid="market-movers">{(rows ?? []).map(rowText).join(',')}</div>
  ),
}))
jest.mock('@/app/components/market/SpotMarket', () => ({
  __esModule: true,
  default: ({ spotData, flashes }: { spotData?: Row[]; flashes?: unknown }) => (
    <div data-testid="market-table" data-has-flashes={flashes === undefined ? 'no' : 'yes'}>
      {(spotData ?? []).map(rowText).join(',')}
    </div>
  ),
}))
jest.mock('@/app/components/market/MarketSpotDataGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/app/components/market/MarketWatchlistEntry', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/market/PriceTicker', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/components/market/TokenSidePanel', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/market/MobileMarketTabs', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/ui/PageHeader', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/components/common/CryptoIcon', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/components/sidebar/SidebarCard', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <section data-testid="watchlist">{children}</section>
  ),
}))

import MarketPageClient from '../MarketPageClient'
import WatchlistMarket from '@/app/components/sidebar/WatchlistMarket'

describe('market page and watchlist widget show the same quote (#873)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    localStorage.clear()
    ;(globalThis as unknown as { EventSource: unknown }).EventSource = mockEventSource
  })

  it('renders the snapshot on /market and opens no stream', async () => {
    render(<MarketPageClient initialSpotData={snapshot} initialSpotDataUpdatedAt={1} />)

    const expected = 'BTC|55888|-6.88,XRP|0.8994|-4.95'
    expect(screen.getByTestId('market-movers')).toHaveTextContent(expected)
    await waitFor(() => expect(screen.getByTestId('market-table')).toHaveTextContent(expected))
    // No live overlay, so no flash state and no long-lived connection.
    expect(screen.getByTestId('market-table')).toHaveAttribute('data-has-flashes', 'no')
    expect(mockEventSource).not.toHaveBeenCalled()
  })

  // #908 group 8: the page title must not sit flush against the nav bar.
  it('leaves 24px between the nav bar and the page header', () => {
    render(<MarketPageClient initialSpotData={snapshot} initialSpotDataUpdatedAt={1} />)

    expect(screen.getByTestId('market-page-header').style.paddingTop).toBe('24px')
  })

  it('renders the same price and change in the widget, and opens no stream there either', () => {
    render(<WatchlistMarket />)

    const widget = screen.getByTestId('watchlist')
    // BTC and XRP are in the default watchlist and show the /market values.
    expect(widget).toHaveTextContent('$55,888')
    expect(widget).toHaveTextContent('-6.88%')
    expect(widget).toHaveTextContent('$0.8994')
    expect(widget).toHaveTextContent('-4.95%')
    expect(mockEventSource).not.toHaveBeenCalled()
  })
})
