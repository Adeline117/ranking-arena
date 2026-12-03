import { render, screen } from '@testing-library/react'
import WatchlistMarket from '../WatchlistMarket'

const mockUseQuery = jest.fn()

jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => mockUseQuery(options),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('@/lib/hooks/useDeferredKey', () => ({
  useDeferredKey: (key: unknown) => key,
}))

const mockFetcher = jest.fn()
jest.mock('@/lib/hooks/fetchers', () => ({
  fetcher: (url: string) => mockFetcher(url),
}))

jest.mock('@/app/components/common/CryptoIcon', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('../SidebarCard', () => ({
  __esModule: true,
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}))

describe('WatchlistMarket shares the /market price source (#873)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    localStorage.clear()
  })

  it('reads the same endpoint and query key as the market page', () => {
    mockUseQuery.mockReturnValue({ data: undefined, isLoading: true, error: null })
    render(<WatchlistMarket />)

    const options = mockUseQuery.mock.calls[0][0] as {
      queryKey: unknown[]
      queryFn: () => unknown
    }
    expect(options.queryKey).toEqual(['market-spot'])
    options.queryFn()
    expect(mockFetcher).toHaveBeenCalledWith('/api/market/spot')
  })

  it('renders the market dataset values and "—" for a coin it does not carry', () => {
    mockUseQuery.mockReturnValue({
      data: [
        { id: 'bitcoin', symbol: 'BTC', price: 55888, change24h: -6.88 },
        { id: 'ethereum', symbol: 'ETH', price: 1568.29, change24h: null },
        { id: 'ripple', symbol: 'XRP', price: 0.8994, change24h: -4.95 },
      ],
      isLoading: false,
      error: null,
    })
    render(<WatchlistMarket />)

    expect(screen.getByText('$55,888')).toBeInTheDocument()
    expect(screen.getByText('-6.88%')).toBeInTheDocument()
    expect(screen.getByText('$0.8994')).toBeInTheDocument()
    expect(screen.getByText('-4.95%')).toBeInTheDocument()
    // ETH has a price but no 24h change; SOL and BNB are not in the dataset.
    expect(screen.getByText('$1,568.29')).toBeInTheDocument()
    expect(screen.getByText('SOL')).toBeInTheDocument()
    // ETH change + SOL price/change + BNB price/change
    expect(screen.getAllByText('—')).toHaveLength(5)
    expect(screen.queryByText('+0.00%')).toBeNull()
    expect(screen.queryByText('$0')).toBeNull()
  })

  it('shows the failure state, not dashes, when the shared source returns nothing', () => {
    mockUseQuery.mockReturnValue({ data: [], isLoading: false, error: null })
    render(<WatchlistMarket />)
    expect(screen.getByText('sidebarLoadFailedShort')).toBeInTheDocument()
    expect(screen.queryByText('BTC')).toBeNull()
  })
})
