/**
 * Regression (#694): clicking a sortable header on the homepage fired the
 * sort request AND a page-0 request carrying the old sort. The second request
 * superseded the first, so `fetchPage` resolved false for the sort and the new
 * order/URL never committed. With server-controlled sort + page, the header
 * click must notify only `onSortChange`; the parent resets the page itself.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RankingTable } from '../../ranking/RankingTable'
import type { Trader } from '../../ranking/RankingTableTypes'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

jest.mock('@/lib/hooks/useTableKeyboardNav', () => ({
  useTableKeyboardNav: () => ({ containerProps: {}, getRowProps: () => ({}) }),
}))

jest.mock('../../ranking/useRankingTableStyles', () => ({
  useRankingTableStyles: () => undefined,
}))

jest.mock('../../ranking/TraderRow', () => ({
  TraderRow: ({ trader }: { trader: Trader }) => <div data-testid="row">{trader.id}</div>,
}))

jest.mock('../../ranking/MobileRankRows', () => ({
  MobileRankHeader: jest.requireActual('../../ranking/MobileRankRows').MobileRankHeader,
  TraderMobileRow: ({ trader }: { trader: Trader }) => <div data-testid="card">{trader.id}</div>,
}))

jest.mock('../../ui/AvatarPreload', () => ({ AvatarPreload: () => null }))

jest.mock('next/dynamic', () => () => () => null)

function makeTraders(n: number): Trader[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t-${i + 1}`,
    handle: `T ${i + 1}`,
    roi: 10,
    followers: 0,
    arena_score: 80,
    rank: i + 1,
  }))
}

function setViewport(mobile: boolean) {
  window.matchMedia = jest.fn(
    (query: string) =>
      ({
        matches: query === '(max-width: 767px)' ? mobile : false,
        media: query,
        onchange: null,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: jest.fn(() => false),
      }) as MediaQueryList
  )
}

describe('RankingTable server sort issues exactly one request', () => {
  const originalResizeObserver = global.ResizeObserver
  const originalIO = global.IntersectionObserver
  const originalFetch = global.fetch

  beforeEach(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    global.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as jest.Mock
    setViewport(true)
  })

  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
    global.IntersectionObserver = originalIO
    global.fetch = originalFetch
  })

  it('does not call onPageChange when the parent controls sort and page', () => {
    const onSortChange = jest.fn()
    const onPageChange = jest.fn()
    render(
      <RankingTable
        traders={makeTraders(5)}
        loading={false}
        loggedIn
        controlledPage={1}
        controlledSortColumn="score"
        controlledSortDir="desc"
        onSortChange={onSortChange}
        onPageChange={onPageChange}
        hasMore={false}
      />
    )
    const select = screen.getByRole('combobox', { name: 'rankingMobileSortLabel' })
    fireEvent.change(select, { target: { value: 'roi:desc' } })
    expect(onSortChange).toHaveBeenCalledTimes(1)
    expect(onSortChange).toHaveBeenCalledWith('roi', 'desc')
    expect(onPageChange).not.toHaveBeenCalled()
  })
})
