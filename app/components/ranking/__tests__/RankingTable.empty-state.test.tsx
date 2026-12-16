import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RankingTable } from '../RankingTable'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    // Templated keys keep their placeholder so a dropped replacement shows up.
    t: (key: string) => (key === 'rankingExchangeEmptyTitle' ? 'No {exchange} board' : key),
    language: 'en',
  }),
}))
jest.mock('@/lib/hooks/useTableKeyboardNav', () => ({
  useTableKeyboardNav: () => ({ containerProps: {}, getRowProps: () => ({}) }),
}))
jest.mock('../useRankingTableStyles', () => ({ useRankingTableStyles: () => undefined }))
jest.mock('../../ui/AvatarPreload', () => ({ AvatarPreload: () => null }))
jest.mock('next/dynamic', () => () => () => null)

describe('RankingTable empty / error states', () => {
  const originalResizeObserver = global.ResizeObserver
  beforeEach(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    window.matchMedia = jest.fn(
      (query: string) =>
        ({
          matches: false,
          media: query,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        }) as unknown as MediaQueryList
    )
  })
  afterEach(() => {
    cleanup()
    global.ResizeObserver = originalResizeObserver
  })

  it('unfiltered + stale shows the refreshing copy (not a generic "no data")', () => {
    render(<RankingTable traders={[]} loading={false} loggedIn isStale onRetry={jest.fn()} />)
    expect(screen.getByText('rankingsRefreshingTitle')).toBeInTheDocument()
    expect(screen.queryByText('noTraderData')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'retry' })).toHaveLength(1)
  })

  it('unfiltered + fresh shows the empty-period copy', () => {
    render(<RankingTable traders={[]} loading={false} loggedIn />)
    expect(screen.getByText('rankingsEmptyPeriodTitle')).toBeInTheDocument()
  })

  it('filters-only empty state resets filters instead of a no-op "clear search"', () => {
    const onResetFilters = jest.fn()
    render(
      <RankingTable
        traders={[]}
        loading={false}
        loggedIn
        hasActiveFilters
        onResetFilters={onResetFilters}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'resetFilters' }))
    expect(onResetFilters).toHaveBeenCalledTimes(1)
  })

  it('an empty exchange-scoped board names the exchange and clears the filter (#1386)', () => {
    const onClearExchange = jest.fn()
    const onRetry = jest.fn()
    render(
      <RankingTable
        traders={[]}
        loading={false}
        loggedIn
        exchangeRankOffset={0}
        emptyExchangeLabel="BTCC"
        onClearExchange={onClearExchange}
        onRetry={onRetry}
      />
    )
    expect(screen.getByText('No BTCC board')).toBeInTheDocument()
    expect(screen.getByText('rankingExchangeEmptyDesc')).toBeInTheDocument()
    expect(screen.queryByText('rankingsEmptyPeriodTitle')).not.toBeInTheDocument()
    // A delisted source does not come back on retry: no retry, a real clear.
    expect(screen.queryByRole('button', { name: 'retry' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'rankingClearExchangeFilter' }))
    expect(onClearExchange).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('search or filters still win over the exchange empty state', () => {
    render(
      <RankingTable
        traders={[]}
        loading={false}
        loggedIn
        hasActiveFilters
        onResetFilters={jest.fn()}
        emptyExchangeLabel="BTCC"
        onClearExchange={jest.fn()}
      />
    )
    expect(screen.getByText('rankingNoMatchCriteria')).toBeInTheDocument()
    expect(screen.queryByText('No BTCC board')).not.toBeInTheDocument()
  })

  it('error state shows a heading, the message, and one retry', () => {
    render(<RankingTable traders={[]} loading={false} loggedIn error="boom" onRetry={jest.fn()} />)
    expect(screen.getByText('failedToLoadRankings')).toBeInTheDocument()
    expect(screen.getByText('boom')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'retry' })).toHaveLength(1)
  })
})
