import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockPush = jest.fn()
const mockShowToast = jest.fn()
const mockRemove = jest.fn()
const mockWatchlist = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}))

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({ authChecked: true, isLoggedIn: true }),
}))

jest.mock('@/lib/hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    watchlist: mockWatchlist(),
    removeFromWatchlist: mockRemove,
    isLoading: false,
    error: null,
    refetch: jest.fn(),
  }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) =>
      (
        ({
          watchlistActions: 'Actions',
          watchlistConfirmNo: 'No',
          watchlistConfirmYes: 'Yes',
          watchlistError: 'Watchlist update failed',
          watchlistRemove: 'Remove',
          watchlistSaved: 'saved',
          watchlistShown: 'shown',
        }) as Record<string, string>
      )[key] || key,
  }),
}))

jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))

jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/ui/LoadingSkeleton', () => ({
  __esModule: true,
  default: () => <div>Loading watchlist</div>,
}))

jest.mock('@/app/components/ui/EmptyState', () => ({
  __esModule: true,
  default: () => <div>Empty watchlist</div>,
}))

jest.mock('@/app/components/ui/ErrorState', () => ({
  __esModule: true,
  default: () => <div>Watchlist load error</div>,
}))

import WatchlistClient from '../WatchlistClient'

const originalMatchMedia = window.matchMedia

function renderWatchlist() {
  render(<WatchlistClient />)
}

const ALICE = {
  source: 'binance',
  source_trader_id: 'alice-id',
  handle: 'Alice, (shared)',
  created_at: '2026-07-17T00:00:00.000Z',
  roi: 12,
}

describe('WatchlistClient remove', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockWatchlist.mockReturnValue([ALICE])
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    jest.restoreAllMocks()
  })

  it('keeps the trader and shows feedback when the removal fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    mockRemove.mockRejectedValue(Object.assign(new Error('watchlist remove: 503'), { status: 503 }))

    renderWatchlist()

    expect(screen.getByText('Alice, (shared)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Alice, (shared)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Watchlist update failed', 'error')
    )
    expect(screen.getByText('Alice, (shared)')).toBeInTheDocument()
  })

  it('links by account id and removes through the shared watchlist hook', async () => {
    mockRemove.mockResolvedValue(undefined)

    renderWatchlist()

    const link = screen.getByText('Alice, (shared)').closest('a')
    expect(link).toHaveAttribute('href', '/trader/alice-id?platform=binance')

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alice, (shared)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))

    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith('binance', 'alice-id'))
    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it('names the trader and moves focus to the safe choice when confirming (#1714)', () => {
    renderWatchlist()

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alice, (shared)' }))

    expect(screen.getByRole('group', { name: 'Remove Alice, (shared)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'No' })).toHaveFocus()
    expect(mockRemove).not.toHaveBeenCalled()
  })
})
