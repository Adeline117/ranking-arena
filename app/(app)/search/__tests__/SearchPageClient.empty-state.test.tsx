import { render, screen } from '@testing-library/react'

let mockPathname = '/search'

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => mockPathname,
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => () => null,
}))

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: undefined, error: null, isLoading: false, refetch: jest.fn() }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

jest.mock('@/lib/hooks/useDebounce', () => ({
  useDebounce: (value: string) => value,
}))

jest.mock('@/lib/features', () => ({
  features: { social: true },
}))

jest.mock('@/lib/services/search-history', () => ({
  getLocalHistory: () => [],
  addToHistory: jest.fn(),
  clearHistory: jest.fn(),
}))

jest.mock('@/lib/analytics/track', () => ({
  trackEvent: jest.fn(),
}))

import SearchPageClient from '../SearchPageClient'
import NavSearchBar from '@/app/components/layout/NavSearchBar'

function renderNavSearch() {
  return render(
    <NavSearchBar
      searchRef={{ current: null }}
      searchQuery=""
      setSearchQuery={jest.fn()}
      showSearchDropdown={false}
      setShowSearchDropdown={jest.fn()}
      onSearch={jest.fn()}
    />
  )
}

describe('/search empty state (#908 group 1)', () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, json: async () => ({}) })
    mockPathname = '/search'
  })

  it('shows the search hint once: as the short placeholder of the page input', () => {
    render(<SearchPageClient />)

    const inputs = screen.getAllByRole('textbox')
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toHaveAttribute('placeholder', 'searchPagePlaceholder')
    // The long hint is not repeated as a paragraph under the heading.
    expect(screen.queryByText('searchPlaceholder')).not.toBeInTheDocument()
    expect(screen.queryByText('searchPrompt')).not.toBeInTheDocument()
  })

  it('does not render the top-nav search box on /search, but keeps its slot', () => {
    const { container } = renderNavSearch()

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(container.querySelector('.top-nav-search')).toBeInTheDocument()
  })

  it('still renders the top-nav search box on other pages', () => {
    mockPathname = '/rankings'
    renderNavSearch()

    expect(screen.getByRole('combobox')).toBeInTheDocument()
  })
})
