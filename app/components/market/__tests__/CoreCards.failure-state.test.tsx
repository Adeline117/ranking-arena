import { fireEvent, render, screen, within } from '@testing-library/react'
import CoreCards from '../CoreCards'
import type { SpotCoin } from '@/lib/hooks/useMarketSpot'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) =>
      (
        ({
          marketDataError: 'Market data failed to load',
          loadFailedRetryShort: 'Failed to load, please retry',
          retry: 'Retry',
          noGainers: 'No gainers',
          noLosers: 'No losers',
          gainersTop5: 'Top gainers',
          losersTop5: 'Top losers',
          fundFlow: 'Exchange volume',
          dataUnavailable: 'Unavailable',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

const coin = (symbol: string, change24h: number, price = 1): SpotCoin => ({
  id: symbol.toLowerCase(),
  symbol,
  name: symbol,
  image: '',
  price,
  change24h,
  high24h: price,
  low24h: price,
  volume24h: 1,
  marketCap: 1,
  rank: 1,
})

function card(title: string) {
  return screen.getByText(title).closest('div')!.parentElement as HTMLElement
}

describe('CoreCards terminal load states', () => {
  it('hides the retired fund-flow card while spot failures retain retry', () => {
    const retry = jest.fn()
    const view = render(<CoreCards failed onRetry={retry} />)

    expect(screen.getAllByRole('alert')).toHaveLength(2)
    expect(screen.queryByText('Unavailable')).toBeNull()
    expect(screen.queryByText('Exchange volume')).toBeNull()
    expect(view.container.querySelector('.skeleton')).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0])
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('renders genuine successful empties as empty copy, not errors or loading', () => {
    const view = render(<CoreCards rows={[]} />)

    expect(screen.getByText('No gainers')).toBeInTheDocument()
    expect(screen.getByText('No losers')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(view.container.querySelector('.skeleton')).not.toBeInTheDocument()
  })

  it('limits skeletons to pending requests', () => {
    const view = render(<CoreCards pending />)
    expect(view.container.querySelectorAll('.skeleton')).toHaveLength(2)
  })

  it('never issues its own market request; it only reads the shared rows (#823)', () => {
    const originalFetch = global.fetch
    const fetchSpy = jest.fn()
    global.fetch = fetchSpy as unknown as typeof fetch
    try {
      render(<CoreCards rows={[coin('BTC', 1, 60000)]} />)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      global.fetch = originalFetch
    }
  })
})

describe('CoreCards gainers/losers come from the table rows (#823)', () => {
  it('sorts strictly by change %, excludes 0% and finds the largest drops', () => {
    render(
      <CoreCards
        rows={[
          coin('TRX', 0.81, 0.2913),
          coin('BNB', 0.31, 564.82),
          coin('WIF', 0.04),
          coin('MATIC', 0),
          coin('BTW', 5.47),
          coin('RAIN', -10.01),
          coin('NEAR', -5.36),
          coin('ZEC', -8.67, 794.25),
        ]}
      />
    )

    const gainers = within(card('Top gainers'))
      .getAllByText(/^[A-Z]+$/)
      .map((n) => n.textContent)
    expect(gainers).toEqual(['BTW', 'TRX', 'BNB', 'WIF'])

    const losers = within(card('Top losers'))
      .getAllByText(/^[A-Z]+$/)
      .map((n) => n.textContent)
    expect(losers).toEqual(['RAIN', 'ZEC', 'NEAR'])
  })

  it('shows the same formatted price as the table row for the same coin', () => {
    render(<CoreCards rows={[coin('ZEC', -8.67, 794.25)]} />)
    expect(within(card('Top losers')).getByText('$794.25')).toBeInTheDocument()
  })

  it('says "just now" for a fresh check instead of "0s ago" (#875)', () => {
    render(<CoreCards rows={[coin('AAA', 1)]} updatedAt={Date.now()} />)
    expect(screen.getByText('marketPriceFeedCheckedJustNow')).toBeInTheDocument()
    expect(screen.queryByText(/timeSecondsAgo/)).toBeNull()
  })

  it('keeps the elapsed time once the check is older than ten seconds (#875)', () => {
    render(<CoreCards rows={[coin('AAA', 1)]} updatedAt={Date.now() - 30_500} />)
    expect(screen.getByText('marketPriceFeedChecked timeSecondsAgo')).toBeInTheDocument()
    expect(screen.queryByText('marketPriceFeedCheckedJustNow')).toBeNull()
  })
})
