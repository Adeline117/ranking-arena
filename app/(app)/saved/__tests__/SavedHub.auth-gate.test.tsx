import { render, screen } from '@testing-library/react'
import SavedHub, { savedLoginHref } from '../SavedHub'

let mockTab: string | null = null
let mockAuth = { authChecked: true, loading: false, userId: null as string | null }

jest.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => (key === 'tab' ? mockTab : null) }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => mockAuth,
}))

jest.mock('@/lib/analytics/track', () => ({
  ANALYTICS_EVENTS: { savedView: 'saved_view' },
  trackEvent: jest.fn(),
}))

jest.mock('../../watchlist/WatchlistClient', () => ({
  __esModule: true,
  default: () => <div data-testid="watchlist-tab" />,
}))
jest.mock('../../favorites/FavoritesPageClient', () => ({
  __esModule: true,
  default: () => <div data-testid="posts-tab" />,
}))
jest.mock('../../following/FollowingPageClient', () => ({
  __esModule: true,
  default: ({ embedded }: { embedded?: boolean }) => (
    <div data-testid="following-tab" data-embedded={String(embedded)} />
  ),
}))
jest.mock('@/app/components/alerts/TraderAlertsManager', () => ({
  __esModule: true,
  default: () => <div data-testid="alerts-tab" />,
}))

describe('SavedHub (#827)', () => {
  beforeEach(() => {
    mockTab = null
    mockAuth = { authChecked: true, loading: false, userId: null }
  })

  it('lists the four saved tabs including Following', () => {
    mockAuth = { authChecked: true, loading: false, userId: 'u1' }
    render(<SavedHub />)
    const hrefs = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'))
      .filter((href) => href?.startsWith('/saved'))
    expect(hrefs).toEqual([
      '/saved?tab=traders',
      '/saved?tab=following',
      '/saved?tab=posts',
      '/saved?tab=alerts',
    ])
  })

  it('renders the embedded following list on ?tab=following', () => {
    mockTab = 'following'
    mockAuth = { authChecked: true, loading: false, userId: 'u1' }
    render(<SavedHub />)
    expect(screen.getByTestId('following-tab')).toHaveAttribute('data-embedded', 'true')
  })

  it.each(['traders', 'following', 'posts', 'alerts'])(
    'shows one shared sign-in prompt for signed-out viewers on %s',
    (tab) => {
      mockTab = tab
      render(<SavedHub />)
      expect(screen.getByRole('link', { name: 'login' })).toHaveAttribute(
        'href',
        savedLoginHref(tab as Parameters<typeof savedLoginHref>[0])
      )
      for (const id of ['watchlist-tab', 'following-tab', 'posts-tab', 'alerts-tab']) {
        expect(screen.queryByTestId(id)).toBeNull()
      }
    }
  )

  it('returns the viewer to the same tab after login', () => {
    expect(savedLoginHref('following')).toBe('/login?returnUrl=%2Fsaved%3Ftab%3Dfollowing')
  })

  it.each(['traders', 'following', 'posts', 'alerts'])(
    'mounts no tab and shows a skeleton while the session bootstraps on %s',
    (tab) => {
      mockTab = tab
      mockAuth = { authChecked: false, loading: true, userId: null }
      render(<SavedHub />)
      expect(screen.queryByRole('link', { name: 'login' })).toBeNull()
      expect(screen.getByRole('status', { name: 'loadingSkeleton' })).toBeInTheDocument()
      for (const id of ['watchlist-tab', 'following-tab', 'posts-tab', 'alerts-tab']) {
        expect(screen.queryByTestId(id)).toBeNull()
      }
    }
  )

  it('keeps the following tab unmounted until a checked session stops loading', () => {
    mockTab = 'following'
    mockAuth = { authChecked: true, loading: true, userId: null }
    const view = render(<SavedHub />)
    expect(screen.queryByTestId('following-tab')).toBeNull()

    mockAuth = { authChecked: true, loading: false, userId: 'u1' }
    view.rerender(<SavedHub />)
    expect(screen.getByTestId('following-tab')).toHaveAttribute('data-embedded', 'true')
  })
})
