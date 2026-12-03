import { fireEvent, render, screen } from '@testing-library/react'
import SpotMarket from '../SpotMarket'

// SpotMarket 不再自己订阅实时价(#823,由父组件合并后传入);保留 mock 以证明
// 即使被调用也不会影响这些用例。
jest.mock('@/lib/hooks/useRealtimePrices', () => ({
  useRealtimePrices: jest.fn(() => ({ prices: {}, flashes: {} })),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) =>
      (
        ({
          noDataGeneric: 'No data available',
          dataUnavailable: 'Unavailable',
          sectorTreemapLoading: 'Loading market data',
          sectorTreemapTitle: 'Sector performance',
          sectorTreemap1h: '1H',
          sectorTreemap24h: '24H',
          sectorTreemap7d: '7D',
          sectorTreemapBigDrop: 'Big drop',
          sectorTreemapDip: 'Dip',
          sectorTreemapRise: 'Rise',
          sectorTreemapRally: 'Rally',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

describe('spot-data panels successful empty states', () => {
  const originalResizeObserver = global.ResizeObserver

  beforeAll(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  })

  afterAll(() => {
    global.ResizeObserver = originalResizeObserver
  })

  it('renders an empty spot table without falling back to a skeleton', () => {
    const view = render(<SpotMarket spotData={[]} />)

    expect(screen.getByText('No data available')).toBeInTheDocument()
    expect(view.container.querySelector('.skeleton')).not.toBeInTheDocument()
  })

  it('omits the unavailable 7D column and never requests sparklines (#695)', async () => {
    const originalFetch = global.fetch
    const fetchSpy = jest.fn()
    global.fetch = fetchSpy as unknown as typeof fetch

    try {
      render(
        <SpotMarket
          initialData={[
            {
              id: 'bitcoin',
              symbol: 'BTC',
              name: 'Bitcoin',
              image: '',
              price: 100,
              change24h: 1,
              high24h: 101,
              low24h: 99,
              volume24h: 1000,
              marketCap: 2000,
              rank: 1,
            },
          ]}
        />
      )

      await screen.findAllByText('BTC')
      expect(screen.queryByText('Unavailable')).toBeNull()
      expect(screen.queryByText('7D')).toBeNull()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      global.fetch = originalFetch
    }
  })

  it('formats trillion-dollar market caps with a T suffix (#695)', async () => {
    render(
      <SpotMarket
        initialData={[
          {
            id: 'bitcoin',
            symbol: 'BTC',
            name: 'Bitcoin',
            image: '',
            price: 100,
            change24h: 1,
            high24h: 101,
            low24h: 99,
            volume24h: 1000,
            marketCap: 1_185_930_000_000,
            rank: 1,
          },
        ]}
      />
    )
    expect(await screen.findByText('$1.19T')).toBeInTheDocument()
  })

  const coin = (over: Partial<Record<string, unknown>> = {}) => ({
    id: 'bitcoin',
    symbol: 'BTC',
    name: 'Bitcoin',
    image: '',
    price: 100,
    change24h: 1,
    high24h: 101,
    low24h: 99,
    volume24h: 1000,
    marketCap: 2000,
    rank: 1,
    ...over,
  })

  it('falls back to the shared initials icon when a coin has no logo (#823)', async () => {
    render(<SpotMarket spotData={[coin({ symbol: 'ZZQX', id: 'zzqx', name: 'Unknown' })]} />)
    await screen.findAllByText('ZZQX')
    // No coingecko image: the shared CryptoIcon takes over; once its CDN image
    // also fails it renders the initials label instead of an empty grey circle.
    const icon = screen.getByAltText('ZZQX')
    fireEvent.error(icon)
    expect(screen.getByLabelText(/^ZZ/)).toBeInTheDocument()
  })

  it('compact mode keeps price and change but drops volume and market cap (#823)', async () => {
    render(
      <SpotMarket spotData={[coin({ volume24h: 5_000_000, marketCap: 9_000_000_000 })]} compact />
    )
    await screen.findAllByText('BTC')
    expect(screen.getByText('$100.00')).toBeInTheDocument()
    expect(screen.getByText(/\+1\.00%/)).toBeInTheDocument()
    expect(screen.queryByText('$5.00M')).toBeNull()
    expect(screen.queryByText('$9.00B')).toBeNull()
    expect(screen.queryByText('Bitcoin')).toBeNull()
  })

  it('compact mode renders exactly three columns: pair, price, change (#875)', async () => {
    const view = render(<SpotMarket spotData={[coin()]} compact />)
    await screen.findAllByText('BTC')
    const headers = [...view.container.querySelectorAll('th')].map((th) => th.textContent)
    expect(headers).toHaveLength(3)
    expect(headers[0]).toContain('tradingPair')
    expect(headers[1]).toContain('lastPrice')
    expect(headers[2]).toContain('change24h')
    expect(view.container.querySelectorAll('tbody tr:first-child td')).toHaveLength(3)
    // No per-row favorite toggle and, with nothing saved, no dead filter switch.
    expect(screen.queryByRole('button', { name: 'favorite' })).toBeNull()
  })

  it('compact columns fit a 390px phone without horizontal scroll (#875)', async () => {
    const view = render(<SpotMarket spotData={[coin()]} compact />)
    await screen.findAllByText('BTC')
    const table = view.container.querySelector('table') as HTMLElement
    const [, priceTh, changeTh] = [...view.container.querySelectorAll('th')] as HTMLElement[]
    const fixed = parseFloat(priceTh.style.width) + parseFloat(changeTh.style.width)
    const padX = parseFloat(priceTh.style.paddingLeft) + parseFloat(priceTh.style.paddingRight)
    // 390px viewport minus the 12px page gutters on each side.
    const available = 390 - 24
    expect(parseFloat(table.style.minWidth)).toBeLessThanOrEqual(available)
    // Longest values in a 14px monospace face (0.6em per character):
    // "$0.000007200" plus the flash padding, and the "+115.67%" pill.
    expect(parseFloat(priceTh.style.width) - padX).toBeGreaterThanOrEqual(12 * 8.4 + 8)
    expect(parseFloat(changeTh.style.width) - padX).toBeGreaterThanOrEqual(8 * 8.4 + 16)
    // The pair column keeps room for the 22px logo, its gap and a 6-letter ticker.
    expect(available - fixed - padX).toBeGreaterThanOrEqual(22 + 8 + 60)
  })

  it('keeps the favorites filter on desktop', async () => {
    render(<SpotMarket spotData={[coin()]} />)
    await screen.findAllByText('BTC')
    expect(screen.getAllByRole('button', { name: /favorite/ }).length).toBeGreaterThan(0)
  })

  it('does not open its own realtime subscription; the parent passes merged rows (#823)', async () => {
    const { useRealtimePrices } = jest.requireMock('@/lib/hooks/useRealtimePrices') as {
      useRealtimePrices: jest.Mock
    }
    useRealtimePrices.mockClear()
    render(<SpotMarket spotData={[coin()]} />)
    await screen.findAllByText('BTC')
    expect(useRealtimePrices).not.toHaveBeenCalled()
  })
})
