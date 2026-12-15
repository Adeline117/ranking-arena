import { render, screen, within } from '@testing-library/react'
import PortfolioCurrentView from '../PortfolioCurrentView'
import type { PortfolioItem } from '@/lib/data/trader'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/common/CryptoIcon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />,
}))

const items = [
  { market: 'ETH-USDT-SWAP', direction: 'short', invested: 29.6, pnl: 1057.71 },
  { market: 'BTC-USDT-SWAP', direction: 'long', invested: 48.5, pnl: -12.5 },
] as unknown as PortfolioItem[]

function renderView() {
  render(
    <PortfolioCurrentView
      items={items}
      hoveredRow={null}
      selectedMarket={null}
      onHoverRow={() => {}}
      onSelectMarket={() => {}}
    />
  )
  return screen.getAllByRole('row').slice(1)
}

describe('PortfolioCurrentView on a phone (#1141)', () => {
  it('repeats each position’s direction under its market name', () => {
    const [eth, btc] = renderView()

    const ethMarket = within(eth).getAllByRole('cell')[0]
    expect(ethMarket).toHaveTextContent('ETH-USDT-SWAP')
    expect(ethMarket.querySelector('.pf-direction-inline')).toHaveTextContent('short')
    expect(ethMarket.querySelector('.pf-direction-inline')).toHaveAttribute(
      'data-direction',
      'short'
    )
    expect(
      within(btc).getAllByRole('cell')[0].querySelector('.pf-direction-inline')
    ).toHaveTextContent('long')
  })

  it('marks the direction column and the weight bar as the parts a phone drops', () => {
    const [eth] = renderView()
    const cells = within(eth).getAllByRole('cell')

    // The dropped column is exactly the one whose text the market cell repeats.
    expect(cells[1]).toHaveClass('pf-col-direction')
    expect(cells[1]).toHaveTextContent('short')
    expect(screen.getByRole('columnheader', { name: 'direction' })).toHaveClass('pf-col-direction')
    // Weight keeps its number; only the bar is marked.
    expect(cells[2]).toHaveTextContent('29.6%')
    expect(cells[2].querySelector('.pf-weight-bar')).not.toHaveTextContent('29.6%')
    expect(cells[3]).toHaveTextContent('+1057.71%')
  })

  it('keeps the market name in valid markup (no paragraph inside a span)', () => {
    renderView()

    expect(document.querySelector('span p')).toBeNull()
  })
})
