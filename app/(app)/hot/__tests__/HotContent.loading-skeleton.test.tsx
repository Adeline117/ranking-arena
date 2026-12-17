import { render, screen } from '@testing-library/react'

let mockLoadingPosts = true

jest.mock('../useHotPageData', () => ({
  useHotPageData: () => ({
    t: (key: string) => (key === 'loading' ? 'Loading' : key),
    language: 'en',
    localizedName: () => '',
    accessToken: null,
    loadingPosts: mockLoadingPosts,
    postsError: null,
    refreshPosts: jest.fn(),
    visibleHot: [],
    expandedPosts: {},
    setExpandedPosts: jest.fn(),
    translatedListPosts: {},
    getHotTag: () => null,
    handleOpenPost: jest.fn(),
    activeHotTab: 'posts',
    setActiveHotTab: jest.fn(),
    groups: [],
    loadingGroups: false,
    groupsError: null,
    refreshGroups: jest.fn(),
    openPost: null,
    comments: [],
    loadingComments: false,
    hasMoreComments: false,
    loadingMoreComments: false,
    newComment: '',
    setNewComment: jest.fn(),
    submittingComment: false,
    translatedContent: null,
    showingOriginal: false,
    setShowingOriginal: jest.fn(),
    translating: false,
    handleClosePost: jest.fn(),
    submitComment: jest.fn(),
    toggleReaction: jest.fn(),
    loadMoreComments: jest.fn(),
  }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

jest.mock('@/app/components/sidebar/TopTraders', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/components/sidebar/WatchlistMarket', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/sidebar/NewsFlash', () => ({ __esModule: true, default: () => null }))
jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

import HotContent from '../HotContent'

describe('HotContent posts loading (#1504)', () => {
  it('holds space with placeholder rows and an announced loading status', () => {
    mockLoadingPosts = true
    render(<HotContent initialPosts={[]} />)

    const status = screen.getByTestId('hot-posts-loading')
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveTextContent('Loading')
    expect(status.querySelectorAll('.skeleton')).toHaveLength(8)
  })

  it('drops the placeholder once posts have loaded', () => {
    mockLoadingPosts = false
    render(<HotContent initialPosts={[]} />)

    expect(screen.queryByTestId('hot-posts-loading')).toBeNull()
  })
})
