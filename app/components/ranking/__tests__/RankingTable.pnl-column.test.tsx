import { cleanup, render } from '@testing-library/react'
import { RankingTable } from '../RankingTable'
import type { Trader } from '../RankingTableTypes'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

jest.mock('@/lib/hooks/useTableKeyboardNav', () => ({
  useTableKeyboardNav: () => ({
    containerProps: {},
    getRowProps: () => ({}),
  }),
}))

jest.mock('../useRankingTableStyles', () => ({
  useRankingTableStyles: () => undefined,
}))

jest.mock('../TraderRow', () => ({
  TraderRow: ({ trader }: { trader: Trader }) => <div data-testid="row" data-id={trader.id} />,
}))

jest.mock('../MobileRankRows', () => ({
  MobileRankHeader: () => <div data-testid="mobile-rank-header" />,
  TraderMobileRow: () => <div data-testid="card" />,
}))

jest.mock('../../ui/AvatarPreload', () => ({
  AvatarPreload: () => null,
}))

jest.mock('next/dynamic', () => () => () => null)

function trader(id: string, rank: number, overrides: Partial<Trader> = {}): Trader {
  return { id, handle: id, roi: 10, followers: 0, arena_score: 80, rank, ...overrides }
}

function renderDesktop(traders: Trader[]) {
  const view = render(<RankingTable traders={traders} loading={false} loggedIn />)
  const container = view.container.querySelector('.ranking-table-container') as HTMLElement
  return {
    container,
    gridCols: container.style.getPropertyValue('--ranking-grid-cols'),
  }
}

describe('RankingTable PnL column with no displayable value (#907)', () => {
  const originalResizeObserver = global.ResizeObserver
  const originalFetch = global.fetch

  beforeEach(() => {
    localStorage.clear()
    global.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as jest.Mock
    window.matchMedia = jest.fn(
      (query: string) =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
          addListener: jest.fn(),
          removeListener: jest.fn(),
          dispatchEvent: jest.fn(() => false),
        }) as MediaQueryList
    )
  })

  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
    global.fetch = originalFetch
  })

  it('drops the column when no row has a PnL it can show', () => {
    const { container, gridCols } = renderDesktop([
      // No value at all.
      trader('no-pnl', 1, { pnl: null }),
      // A value whose settlement currency is not verified is withheld as "—".
      trader('unverified', 2, { pnl: 5_000, pnl_currency: null }),
    ])

    expect(container).toHaveAttribute('data-hide-pnl')
    expect(gridCols).not.toContain('120px')
  })

  it('keeps the column as soon as one row has a verified PnL', () => {
    const { container, gridCols } = renderDesktop([
      trader('no-pnl', 1, { pnl: null }),
      trader('verified', 2, { pnl: 5_000, pnl_currency: 'USDT' }),
    ])

    expect(container).not.toHaveAttribute('data-hide-pnl')
    expect(gridCols).toContain('120px')
  })
})
