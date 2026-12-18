import { fireEvent, render, screen } from '@testing-library/react'
import TraderDataSourceLine, { traderOriginalPageUrl } from '../TraderDataSourceLine'

const dictionary: Record<string, string> = {
  provenanceSource: 'Source',
  traderDataSourceBoard: '{exchange} public leaderboard ({type})',
  traderDataSourceDerived: '{exchange} ({type}) account detail pages',
  traderDataSourceDerivedTip: 'No leaderboard for this period; assembled from detail pages.',
  traderDataSourceBoardTime: 'leaderboard time',
  traderDataSourceTime: 'exchange data as of',
  traderDataSourceTimeUnknown: 'data time unknown',
  traderDataSourceOriginal: 'View on {exchange}',
  traderDataSourceEarlierValues: 'Some metrics were captured earlier, oldest {time}',
  exchangePageTypeFutures: 'Futures',
  exchangePageTypeSpot: 'Spot',
  exchangePageTypeDefi: 'DeFi / On-Chain',
}
let loaded = true

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) => (loaded ? (dictionary[key] ?? key) : key),
  }),
}))

describe('TraderDataSourceLine (#954)', () => {
  beforeEach(() => {
    loaded = true
  })

  it('names the exchange board, the exchange data time and the trader page there', () => {
    const asOf = new Date(Date.now() - 3 * 3_600_000).toISOString()
    render(
      <TraderDataSourceLine source="binance_futures" traderKey="4321" handle="Alice" asOf={asOf} />
    )

    const line = screen.getByTestId('trader-data-source')
    expect(line).toHaveTextContent('Source: Binance public leaderboard (Futures)')
    expect(line).toHaveTextContent('exchange data as of')
    expect(line.querySelector('time')).toHaveAttribute('dateTime', asOf)
    const link = screen.getByRole('link', { name: /View on Binance/ })
    expect(link).toHaveAttribute('href', expect.stringContaining('/lead-details/4321'))
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('says the data time is unknown instead of showing the epoch sentinel or "now"', () => {
    render(
      <TraderDataSourceLine source="binance_futures" traderKey="4321" asOf="1970-01-01T00:00:00Z" />
    )

    const line = screen.getByTestId('trader-data-source')
    expect(line).toHaveTextContent('data time unknown')
    expect(line.querySelector('time')).toBeNull()
  })

  it('offers no "original page" link for a source without a per-trader page', () => {
    render(
      <TraderDataSourceLine
        source="mexc_futures"
        sourceAliases={['mexc']}
        traderKey="4321"
        asOf={null}
      />
    )

    expect(screen.getByTestId('trader-data-source')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows a serving slug as its exchange and board type, never the internal name', () => {
    render(<TraderDataSourceLine source="blofin_futures" traderKey="77" asOf={null} />)

    const line = screen.getByTestId('trader-data-source')
    expect(line).toHaveTextContent('Source: BloFin public leaderboard (Futures)')
    expect(line).not.toHaveTextContent('blofin_futures')
  })

  it('finds the trader page of a serving slug through its public alias', () => {
    render(
      <TraderDataSourceLine
        source="blofin_futures"
        sourceAliases={['blofin']}
        traderKey="77"
        asOf={null}
      />
    )

    expect(screen.getByRole('link', { name: /View on BloFin/ })).toHaveAttribute(
      'href',
      expect.stringContaining('/copy-trade/details/77')
    )
  })

  it('renders nothing before the dictionary has loaded, never a bare key', () => {
    loaded = false
    const { container } = render(
      <TraderDataSourceLine source="binance_futures" traderKey="4321" asOf={null} />
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing without a source', () => {
    const { container } = render(<TraderDataSourceLine source={null} traderKey="1" asOf={null} />)

    expect(container).toBeEmptyDOMElement()
  })
})

describe('traderOriginalPageUrl', () => {
  it('returns the trader page for a source whose URL carries the trader id', () => {
    expect(traderOriginalPageUrl('hyperliquid', '0xabc')).toContain('0xabc')
  })

  it('returns null for a source without a per-trader page, and for an unknown source', () => {
    expect(traderOriginalPageUrl('toobit_futures', '4321')).toBeNull()
    expect(traderOriginalPageUrl('bitfinex', '4321')).toBeNull()
    expect(traderOriginalPageUrl('not_a_source', '4321')).toBeNull()
    expect(traderOriginalPageUrl('binance_futures', '')).toBeNull()
  })

  it('links a registry slug to the trader page without needing its public alias', () => {
    expect(traderOriginalPageUrl('btcc_futures', '4321')).toBe(
      'https://www.btcc.com/en-US/copy-trading/4321'
    )
  })

  it('uses the handle where the exchange addresses traders by handle', () => {
    expect(traderOriginalPageUrl('etoro', '4321', 'alice')).toContain('/people/alice/')
  })
})

describe('TraderDataSourceLine for a period the exchange has no leaderboard for (#1264)', () => {
  beforeEach(() => {
    loaded = true
  })

  const asOf = new Date(Date.now() - 3 * 3_600_000).toISOString()

  it('says the figures come from detail pages instead of naming a leaderboard', () => {
    render(<TraderDataSourceLine source="okx_futures" traderKey="K1" asOf={asOf} derivedPeriod />)

    const line = screen.getByTestId('trader-data-source')
    expect(line).toHaveTextContent('Source: OKX (Futures) account detail pages')
    expect(line).not.toHaveTextContent('public leaderboard')
    // The time shown is the board's, not each row's: labelled as such.
    expect(line).toHaveTextContent('leaderboard time')
    expect(line).not.toHaveTextContent('exchange data as of')
    expect(line.querySelector('time')).toHaveAttribute('dateTime', asOf)
  })

  it('offers the explanation through a control keyboard and touch users can open', () => {
    render(<TraderDataSourceLine source="okx_futures" traderKey="K1" asOf={asOf} derivedPeriod />)
    const tip = 'No leaderboard for this period; assembled from detail pages.'

    // A focusable button that carries the text for assistive technology …
    const help = screen.getByRole('button', { name: tip })
    expect(help).toHaveAttribute('tabindex', '0')
    expect(screen.queryByText(tip)).not.toBeInTheDocument()
    // … opens from the keyboard …
    fireEvent.keyDown(help, { key: 'Enter' })
    expect(screen.getByText(tip)).toBeInTheDocument()
    fireEvent.keyDown(help, { key: 'Enter' })
    expect(screen.queryByText(tip)).not.toBeInTheDocument()
    // … and on tap.
    fireEvent.click(help)
    expect(screen.getByText(tip)).toBeInTheDocument()
  })

  it('keeps the leaderboard wording for a native period', () => {
    render(<TraderDataSourceLine source="okx_futures" traderKey="K1" asOf={asOf} />)

    const line = screen.getByTestId('trader-data-source')
    expect(line).toHaveTextContent('OKX public leaderboard (Futures)')
    expect(line).toHaveTextContent('exchange data as of')
    expect(line.querySelector('[data-derived-period]')).toBeNull()
  })

  it('notes metrics captured well before the board time (#1460)', () => {
    const asOf = new Date(Date.now() - 1 * 3_600_000).toISOString()
    const oldest = new Date(Date.now() - 5 * 3_600_000).toISOString()
    const { rerender } = render(
      <TraderDataSourceLine
        source="binance_futures"
        traderKey="4321"
        asOf={asOf}
        oldestValueAsOf={oldest}
      />
    )
    expect(screen.getByTestId('trader-data-source')).toHaveTextContent(
      /Some metrics were captured earlier, oldest 5 hours? ago/
    )

    // Ten minutes older is the same capture round: no note.
    rerender(
      <TraderDataSourceLine
        source="binance_futures"
        traderKey="4321"
        asOf={asOf}
        oldestValueAsOf={new Date(Date.parse(asOf) - 10 * 60_000).toISOString()}
      />
    )
    expect(screen.getByTestId('trader-data-source')).not.toHaveTextContent('captured earlier')

    // A derived period's time is already the row's oldest value.
    rerender(
      <TraderDataSourceLine
        source="binance_futures"
        traderKey="4321"
        asOf={asOf}
        oldestValueAsOf={oldest}
        derivedPeriod
      />
    )
    expect(screen.getByTestId('trader-data-source')).not.toHaveTextContent('captured earlier')
  })
})
