import { render, screen } from '@testing-library/react'
import CompareFloatingBar from '../CompareFloatingBar'
import { useComparisonStore } from '@/lib/stores/comparisonStore'

jest.mock('next/navigation', () => ({ usePathname: () => '/' }))
jest.mock('../../Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

describe('CompareFloatingBar names (#1520)', () => {
  it('shows an exchange-masked name as the exchange and id tail', () => {
    useComparisonStore.setState({
      isBarExpanded: true,
      selectedTraders: [{ id: '1020034', source: 'kucoin', handle: 'ama***@gmail.com' }],
    } as never)

    render(<CompareFloatingBar />)

    expect(screen.getByText('KuCoin #020034')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'removeFromCompare: KuCoin #020034' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/ama\*\*\*/)).toBeNull()
  })
})
