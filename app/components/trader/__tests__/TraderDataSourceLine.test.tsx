import { render, screen } from '@testing-library/react'
import TraderDataSourceLine, { traderOriginalPageUrl } from '../TraderDataSourceLine'

const dictionary: Record<string, string> = {
  provenanceSource: 'Source',
  traderDataSourceBoard: '{exchange} public leaderboard ({type})',
  traderDataSourceTime: 'exchange data as of',
  traderDataSourceTimeUnknown: 'data time unknown',
  traderDataSourceOriginal: 'View on {exchange}',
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

  it('offers no "original page" link when the exchange URL does not name the trader', () => {
    render(<TraderDataSourceLine source="btcc" traderKey="4321" asOf={null} />)

    expect(screen.getByTestId('trader-data-source')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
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

  it('returns null for a listing or home page URL, and for an unknown source', () => {
    expect(traderOriginalPageUrl('bitunix', '4321')).toBeNull()
    expect(traderOriginalPageUrl('not_a_source', '4321')).toBeNull()
    expect(traderOriginalPageUrl('binance_futures', '')).toBeNull()
  })
})
