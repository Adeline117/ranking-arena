import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

  // #908 group 8: the input's backdrop-filter painted over the icon, leaving a
  // blank square. The icon now sits on a layer above the input.
  it('keeps the search icon above the frosted search input', () => {
    render(<SpotMarket spotData={[]} />)

    const icon = screen.getByTestId('spot-search-icon')
    const input = screen.getByRole('textbox', { name: 'searchCoin' })
    expect(icon.parentElement).toBe(input.parentElement)
    expect(icon.style.zIndex).toBe('1')
    expect(icon.style.pointerEvents).toBe('none')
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
  })

  it('compact mode keeps favorites: a star in the pair cell toggles and the filter works (#875)', async () => {
    localStorage.removeItem('market_favorites')
    const view = render(
      <SpotMarket
        spotData={[
          coin({ id: 'bitcoin', symbol: 'BTC' }),
          coin({ id: 'ethereum', symbol: 'ETH', rank: 2 }),
        ]}
        compact
      />
    )
    await screen.findAllByText('BTC')

    const star = screen.getByRole('button', { name: 'favorite ETH' })
    // The star lives in the pair cell (first column), not in a column of its own.
    const firstCells = [...view.container.querySelectorAll('tbody tr td:first-child')]
    expect(firstCells.some((td) => td.contains(star))).toBe(true)
    expect(star).toHaveAttribute('aria-pressed', 'false')
    expect(parseFloat(star.style.width)).toBeGreaterThanOrEqual(32)
    expect(parseFloat(star.style.height)).toBeGreaterThanOrEqual(32)

    fireEvent.click(star)
    expect(screen.getByRole('button', { name: 'favorite ETH' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(JSON.parse(localStorage.getItem('market_favorites') ?? '[]')).toEqual(['ethereum'])

    // The favorites filter is always available on phones and narrows the table.
    const filter = screen.getByRole('button', { name: /^.?\s*favorite\s*1$/ })
    fireEvent.click(filter)
    expect(screen.queryByText('BTC')).toBeNull()
    expect(screen.getByText('ETH')).toBeInTheDocument()

    // Un-starring while filtered removes the row and persists the change.
    fireEvent.click(screen.getByRole('button', { name: 'favorite ETH' }))
    expect(screen.queryByText('ETH')).toBeNull()
    expect(JSON.parse(localStorage.getItem('market_favorites') ?? '[]')).toEqual([])
  })

  it('compact star does not trigger the row click (#875)', async () => {
    localStorage.removeItem('market_favorites')
    const onTokenClick = jest.fn()
    render(<SpotMarket spotData={[coin()]} compact onTokenClick={onTokenClick} />)
    await screen.findAllByText('BTC')
    fireEvent.click(screen.getByRole('button', { name: 'favorite BTC' }))
    expect(onTokenClick).not.toHaveBeenCalled()
  })

  it('compact columns fit 360px and 390px phones with room to spare (#875)', async () => {
    const view = render(
      <SpotMarket spotData={[coin({ price: 0.0000072, change24h: -12.52 })]} compact />
    )
    await screen.findAllByText('BTC')
    const table = view.container.querySelector('table') as HTMLElement
    const [, priceTh, changeTh] = [...view.container.querySelectorAll('th')] as HTMLElement[]
    const px = (value: string) => parseFloat(value)
    const padX = px(priceTh.style.paddingLeft) + px(priceTh.style.paddingRight)
    // 13px table font in a monospace face: 0.6em per character.
    const charW = px(table.style.fontSize) * 0.6
    expect(charW).toBeCloseTo(7.8)

    // Change pill: characters + its own horizontal padding, inside the cell padding.
    const pill = screen.getByText(/12\.52%/)
    const pillPad = px(pill.style.paddingLeft) + px(pill.style.paddingRight)
    const changeRoom = px(changeTh.style.width) - padX
    expect(changeRoom - ('-12.52%'.length * charW + pillPad)).toBeGreaterThanOrEqual(12)
    expect(changeRoom - ('+115.67%'.length * charW + pillPad)).toBeGreaterThanOrEqual(8)

    // Price: the longest sub-cent value still fits with its flash padding.
    const price = screen.getByText('$0.000007200')
    const pricePad = px(price.style.paddingLeft) + px(price.style.paddingRight)
    const priceRoom = px(priceTh.style.width) - padX
    expect(priceRoom).toBeGreaterThanOrEqual('$0.000007200'.length * charW + pricePad)

    // Pair column = what is left of the screen: 12px page gutters, 1px borders.
    const star = screen.getByRole('button', { name: 'favorite BTC' })
    const starNet = px(star.style.width) + px(star.style.marginLeft)
    for (const [screenWidth, minNameRoom] of [
      [360, 36],
      [390, 64],
    ]) {
      const tableWidth = screenWidth - 24 - 2
      // No horizontal scroll at this width.
      expect(px(table.style.minWidth)).toBeLessThanOrEqual(tableWidth)
      const pairCol = tableWidth - px(priceTh.style.width) - px(changeTh.style.width)
      const nameRoom = pairCol - padX - starNet - 22 - 2 * 6
      expect(nameRoom).toBeGreaterThanOrEqual(minNameRoom)
    }
  })

  it('compact pair cell shows a 5-letter symbol in full on phones from 360px up (#897)', async () => {
    const view = render(<SpotMarket spotData={[coin({ id: 'moon', symbol: 'MOONS' })]} compact />)
    await screen.findAllByText('MOONS')
    const table = view.container.querySelector('table') as HTMLElement
    const [, priceTh, changeTh] = [...view.container.querySelectorAll('th')] as HTMLElement[]
    const px = (value: string) => parseFloat(value)
    const padX = px(priceTh.style.paddingLeft) + px(priceTh.style.paddingRight)

    // Price and change columns are unchanged.
    expect(priceTh.style.width).toBe('116px')
    expect(changeTh.style.width).toBe('104px')

    // The star keeps its 32px hit area and its accessible state.
    const star = screen.getByRole('button', { name: 'favorite MOONS' })
    expect(px(star.style.width)).toBe(32)
    expect(px(star.style.height)).toBe(32)
    expect(star).toHaveAttribute('aria-pressed', 'false')
    const starNet = px(star.style.width) + px(star.style.marginLeft)

    // The logo sits in the wrapper that narrow phones hide; the symbol is outside it.
    const symbol = within(view.container.querySelector('tbody') as HTMLElement).getByText('MOONS')
    const cell = symbol.parentElement as HTMLElement
    const logo = cell.querySelector('.market-coin-logo') as HTMLElement
    expect(logo).not.toBeNull()
    expect(logo.contains(symbol)).toBe(false)
    const gap = px(cell.style.gap)

    // A long symbol still ends in an ellipsis instead of pushing the columns.
    expect(symbol.style.textOverflow).toBe('ellipsis')
    expect(symbol.style.whiteSpace).toBe('nowrap')

    // Bold uppercase letters in the 13px table font, estimated wide: 0.8em each.
    const needed = 'MOONS'.length * px(table.style.fontSize) * 0.8
    expect(needed).toBeCloseTo(52)

    // [screen width, logo shown?] — the logo (22px) is shown from 390px up only.
    for (const [screenWidth, logoShown] of [
      [360, false],
      [375, false],
      [389, false],
      [390, true],
    ] as const) {
      // 12px page gutters, 1px borders.
      const tableWidth = screenWidth - 24 - 2
      const pairCol = tableWidth - px(priceTh.style.width) - px(changeTh.style.width)
      const nameRoom = pairCol - padX - starNet - (logoShown ? 22 + 2 * gap : gap)
      expect(nameRoom).toBeGreaterThanOrEqual(needed)
    }
    // 360px: 114px column -> 66px for the symbol (38px before, which cut "MOON").
    expect(360 - 24 - 2 - 116 - 104 - padX - starNet - gap).toBe(66)
  })

  it('desktop pair cell keeps its logo outside the narrow-phone wrapper (#897)', async () => {
    const view = render(<SpotMarket spotData={[coin()]} />)
    await screen.findAllByText('BTC')
    expect(view.container.querySelector('.market-coin-logo')).toBeNull()
  })

  it('compact price column holds every price tier at 360px without cutting it (#875)', async () => {
    const tiers: Array<[number, string]> = [
      [0.00000072, '$0.000000720'],
      [0.0000072, '$0.000007200'],
      [3641.73, '$3,641.73'],
      [115000, '$115,000'],
    ]
    const view = render(
      <SpotMarket
        spotData={tiers.map(([price], i) => coin({ id: `c${i}`, symbol: `C${i}`, price }))}
        compact
      />
    )
    await screen.findAllByText('C0')
    const table = view.container.querySelector('table') as HTMLElement
    const priceTh = view.container.querySelectorAll('th')[1] as HTMLElement
    const px = (value: string) => parseFloat(value)
    const room =
      px(priceTh.style.width) - px(priceTh.style.paddingLeft) - px(priceTh.style.paddingRight)
    const charW = px(table.style.fontSize) * 0.6
    // The table itself needs no horizontal scroll on a 360px screen.
    expect(px(table.style.minWidth)).toBeLessThanOrEqual(360 - 24 - 2)
    for (const [, text] of tiers) {
      const node = screen.getByText(text)
      const pad = px(node.style.paddingLeft) + px(node.style.paddingRight)
      expect(text.length * charW + pad).toBeLessThanOrEqual(room)
    }
  })

  it('desktop keeps the full-precision price for a sub-millionth coin (#875)', async () => {
    render(<SpotMarket spotData={[coin({ price: 0.00000072 })]} />)
    await screen.findAllByText('BTC')
    expect(screen.getByText('$0.0000007200')).toBeInTheDocument()
  })

  it('keeps the favorites filter on desktop', async () => {
    render(<SpotMarket spotData={[coin()]} />)
    await screen.findAllByText('BTC')
    expect(screen.getAllByRole('button', { name: /favorite/ }).length).toBeGreaterThan(0)
  })

  it('shows "—" for a zero volume or market cap instead of "$0.00" (#875)', async () => {
    const view = render(<SpotMarket spotData={[coin({ volume24h: 0, marketCap: 0 })]} />)
    await screen.findAllByText('BTC')
    const cells = [...view.container.querySelectorAll('tbody tr:first-child td')].map(
      (td) => td.textContent
    )
    // # / pair / price / change / volume / market cap / favorite
    expect(cells[4]).toBe('—')
    expect(cells[5]).toBe('—')
    expect(screen.queryByText('$0.00')).toBeNull()
  })

  it('shows a change that rounds to zero as flat "0.00%", never "+0.00%" or "-0.00%" (#875)', async () => {
    render(
      <SpotMarket
        spotData={[
          coin({ id: 'a', symbol: 'AAA', change24h: -0.004 }),
          coin({ id: 'b', symbol: 'BBB', change24h: 0.004 }),
          coin({ id: 'c', symbol: 'CCC', change24h: -0.006 }),
        ]}
      />
    )
    await screen.findAllByText('AAA')
    expect(screen.getAllByText('0.00%')).toHaveLength(2)
    expect(screen.getByText('-0.01%')).toBeInTheDocument()
    expect(screen.queryByText(/[+-]0\.00%/)).toBeNull()
  })

  it('shows the initials placeholder until the logo loads, and after it fails (#875)', async () => {
    render(
      <SpotMarket
        spotData={[
          coin({ id: 'a', symbol: 'AVAX', image: 'https://coin-images.coingecko.com/a.png' }),
          coin({ id: 'u', symbol: 'UNI', image: 'https://coin-images.coingecko.com/u.png' }),
        ]}
      />
    )
    await screen.findAllByText('AVAX')
    // Pending (lazy, below the fold): both rows already show initials.
    expect(screen.getAllByTestId('coin-logo-placeholder').map((n) => n.textContent)).toEqual([
      'AV',
      'UN',
    ])

    // next/image reports the load after the decode promise settles.
    fireEvent.load(screen.getByAltText('AVAX icon'))
    await waitFor(() =>
      expect(screen.getAllByTestId('coin-logo-placeholder').map((n) => n.textContent)).toEqual([
        'UN',
      ])
    )

    // A failed logo falls back to the shared icon chain, ending in the same initials.
    fireEvent.error(screen.getByAltText('UNI icon'))
    await waitFor(() => expect(screen.queryByAltText('UNI icon')).toBeNull())
    const fallback = screen.queryByAltText('UNI')
    if (fallback) fireEvent.error(fallback)
    const next = screen.queryByAltText('UNI')
    if (next) fireEvent.error(next)
    expect(screen.getByLabelText('UN')).toBeInTheDocument()
  })

  it('gives the full coin name a tooltip so an ellipsized name stays readable (#875)', async () => {
    const name = 'BlackRock USD Institutional Digital Liquidity Fund'
    render(<SpotMarket spotData={[coin({ symbol: 'BUIDL', id: 'buidl', name })]} />)
    await screen.findAllByText('BUIDL')
    expect(screen.getByText(name)).toHaveAttribute('title', name)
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
