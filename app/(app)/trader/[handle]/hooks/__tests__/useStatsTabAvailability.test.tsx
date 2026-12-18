import { act, renderHook, waitFor } from '@testing-library/react'
import { fetcher } from '@/lib/hooks/fetchers'
import { useStatsTabAvailability } from '../useStatsTabAvailability'
import {
  capabilityWith,
  copierAggregate,
  copierPending,
  deferred,
  kindOf,
  queryWrapper,
  recordsPage,
} from '../../testing/stats-tab-fixtures'

jest.mock('@/lib/hooks/fetchers', () => ({ fetcher: jest.fn() }))

const mockFetcher = fetcher as jest.Mock
const ALL = capabilityWith(['position_history', 'orders', 'transfers', 'copiers'])

function requestedKinds() {
  return mockFetcher.mock.calls.map(([url]) => kindOf(url as string)).sort()
}

function renderAvailability(
  capability: Parameters<typeof useStatsTabAvailability>[0]['capability'],
  enabled = true
) {
  return renderHook(
    () => useStatsTabAvailability({ source: 'okx', exchangeTraderId: 't1', capability, enabled }),
    { wrapper: queryWrapper() }
  )
}

describe('useStatsTabAvailability', () => {
  beforeEach(() => {
    mockFetcher.mockReset()
  })

  it('is unknown while the requests are loading, then empty once all answer with nothing', async () => {
    const orders = deferred()
    mockFetcher.mockImplementation((url: string) => {
      const kind = kindOf(url)
      if (kind === 'orders') return orders.promise
      if (kind === 'copiers') return Promise.resolve(copierAggregate(0))
      return Promise.resolve(recordsPage([]))
    })
    const view = renderAvailability(ALL)

    expect(view.result.current).toBe('unknown')
    // The other three have answered "nothing"; one is still out.
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    await act(async () => {})
    expect(view.result.current).toBe('unknown')

    await act(async () => orders.resolve(recordsPage([])))
    await waitFor(() => expect(view.result.current).toBe('empty'))
    // One request per supported kind, each to the records endpoint of the tab.
    expect(requestedKinds()).toEqual(['copiers', 'orders', 'position_history', 'transfers'])
    expect(mockFetcher.mock.calls[0][0]).toContain('/api/traders/t1/records?')
  })

  it('asks transfers and copiers stored-only, so a page view queues no upstream fetch for them', async () => {
    mockFetcher.mockImplementation((url: string) =>
      Promise.resolve(kindOf(url) === 'copiers' ? copierAggregate(0) : recordsPage([]))
    )
    const view = renderAvailability(ALL)
    await waitFor(() => expect(view.result.current).toBe('empty'))

    const storedByKind = Object.fromEntries(
      mockFetcher.mock.calls.map(([url]) => [
        kindOf(url as string),
        new URL(url as string, 'https://arena.test').searchParams.get('stored'),
      ])
    )
    expect(storedByKind).toEqual({
      position_history: null,
      orders: null,
      transfers: '1',
      copiers: '1',
    })
  })

  it('has data as soon as one kind returns rows, without waiting for the rest', async () => {
    mockFetcher.mockImplementation((url: string) =>
      kindOf(url) === 'transfers'
        ? Promise.resolve(recordsPage([{ ts: '2026-12-01T00:00:00Z' }]))
        : new Promise(() => {})
    )
    const view = renderAvailability(ALL)
    await waitFor(() => expect(view.result.current).toBe('has_data'))
  })

  it('has data when only the copier aggregate has copiers', async () => {
    mockFetcher.mockImplementation((url: string) =>
      Promise.resolve(kindOf(url) === 'copiers' ? copierAggregate(7) : recordsPage([]))
    )
    const view = renderAvailability(ALL)
    await waitFor(() => expect(view.result.current).toBe('has_data'))
  })

  it('is unavailable, never empty, when a request fails', async () => {
    mockFetcher.mockImplementation((url: string) =>
      kindOf(url) === 'orders'
        ? Promise.reject(new Error('HTTP 500'))
        : Promise.resolve(recordsPage([]))
    )
    const view = renderAvailability(capabilityWith(['orders', 'transfers']))
    await waitFor(() => expect(view.result.current).toBe('unavailable'))
  })

  it('is unavailable when the upstream fetch for orders or copiers is still pending', async () => {
    mockFetcher.mockImplementation((url: string) =>
      Promise.resolve(kindOf(url) === 'copiers' ? copierPending : recordsPage([], 'pending'))
    )
    const orders = renderAvailability(capabilityWith(['orders']))
    await waitFor(() => expect(orders.result.current).toBe('unavailable'))
    const copiers = renderAvailability(capabilityWith(['copiers']))
    await waitFor(() => expect(copiers.result.current).toBe('unavailable'))
  })

  it('is empty when only position history is supported and its page is pending without rows', async () => {
    mockFetcher.mockResolvedValue(recordsPage([], 'pending'))
    const view = renderAvailability(capabilityWith(['position_history']))
    await waitFor(() => expect(view.result.current).toBe('empty'))
  })

  it('is unknown, and asks nothing, while the capability is not known', async () => {
    const view = renderAvailability(null)
    await act(async () => {})
    expect(view.result.current).toBe('unknown')
    expect(mockFetcher).not.toHaveBeenCalled()
  })

  it('is empty without any request when the source supports no Stats kind', async () => {
    const view = renderAvailability(capabilityWith(['positions']))
    await act(async () => {})
    expect(view.result.current).toBe('empty')
    expect(mockFetcher).not.toHaveBeenCalled()
  })

  it('asks only the kinds the source supports', async () => {
    mockFetcher.mockResolvedValue(recordsPage([]))
    const view = renderAvailability(capabilityWith(['orders', 'positions']))
    await waitFor(() => expect(view.result.current).toBe('empty'))
    expect(requestedKinds()).toEqual(['orders'])
  })

  it('asks nothing when disabled (non-serving trader or suppressed account content)', async () => {
    const view = renderAvailability(ALL, false)
    await act(async () => {})
    expect(view.result.current).toBe('unknown')
    expect(mockFetcher).not.toHaveBeenCalled()
  })
})
