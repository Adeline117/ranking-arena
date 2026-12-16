import { render } from '@testing-library/react'
import RankingSection from '../RankingSection'
import type { Trader } from '../../ranking/RankingTableTypes'

/**
 * #1199: a first-paint row keeps its own data time; only a row with neither
 * its own time nor a source watermark borrows the board's oldest watermark.
 */
const BOARD_TIME = '2026-12-15T06:00:00.000Z'
const mockFilteredTraders: Trader[] = [
  { id: 'own', followers: 0, data_as_of: '2026-12-14T01:00:00.000Z', period_derived: true },
  // Native period: its own data_as_of does not date the row (#1373).
  { id: 'native', followers: 0, data_as_of: '2026-12-14T01:00:00.000Z' },
  { id: 'watermark', followers: 0, source_as_of: '2026-12-15T09:00:00.000Z' },
  { id: 'none', followers: 0 },
]
const mockTableRows: Trader[][] = []

jest.mock('../useRankingFilters', () => ({
  useRankingFilters: () => ({
    language: 'en',
    t: (key: string) => key,
    isPro: true,
    premiumLoading: false,
    category: 'all',
    setCategory: jest.fn(),
    showAdvancedFilter: false,
    showMobileFilter: false,
    setShowMobileFilter: jest.fn(),
    filterConfig: {},
    savedFilters: [],
    hasActiveFilters: false,
    hasCohortFilters: false,
    selectedExchange: null,
    clearExchange: jest.fn(),
    sortColumn: 'score',
    sortDir: 'desc',
    currentPage: 1,
    searchQuery: '',
    source: 'all',
    advancedFiltered: mockFilteredTraders,
    filteredTraders: mockFilteredTraders,
    searchMatchesElsewhere: [],
    handleFilterChange: jest.fn(),
    handleSortChange: jest.fn(),
    handlePageChange: jest.fn(),
    handleSearchChange: jest.fn(),
    handleSaveFilter: jest.fn(),
    handleLoadFilter: jest.fn(),
    handleDeleteFilter: jest.fn(),
    handleProRequired: jest.fn(),
    handleResetFilters: jest.fn(),
    handleFilterToggle: jest.fn(),
    formatLastUpdated: () => null,
  }),
}))
jest.mock('../../ranking/RankingTable', () => ({
  RankingTable: ({ traders }: { traders: Trader[] }) => {
    mockTableRows.push(traders)
    return null
  },
}))
jest.mock('../TimeRangeSelector', () => () => null)
jest.mock('../../ranking/CategoryRankingTabs', () => () => null)
jest.mock('../ExchangeScopeNotice', () => () => null)
jest.mock('../SearchElsewhereMatches', () => () => null)
jest.mock('next/dynamic', () => () => () => null)

describe('RankingSection row data time', () => {
  it("keeps a derived row's own time and fills rows with no usable time", () => {
    render(
      <RankingSection
        traders={mockFilteredTraders}
        loading={false}
        isLoggedIn={false}
        activeTimeRange="90D"
        onTimeRangeChange={jest.fn()}
        lastUpdated={BOARD_TIME}
      />
    )
    const rows = mockTableRows[mockTableRows.length - 1]
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(byId.get('own')).toEqual(
      expect.objectContaining({ data_as_of: '2026-12-14T01:00:00.000Z' })
    )
    expect(byId.get('own')!.source_as_of).toBeUndefined()
    expect(byId.get('watermark')!.source_as_of).toBe('2026-12-15T09:00:00.000Z')
    expect(byId.get('none')!.source_as_of).toBe(BOARD_TIME)
    expect(byId.get('native')!.source_as_of).toBe(BOARD_TIME)
  })
})
