import React from 'react'
import { render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import RankedPortfolioNote from '../RankedPortfolioNote'

let dictionary: Record<string, string> = {}

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => dictionary[key] ?? key }),
}))

describe('RankedPortfolioNote', () => {
  beforeEach(() => {
    dictionary = en as unknown as Record<string, string>
  })

  it('says how many portfolios the trader has and that the best-ranked one is shown', () => {
    render(<RankedPortfolioNote extras={{ ranked_portfolio_count: 2 }} />)

    expect(screen.getByTestId('ranked-portfolio-note')).toHaveTextContent(
      'This trader runs 2 copy-trading portfolios. The best-ranked one is shown here.'
    )
  })

  it.each([
    ['zh', zh, '该交易员有 3 个带单组合，这里展示的是排名最高的一个。'],
    ['ja', ja, '3 件'],
    ['ko', ko, '포트폴리오 3개'],
  ])('renders the count in %s', (_lang, dict, expected) => {
    dictionary = dict as unknown as Record<string, string>
    render(<RankedPortfolioNote extras={{ ranked_portfolio_count: 3 }} />)

    const note = screen.getByTestId('ranked-portfolio-note')
    expect(note).toHaveTextContent(expected)
    expect(note).not.toHaveTextContent('{count}')
  })

  it.each([
    ['a single portfolio', { ranked_portfolio_count: 1 }],
    ['no count', { win_rate: 61 }],
    ['a non-integer count', { ranked_portfolio_count: 2.5 }],
    ['a count sent as text', { ranked_portfolio_count: '2' }],
    ['missing extras', undefined],
    ['null extras', null],
  ])('renders nothing for %s', (_case, extras) => {
    const { container } = render(<RankedPortfolioNote extras={extras} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing rather than the bare key while the dictionary is not loaded', () => {
    dictionary = {}
    const { container } = render(<RankedPortfolioNote extras={{ ranked_portfolio_count: 2 }} />)

    expect(container).toBeEmptyDOMElement()
  })
})
