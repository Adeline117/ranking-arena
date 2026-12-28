/**
 * #1621 PR-D: the filter panel's style chips are Arena's unified categories
 * (from exchange labels), not the retired client-side heuristic styles. The
 * chip only reports the choice; the parent fetches the filtered cohort.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RankingFilters } from '../RankingFilters'
import {
  STYLE_CATEGORY_IDS,
  STYLE_CATEGORY_LABEL_KEYS,
} from '@/lib/rankings/trading-style-categories'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

type Props = Parameters<typeof RankingFilters>[0]

function renderFilters(overrides: Partial<Props> = {}) {
  const props: Props = {
    category: 'all',
    onCategoryChange: jest.fn(),
    isPro: false,
    filterOpen: true,
    onFilterToggle: jest.fn(),
    visibleColumns: ['score', 'roi'],
    showColumnSettings: false,
    onShowColumnSettings: jest.fn(),
    onToggleColumn: jest.fn(),
    onResetColumns: jest.fn(),
    scoreGradeFilter: 'all',
    onScoreGradeFilterChange: jest.fn(),
    traders: [],
    ...overrides,
  }
  return render(<RankingFilters {...props} />)
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('RankingFilters style category chips (#1621)', () => {
  it('shows All plus the eight unified categories and the coverage note, for free users', () => {
    renderFilters({ onStyleCategoryChange: jest.fn() })
    const panel = screen.getByTestId('style-category-filter')
    const labels = within(panel)
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(labels).toEqual([
      'rankingStyleAll',
      ...STYLE_CATEGORY_IDS.map((id) => STYLE_CATEGORY_LABEL_KEYS[id]),
    ])
    expect(within(panel).getByText('styleCategoryFilterNote')).toBeInTheDocument()
    // Free: no paywall around the chips.
    expect(within(panel).queryByText(/upgrade|pro/i)).not.toBeInTheDocument()
  })

  it('no longer renders the retired heuristic style chips', () => {
    renderFilters({ onStyleCategoryChange: jest.fn() })
    for (const old of [
      'tradingStyleScalper',
      'tradingStyleSwing',
      'tradingStylePosition',
      'tradingStyleTrend',
      'tradingStyleDay',
    ]) {
      expect(screen.queryByText(old)).not.toBeInTheDocument()
    }
  })

  it('reports the clicked category to the parent and marks the active chip', () => {
    const onStyleCategoryChange = jest.fn()
    const { rerender } = renderFilters({ onStyleCategoryChange })
    fireEvent.click(screen.getByRole('button', { name: 'styleCategoryShortTerm' }))
    expect(onStyleCategoryChange).toHaveBeenCalledWith('short_term')
    // The chip does not write the URL itself: the parent commits `style`
    // only after the filtered page has loaded.
    expect(window.location.search).toBe('')

    rerender(
      <RankingFilters
        category="all"
        onCategoryChange={jest.fn()}
        isPro={false}
        filterOpen
        onFilterToggle={jest.fn()}
        visibleColumns={['score']}
        showColumnSettings={false}
        onShowColumnSettings={jest.fn()}
        onToggleColumn={jest.fn()}
        onResetColumns={jest.fn()}
        scoreGradeFilter="all"
        onScoreGradeFilterChange={jest.fn()}
        traders={[]}
        styleCategory="short_term"
        onStyleCategoryChange={onStyleCategoryChange}
      />
    )
    expect(screen.getByRole('button', { name: 'styleCategoryShortTerm' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    fireEvent.click(screen.getByRole('button', { name: 'rankingStyleAll' }))
    expect(onStyleCategoryChange).toHaveBeenLastCalledWith(null)
  })

  it('hides the style section when the parent cannot filter by style', () => {
    renderFilters()
    expect(screen.queryByTestId('style-category-filter')).not.toBeInTheDocument()
  })
})
