import { render } from '@testing-library/react'
import HistoryVerificationNotice from '../HistoryVerificationNotice'
import PortfolioTab from '../tabs/PortfolioTab'
import { HISTORY_VERIFICATION_NOTICE_PUBLISHED } from '../history-verification-publication'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

describe('history verification marker while unpublished', () => {
  it('is unpublished for the first public launch', () => {
    expect(HISTORY_VERIFICATION_NOTICE_PUBLISHED).toBe(false)
  })

  it('renders nothing', () => {
    const { container } = render(<HistoryVerificationNotice />)
    expect(container).toBeEmptyDOMElement()
  })

  it('leaves an empty Portfolio tab to its ordinary empty state', () => {
    const { queryByTestId, getByText } = render(
      <PortfolioTab
        visited
        portfolio={[]}
        positionHistory={[]}
        historyCompleteness={null}
        source="binance_futures"
        isPro={false}
        onUnlock={() => {}}
        historyUnderVerification
      />
    )
    expect(queryByTestId('history-verification-notice')).toBeNull()
    expect(getByText('noPortfolioData')).toBeInTheDocument()
  })
})
