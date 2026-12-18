import React from 'react'
import { render, screen } from '@testing-library/react'

const useQuery = jest.fn()

jest.mock('@tanstack/react-query', () => ({ useQuery: (...args: unknown[]) => useQuery(...args) }))
jest.mock('@/lib/hooks/useDeferredKey', () => ({ useDeferredKey: () => true }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))

import NewsFlash, { NEWS_FLASH_MAX_AGE_MS, hasFreshNews } from '../NewsFlash'

const NOW = Date.parse('2026-12-03T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

function item(id: string, ageMs: number) {
  return {
    id,
    title: `Headline ${id}`,
    title_zh: null,
    title_en: `Headline ${id}`,
    source: 'Wire',
    published_at: new Date(NOW - ageMs).toISOString(),
  }
}

function loaded(news: unknown[]) {
  useQuery.mockReturnValue({ data: { news }, error: null, isLoading: false, refetch: jest.fn() })
}

// #874: the card sat in three sidebars showing one two-week-old headline.
describe('NewsFlash freshness', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW)
    useQuery.mockReset()
  })
  afterEach(() => jest.useRealTimers())

  it('is not rendered when the newest item is older than the window', () => {
    loaded([item('old', 14 * DAY), item('older', 20 * DAY)])
    const { container } = render(<NewsFlash />)

    expect(container).toBeEmptyDOMElement()
  })

  it('is not rendered when the feed is empty', () => {
    loaded([])
    const { container } = render(<NewsFlash />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows the list while the newest item is recent', () => {
    loaded([item('fresh', 2 * 60 * 60 * 1000), item('old', 14 * DAY)])
    render(<NewsFlash />)

    expect(screen.getByText('sidebarNewsFlash')).toBeInTheDocument()
    expect(screen.getByText('Headline fresh')).toBeInTheDocument()
    expect(screen.getByText('Headline old')).toBeInTheDocument()
  })

  it('keeps the card while loading and when the request failed', () => {
    useQuery.mockReturnValue({ data: undefined, error: null, isLoading: true, refetch: jest.fn() })
    const loading = render(<NewsFlash />)
    expect(loading.getByText('sidebarNewsFlash')).toBeInTheDocument()
    loading.unmount()

    useQuery.mockReturnValue({
      data: undefined,
      error: new Error('HTTP 500'),
      isLoading: false,
      refetch: jest.fn(),
    })
    render(<NewsFlash />)
    expect(screen.getByText('sidebarLoadFailed')).toBeInTheDocument()
  })

  it('treats the window edge and unparseable dates explicitly', () => {
    expect(hasFreshNews([item('edge', NEWS_FLASH_MAX_AGE_MS)], NOW)).toBe(true)
    expect(hasFreshNews([item('past', NEWS_FLASH_MAX_AGE_MS + 1)], NOW)).toBe(false)
    expect(hasFreshNews([{ published_at: 'not-a-date' }], NOW)).toBe(false)
  })
})

// #1654: category chips must clear AA on their own tint in both themes.
describe('NewsFlash category chip', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW)
    useQuery.mockReset()
  })
  afterEach(() => jest.useRealTimers())

  it('mixes body colour into the category colour', () => {
    loaded([{ ...item('alt', 60 * 60 * 1000), category: 'altcoin' }])
    render(<NewsFlash />)

    const chip = screen.getByText('newsFlash_cat_altcoin')
    expect(chip.style.color).toContain('color-mix')
    expect(chip.style.color).toContain('var(--color-chart-blue)')
    expect(chip.style.color).toContain('var(--color-text-primary)')
  })
})
