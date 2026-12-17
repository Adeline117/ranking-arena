import { render, screen } from '@testing-library/react'
import SearchElsewhereMatches from '../SearchElsewhereMatches'
import type { Trader } from '../../ranking/RankingTableTypes'

jest.mock('../../Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

describe('SearchElsewhereMatches names (#1520)', () => {
  it('shows an exchange-masked name as the exchange and id tail', () => {
    const traders = [
      { id: '1020034', source: 'kucoin', handle: 'ama***@gmail.com' },
      { id: 'w1', source: 'bybit', handle: 'Whale' },
    ] as unknown as Trader[]

    render(<SearchElsewhereMatches traders={traders} />)

    expect(screen.getByRole('link', { name: /KuCoin #020034/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Whale/ })).toBeInTheDocument()
    expect(screen.queryByText(/ama\*\*\*/)).toBeNull()
  })
})
