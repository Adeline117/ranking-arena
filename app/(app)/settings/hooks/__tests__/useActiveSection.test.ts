import { act, renderHook } from '@testing-library/react'

const mockReplace = jest.fn()
let mockSearchParams = new URLSearchParams()

jest.mock('next/navigation', () => ({
  usePathname: () => '/settings',
  useRouter: () => ({ replace: mockReplace }),
  useSearchParams: () => mockSearchParams,
}))

import { useActiveSection } from '../useActiveSection'

describe('useActiveSection', () => {
  const scrollIntoView = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockSearchParams = new URLSearchParams()
    jest.spyOn(document, 'getElementById').mockImplementation(
      () =>
        ({
          offsetTop: 0,
          scrollIntoView,
        }) as unknown as HTMLElement
    )
  })

  afterEach(() => {
    jest.runOnlyPendingTimers()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('restores a valid section deep link and scrolls it into view', () => {
    mockSearchParams = new URLSearchParams('section=privacy')

    const { result } = renderHook(() => useActiveSection())

    expect(result.current.activeSection).toBe('privacy')
    act(() => {
      jest.advanceTimersByTime(100)
    })
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
  })

  it('waits for a deep-linked section that renders after the page finishes loading', () => {
    mockSearchParams = new URLSearchParams('section=notifications')
    let rendered = false
    jest
      .spyOn(document, 'getElementById')
      .mockImplementation(() =>
        rendered ? ({ offsetTop: 0, scrollIntoView } as unknown as HTMLElement) : null
      )

    renderHook(() => useActiveSection())
    act(() => {
      jest.advanceTimersByTime(1000)
    })
    expect(scrollIntoView).not.toHaveBeenCalled()

    rendered = true
    act(() => {
      jest.advanceTimersByTime(100)
    })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    act(() => {
      jest.advanceTimersByTime(1000)
    })
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('scrolls to the subscription section even though it is not in the side nav', () => {
    mockSearchParams = new URLSearchParams('section=subscription')
    const { result } = renderHook(() => useActiveSection())

    act(() => {
      jest.advanceTimersByTime(100)
    })
    expect(document.getElementById).toHaveBeenCalledWith('subscription')
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    expect(result.current.activeSection).toBe('profile')
  })

  it('ignores an unknown section parameter', () => {
    mockSearchParams = new URLSearchParams('section=nope')
    renderHook(() => useActiveSection())

    act(() => {
      jest.advanceTimersByTime(1000)
    })
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('updates the canonical URL when a navigation control selects a section', () => {
    mockSearchParams = new URLSearchParams('source=profile')
    const { result } = renderHook(() => useActiveSection())

    act(() => {
      result.current.scrollToSection('security')
    })

    expect(result.current.activeSection).toBe('security')
    expect(mockReplace).toHaveBeenCalledWith('/settings?source=profile&section=security', {
      scroll: false,
    })
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
  })

  it('does not add a duplicate history update for the current section', () => {
    mockSearchParams = new URLSearchParams('section=wallet')
    const { result } = renderHook(() => useActiveSection())

    act(() => {
      result.current.scrollToSection('wallet')
    })

    expect(mockReplace).not.toHaveBeenCalled()
  })
})
