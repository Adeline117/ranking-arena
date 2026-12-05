import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import GroupsFeedPage from '../GroupsFeedPage'

const membershipQuery = jest.fn()
const groupDirectoryQuery = jest.fn()

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({
    authChecked: true,
    loading: false,
    sessionGeneration: 1,
    userId: 'viewer-1',
    viewerKey: 'user:viewer-1',
  }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) =>
      (
        ({
          following: 'Following',
          recommended: 'Recommended',
          sidebarLoadFailedShort: 'Failed to load',
          loadFailedRetryShort: 'Failed to load, please retry',
          retry: 'Retry',
          noGroupsFollowedYet: 'No groups followed yet',
          joinGroupsToSeePosts: 'Join groups to see their posts here',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

jest.mock('@/lib/supabase/client', () => ({
  supabase: {
    from: jest.fn((table: string) => {
      if (table === 'own_group_memberships') {
        return {
          select: jest.fn(() => ({
            eq: (...args: unknown[]) => membershipQuery(...args),
          })),
        }
      }

      if (table === 'groups') {
        return {
          select: jest.fn(() => ({
            is: jest.fn(() => ({
              in: jest.fn(() => ({
                order: jest.fn(() => ({
                  limit: (...args: unknown[]) => groupDirectoryQuery(...args),
                })),
              })),
            })),
          })),
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    }),
  },
}))

jest.mock('@/app/components/layout/ThreeColumnLayout', () => ({
  __esModule: true,
  // Mirrors the real layout below the desktop breakpoint: center column plus
  // the collapsible widget bar (both sidebars unless `mobileWidgets` overrides).
  default: ({
    children,
    leftSidebar,
    rightSidebar,
    mobileWidgets,
    mobileWidgetsLabel,
  }: {
    children: React.ReactNode
    leftSidebar?: React.ReactNode
    rightSidebar?: React.ReactNode
    mobileWidgets?: React.ReactNode
    mobileWidgetsLabel?: string
  }) => (
    <main>
      <div data-testid="center">{children}</div>
      <div data-testid="mobile-widgets" data-label={mobileWidgetsLabel}>
        {mobileWidgets ?? (
          <>
            {leftSidebar}
            {rightSidebar}
          </>
        )}
      </div>
    </main>
  ),
}))

jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/sidebar/RecommendedGroups', () => ({
  __esModule: true,
  default: () => <div data-testid="recommended-groups" />,
}))

jest.mock('@/app/components/sidebar/NewsFlash', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/post/PostFeed', () => ({
  __esModule: true,
  default: () => <div>Post feed</div>,
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn() },
}))

describe('GroupsFeedPage joined-groups failure state', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('shows a retryable error instead of the genuine empty state', async () => {
    membershipQuery
      .mockResolvedValueOnce({ data: null, error: { message: 'database unavailable' } })
      .mockResolvedValueOnce({ data: [], error: null })

    render(<GroupsFeedPage initialPosts={[]} initialGroups={[]} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Following' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load, please retry')
    expect(screen.queryByText('No groups followed yet')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(membershipQuery).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('No groups followed yet')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('lists groups once below the desktop breakpoint when the popular grid is empty (#848)', async () => {
    membershipQuery.mockResolvedValue({ data: [], error: null })

    render(<GroupsFeedPage initialPosts={[]} initialGroups={[]} />)

    const center = await screen.findByTestId('center')
    const list = within(center).getByTestId('recommended-groups')
    expect(list.parentElement).toHaveClass('show-below-lg')
    // The same card must not also sit in the collapsible widget bar.
    expect(
      within(screen.getByTestId('mobile-widgets')).queryByTestId('recommended-groups')
    ).not.toBeInTheDocument()
    expect(screen.getAllByTestId('recommended-groups')).toHaveLength(1)
  })

  it('keeps the group card only in the widget bar when the popular grid has groups', async () => {
    membershipQuery.mockResolvedValue({ data: [], error: null })

    render(
      <GroupsFeedPage
        initialPosts={[]}
        initialGroups={[{ id: 'g1', name: 'Alpha group', member_count: 3 }]}
      />
    )

    expect(await screen.findByText('Alpha group')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('center')).queryByTestId('recommended-groups')
    ).not.toBeInTheDocument()
    expect(
      within(screen.getByTestId('mobile-widgets')).getAllByTestId('recommended-groups')
    ).toHaveLength(1)
  })

  // #874: desktop showed the same eight groups in the left sidebar and again
  // in the center grid.
  it('shows the unfiltered popular grid only where the group sidebar is hidden', async () => {
    membershipQuery.mockResolvedValue({ data: [], error: null })

    render(
      <GroupsFeedPage
        initialPosts={[]}
        initialGroups={[{ id: 'g1', name: 'Alpha group', member_count: 3 }]}
      />
    )

    const grid = (await screen.findByText('Alpha group')).closest(
      '[data-testid="popular-groups-grid"]'
    )
    expect(grid).toHaveClass('show-below-lg')
    expect(screen.getByTestId('center')).toContainElement(grid as HTMLElement)
  })

  // The grid is hidden on desktop, but the group-name search must not be: it
  // is the only one. Its results are shown at every width.
  it('keeps the group search at desktop width and shows its matches there', async () => {
    membershipQuery.mockResolvedValue({ data: [], error: null })

    render(
      <GroupsFeedPage
        initialPosts={[]}
        initialGroups={[
          { id: 'g1', name: 'Alpha group', member_count: 3 },
          { id: 'g2', name: 'Beta desk', member_count: 2 },
        ]}
      />
    )

    await screen.findByText('Alpha group')
    const search = within(screen.getByTestId('center')).getByRole('textbox', {
      name: 'u9grp_searchPlaceholder',
    })
    expect(search.closest('.show-below-lg')).toBeNull()

    fireEvent.change(search, { target: { value: 'beta' } })

    const results = screen.getByTestId('popular-groups-grid')
    expect(results).not.toHaveClass('show-below-lg')
    expect(within(results).getByText('Beta desk')).toBeInTheDocument()
    expect(within(results).queryByText('Alpha group')).not.toBeInTheDocument()

    // Clearing the query returns the desktop view to the sidebar-only list.
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByTestId('popular-groups-grid')).toHaveClass('show-below-lg')
    expect(search.closest('.show-below-lg')).toBeNull()
  })

  it('keeps a failed recommended seed distinct from an empty recommendation list', async () => {
    membershipQuery.mockResolvedValue({ data: [], error: null })
    groupDirectoryQuery.mockResolvedValue({ data: [], error: null })

    render(<GroupsFeedPage initialPosts={[]} initialGroups={[]} initialGroupsStatus="error" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load, please retry')
    expect(
      within(screen.getByTestId('center')).queryByTestId('recommended-groups')
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(groupDirectoryQuery).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})
