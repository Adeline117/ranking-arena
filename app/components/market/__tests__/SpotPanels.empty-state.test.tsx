import { render, screen } from '@testing-library/react'
import SectorTreemap from '../SectorTreemap'
import SpotMarket from '../SpotMarket'

jest.mock('@/lib/hooks/useRealtimePrices', () => ({
  useRealtimePrices: () => ({ prices: {}, flashes: {} }),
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

  it('renders an empty sector state without claiming it is still loading', () => {
    render(<SectorTreemap spotData={[]} />)

    expect(screen.getByText('No data available')).toBeInTheDocument()
    expect(screen.queryByText('Loading market data')).not.toBeInTheDocument()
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
})
