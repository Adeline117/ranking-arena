import { render, screen } from '@testing-library/react'
import PortfolioTab from '../PortfolioTab'
import PortfolioCurrentView from '../../PortfolioCurrentView'
import zh from '@/lib/i18n/zh'
import en from '@/lib/i18n/en'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'

const mockPortfolioTable = jest.fn((_props: Record<string, unknown>) => (
  <div data-testid="portfolio-table" />
))

jest.mock('next/dynamic', () => () => (props: Record<string, unknown>) => mockPortfolioTable(props))
// Render the real zh copy so the test pins what the user reads.
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) => (require('@/lib/i18n/zh').default as Record<string, string>)[key] ?? key,
    language: 'zh',
  }),
}))

const baseProps = {
  visited: true,
  portfolio: [],
  positionHistory: [],
  historyCompleteness: null,
  source: 'toobit_futures',
  isPro: true,
  onUnlock: jest.fn(),
}

describe('positions the source declined as not public (#843)', () => {
  beforeEach(() => jest.clearAllMocks())

  it('has the copy in every supported language', () => {
    expect(zh.positionsNotPublic).toBe('该交易员已将持仓设为不公开。')
    expect(en.positionsNotPublic).toBe('This trader has made their positions private.')
    expect(ja.positionsNotPublic).toBeTruthy()
    expect(ko.positionsNotPublic).toBeTruthy()
  })

  it('says the positions are not public instead of the generic empty state', () => {
    render(<PortfolioTab {...baseProps} positionsNotPublic />)

    expect(screen.getByText('该交易员已将持仓设为不公开。')).toBeInTheDocument()
    expect(screen.queryByText(zh.noPortfolioData)).not.toBeInTheDocument()
    expect(screen.queryByTestId('portfolio-table')).not.toBeInTheDocument()
  })

  it('keeps the generic empty state when the source did not decline', () => {
    render(<PortfolioTab {...baseProps} />)

    expect(screen.queryByText('该交易员已将持仓设为不公开。')).not.toBeInTheDocument()
    expect(screen.getByText(zh.noPortfolioData)).toBeInTheDocument()
  })

  it('passes the reason to the table when position history is still shown', () => {
    const history = [{ symbol: 'BTCUSDT' }] as unknown as typeof baseProps.positionHistory
    render(<PortfolioTab {...baseProps} positionHistory={history} positionsNotPublic />)

    expect(mockPortfolioTable).toHaveBeenCalledWith(
      expect.objectContaining({ positionsNotPublic: true })
    )
  })

  it('the current-positions view shows the line in place of "no current positions"', () => {
    render(
      <PortfolioCurrentView
        items={[]}
        positionsNotPublic
        hoveredRow={null}
        selectedMarket={null}
        onHoverRow={jest.fn()}
        onSelectMarket={jest.fn()}
      />
    )

    expect(screen.getByText('该交易员已将持仓设为不公开。')).toBeInTheDocument()
    expect(screen.queryByText(zh.noCurrentPositions)).not.toBeInTheDocument()
  })
})
