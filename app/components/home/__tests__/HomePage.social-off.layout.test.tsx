/**
 * Launch scope (#1594, owner-approved): with the social flag off the homepage
 * drops exactly two blocks, Hot Discussions (left) and Trending Topics
 * (right). Rankings stay in the center; Watchlist and market news stay on the
 * right. The flag-on layout is locked by HomePage.layout.test.tsx.
 */
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import HomePage from '../HomePage'

jest.mock('../../layout/ThreeColumnLayout', () => ({
  __esModule: true,
  default: ({
    leftSidebar,
    rightSidebar,
    children,
  }: {
    leftSidebar?: ReactNode
    rightSidebar?: ReactNode
    children: ReactNode
  }) => (
    <div data-testid="three-column-layout" data-has-left={String(Boolean(leftSidebar))}>
      <aside data-testid="three-column-left">{leftSidebar}</aside>
      <main data-testid="three-column-center">{children}</main>
      <aside data-testid="three-column-right">{rightSidebar}</aside>
    </div>
  ),
}))

jest.mock('../HomePageClient', () => ({
  __esModule: true,
  default: () => <div data-testid="ranking-center">Rankings</div>,
}))
jest.mock('../FoundingMemberBanner', () => ({ __esModule: true, default: () => null }))
jest.mock('../ExchangePartners', () => ({ __esModule: true, default: () => null }))
jest.mock('../../sidebar/HotDiscussions', () => ({
  __esModule: true,
  default: () => <div data-testid="left-discovery">Hot discussions</div>,
}))
jest.mock('../../sidebar/WatchlistMarket', () => ({
  __esModule: true,
  default: () => <div data-testid="right-watchlist">Watchlist</div>,
}))
jest.mock('../../sidebar/TrendingHashtags', () => ({
  __esModule: true,
  default: () => <div data-testid="right-trends">Trending</div>,
}))
jest.mock('../../sidebar/NewsFlash', () => ({
  __esModule: true,
  default: () => <div data-testid="right-news">News</div>,
}))
jest.mock('../../layout/MobileBottomNav', () => ({ __esModule: true, default: () => null }))
jest.mock('../../layout/Footer', () => ({ __esModule: true, default: () => null }))
jest.mock('../../utils/ErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: ReactNode }) => children,
}))
jest.mock('../../utils/DeferredMount', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}))
jest.mock('@/lib/features', () => ({ features: { social: false } }))

describe('HomePage with social features off', () => {
  it('removes Hot Discussions and Trending Topics and keeps everything else', async () => {
    render(<HomePage />)

    const layout = await screen.findByTestId('three-column-layout')
    const center = within(layout).getByTestId('three-column-center')
    const right = within(layout).getByTestId('three-column-right')

    expect(within(center).getByTestId('ranking-center')).toBeInTheDocument()
    expect(await within(right).findByTestId('right-watchlist')).toBeInTheDocument()
    expect(await within(right).findByTestId('right-news')).toBeInTheDocument()

    // The left column held only Hot Discussions: nothing is passed for it, so
    // ThreeColumnLayout renders no left column (three-col-no-left).
    expect(layout).toHaveAttribute('data-has-left', 'false')
    expect(screen.queryByTestId('left-discovery')).not.toBeInTheDocument()
    expect(screen.queryByTestId('right-trends')).not.toBeInTheDocument()
  })
})
