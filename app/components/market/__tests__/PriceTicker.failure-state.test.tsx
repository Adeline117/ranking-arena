import { fireEvent, render, screen } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import PriceTicker from '../PriceTicker'
import { apiFetch } from '@/lib/utils/api-fetch'

jest.mock('@tanstack/react-query', () => ({
  useQuery: jest.fn(),
}))
jest.mock('@/lib/utils/api-fetch', () => ({ apiFetch: jest.fn() }))

const mockTranslations: Record<string, string> = {
  marketDataError: 'Market data failed to load',
  retry: 'Retry',
  noDataGeneric: 'No data available',
}
const mockTranslate = (key: string) => mockTranslations[key] ?? key

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: mockTranslate }),
}))

const mockedUseQuery = jest.mocked(useQuery)
const refetch = jest.fn()

describe('PriceTicker terminal load states', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('shows a compact retryable error after the bounded request fails', () => {
    mockedUseQuery.mockReturnValue({
      data: [],
      error: new Error('unavailable'),
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useQuery>)

    const view = render(<PriceTicker />)

    expect(screen.getByRole('alert')).toHaveTextContent('Market data failed to load')
    expect(view.container.querySelector('.skeleton')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('renders a successful empty response as empty data rather than an error or blank strip', () => {
    mockedUseQuery.mockReturnValue({
      data: [],
      error: null,
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useQuery>)

    render(<PriceTicker />)

    expect(screen.getByRole('status')).toHaveTextContent('No data available')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not chain automatic retries behind the loading skeleton', () => {
    mockedUseQuery.mockReturnValue({
      data: [],
      error: null,
      isLoading: true,
      refetch,
    } as unknown as ReturnType<typeof useQuery>)

    const view = render(<PriceTicker />)

    expect(view.container.querySelector('.skeleton')).toBeInTheDocument()
    expect(mockedUseQuery).toHaveBeenCalledWith(expect.objectContaining({ retry: false }))
  })

  it('shows a coin without a 24h change as price only, never a bare "+%" (#1218)', () => {
    mockedUseQuery.mockReturnValue({
      data: [
        { symbol: 'BTC', price: 44688, change24h: -4.53, image: '' },
        { symbol: 'FIGR_HELOC', price: 1.003, change24h: null, image: '' },
      ],
      error: null,
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useQuery>)

    const view = render(<PriceTicker />)

    expect(view.container).toHaveTextContent('-4.53%')
    expect(view.container).toHaveTextContent('FIGR_HELOC')
    expect(view.container).toHaveTextContent('$1.00')
    expect(view.container.textContent).not.toMatch(/\+%/)
    expect(view.container.textContent).not.toMatch(/(undefined|null|NaN)%/)
  })

  it('reads a missing or non-numeric 24h change from the feed as "no change", through the real fetcher', async () => {
    // Capture the component's own queryFn so the feed mapping itself runs.
    mockedUseQuery.mockReturnValue({
      data: [],
      error: null,
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useQuery>)
    render(<PriceTicker />)
    const options = mockedUseQuery.mock.calls[0][0] as unknown as {
      queryFn: () => Promise<Array<{ symbol: string; change24h: number | null }>>
    }
    jest.mocked(apiFetch).mockResolvedValue([
      { symbol: 'BTC', price: 44688, change24h: -4.53, image: '' },
      { symbol: 'NULLED', price: 1, change24h: null, image: '' },
      { symbol: 'ABSENT', price: 1, image: '' },
      { symbol: 'TEXT', price: 1, change24h: '1.2', image: '' },
      { symbol: 'NAN', price: 1, change24h: Number.NaN, image: '' },
    ])

    const coins = await options.queryFn()

    expect(coins.map((coin) => [coin.symbol, coin.change24h])).toEqual([
      ['BTC', -4.53],
      ['NULLED', null],
      ['ABSENT', null],
      ['TEXT', null],
      ['NAN', null],
    ])
  })
})
