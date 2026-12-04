/**
 * #908: /search hides the nav search box, so Cmd/Ctrl+K there must focus the
 * page's own search box — not open the mobile search overlay as a second UI.
 */
import { fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import TopNavClient from '../TopNavClient'

const mockUseTopNavState = jest.fn()

jest.mock('../useTopNavState', () => ({
  useTopNavState: () => mockUseTopNavState(),
}))
jest.mock('next/navigation', () => ({
  useRouter: () => ({ prefetch: jest.fn() }),
}))
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => () => null,
}))
jest.mock('../../ui/ThemeToggle', () => ({ __esModule: true, default: () => null }))
jest.mock('../../ui/LanguageToggle', () => ({ __esModule: true, default: () => null }))
jest.mock('../LoginButton', () => ({ __esModule: true, default: () => null }))

function navState() {
  return {
    authChecked: true,
    authLoggedIn: false,
    authPending: false,
    handleSearch: jest.fn(),
    isReady: true,
    menuRef: createRef<HTMLDivElement>(),
    myAvatarUrl: null,
    myEmail: null,
    myHandle: null,
    myId: null,
    profileLoading: false,
    searchQuery: '',
    searchRef: createRef<HTMLDivElement>(),
    setSearchQuery: jest.fn(),
    setShowMobileSearch: jest.fn(),
    setShowSearchDropdown: jest.fn(),
    setShowUserMenu: jest.fn(),
    showMobileSearch: false,
    showSearchDropdown: false,
    showUserMenu: false,
    totalUnread: 0,
    viewerScopeKey: 'anon',
  }
}

function PageWithSearchBox() {
  return (
    <>
      <TopNavClient />
      <input type="text" data-page-search-input aria-label="page search" defaultValue="btc" />
    </>
  )
}

describe('TopNavClient search shortcut', () => {
  let state: ReturnType<typeof navState>

  beforeEach(() => {
    state = navState()
    mockUseTopNavState.mockReturnValue(state)
  })

  it.each([
    ['Cmd+K', { metaKey: true }],
    ['Ctrl+K', { ctrlKey: true }],
  ])('%s focuses the page search box on /search instead of opening the overlay', (_name, mod) => {
    const { getByLabelText } = render(<PageWithSearchBox />)
    const pageInput = getByLabelText('page search')
    expect(pageInput).not.toHaveFocus()

    fireEvent.keyDown(document.body, { key: 'k', ...mod })

    expect(pageInput).toHaveFocus()
    expect(state.setShowMobileSearch).not.toHaveBeenCalled()
  })

  it('keeps focus in the page search box when the shortcut is pressed while typing in it', () => {
    const { getByLabelText } = render(<PageWithSearchBox />)
    const pageInput = getByLabelText('page search')
    pageInput.focus()

    const notPrevented = fireEvent.keyDown(pageInput, { key: 'k', metaKey: true })

    expect(notPrevented).toBe(false)
    expect(pageInput).toHaveFocus()
    expect(state.setShowMobileSearch).not.toHaveBeenCalled()
  })

  it('still opens the overlay where there is neither a nav nor a page search box', () => {
    render(<TopNavClient />)

    fireEvent.keyDown(document.body, { key: 'k', metaKey: true })

    expect(state.setShowMobileSearch).toHaveBeenCalledWith(true)
  })
})
