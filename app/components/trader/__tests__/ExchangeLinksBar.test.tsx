import { render, screen } from '@testing-library/react'
import ExchangeLinksBar from '../ExchangeLinksBar'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) =>
      ({ copyTradeOn: 'Copy on {exchange}', dexViewOn: 'View on {platform}' })[key] ?? key,
  }),
}))
jest.mock('@/lib/tracking', () => ({ sendTrackingEvent: jest.fn() }))
jest.mock('@/lib/config/affiliate', () => ({ getAffiliateReferral: () => null }))

describe('ExchangeLinksBar (#1635)', () => {
  it('links a registry slug to the trader page and names the exchange, not the slug', () => {
    render(<ExchangeLinksBar primary={{ platform: 'btcc_futures', traderKey: '4014355' }} />)

    const link = screen.getByRole('link', { name: /Copy on BTCC/ })
    expect(link).toHaveAttribute('href', 'https://www.btcc.com/en-US/copy-trading/4014355')
    expect(link).not.toHaveTextContent('btcc_futures')
  })

  it('links a source that had no key before', () => {
    render(<ExchangeLinksBar primary={{ platform: 'kucoin_futures', traderKey: '1007359' }} />)

    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'https://www.kucoin.com/copytrading/trader-profile/1007359'
    )
  })

  it.each(['bybit_mt5', 'bitget_cfd', 'toobit_futures', 'htx_futures', 'mexc_futures'])(
    'renders nothing for %s, which has no per-trader page',
    (platform) => {
      const { container } = render(<ExchangeLinksBar primary={{ platform, traderKey: '4321' }} />)

      expect(container).toBeEmptyDOMElement()
    }
  )

  it('keeps the linked accounts that have a page and drops the ones that do not', () => {
    render(
      <ExchangeLinksBar
        primary={{ platform: 'bybit_mt5', traderKey: 'e+EN9Wug6XaphxcisER1Vg==' }}
        linkedAccounts={[{ platform: 'lbank_futures', traderKey: 'LBA1I18319' }]}
      />
    )

    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute(
      'href',
      'https://www.lbank.com/copy-trading/lead-trader/LBA1I18319'
    )
  })
})
