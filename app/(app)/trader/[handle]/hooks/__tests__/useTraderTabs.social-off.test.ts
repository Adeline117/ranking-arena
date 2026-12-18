import { renderHook } from '@testing-library/react'

const mockReplace = jest.fn()
let mockSearchParams = new URLSearchParams()

jest.mock('next/navigation', () => ({
  usePathname: () => '/trader/alice',
  useSearchParams: () => mockSearchParams,
}))
jest.mock('../replaceUrlShallow', () => ({
  replaceUrlShallow: (url: string) => mockReplace(url),
}))
jest.mock('@/lib/features', () => ({ features: { social: false } }))

import { useTraderTabs } from '../useTraderTabs'

describe('useTraderTabs with social features off', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockSearchParams = new URLSearchParams()
  })

  it('offers no Posts tab even for a claimed trader', () => {
    const hook = renderHook(() => useTraderTabs({ id: 'u1', handle: 'alice' }))

    expect(hook.result.current.tabKeys).toEqual(['overview', 'stats', 'portfolio'])
  })

  it('treats ?tab=posts as an unknown tab and drops it from the URL', () => {
    mockSearchParams = new URLSearchParams('tab=posts')
    const hook = renderHook(() => useTraderTabs({ id: 'u1', handle: 'alice' }))

    expect(hook.result.current.activeTab).toBe('overview')
    expect(mockReplace).toHaveBeenCalledWith('/trader/alice')
  })
})
