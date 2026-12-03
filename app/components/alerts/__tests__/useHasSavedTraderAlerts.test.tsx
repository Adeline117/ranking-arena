import { renderHook, waitFor } from '@testing-library/react'

jest.mock('@/lib/api/client', () => ({ authedFetch: jest.fn() }))
jest.mock('@/lib/logger', () => ({ logger: { warn: jest.fn() } }))
jest.mock('@/lib/hooks/useAuthSession', () => ({ useAuthSession: () => ({}) }))

let mockViewer: {
  viewerKey: string
  sessionGeneration: number
  userId: string
  accessToken: string
} | null = null
jest.mock('@/app/(app)/settings/hooks/settings-viewer-scope', () => ({
  captureSettingsViewer: () => mockViewer,
}))

import { authedFetch } from '@/lib/api/client'
import { useHasSavedTraderAlerts } from '../useHasSavedTraderAlerts'

const mockAuthedFetch = authedFetch as jest.Mock

describe('useHasSavedTraderAlerts (#848)', () => {
  beforeEach(() => {
    mockAuthedFetch.mockReset()
    mockViewer = { viewerKey: 'user:u1', sessionGeneration: 1, userId: 'u1', accessToken: 'tok' }
  })

  it('does not fetch when disabled or without a resolved viewer', () => {
    const disabled = renderHook(() => useHasSavedTraderAlerts(false))
    expect(disabled.result.current).toBe(false)
    mockViewer = null
    const anonymous = renderHook(() => useHasSavedTraderAlerts(true))
    expect(anonymous.result.current).toBe(false)
    expect(mockAuthedFetch).not.toHaveBeenCalled()
  })

  it('reports true only when the viewer has saved configurations', async () => {
    mockAuthedFetch.mockResolvedValue({ ok: true, data: { data: { alerts: [{ id: 'a1' }] } } })
    const { result } = renderHook(() => useHasSavedTraderAlerts(true))
    await waitFor(() => expect(result.current).toBe(true))
    expect(mockAuthedFetch).toHaveBeenCalledWith(
      '/api/trader-alerts',
      'GET',
      'tok',
      undefined,
      15_000,
      expect.objectContaining({ expectedUserId: 'u1', expectedSessionGeneration: 1 })
    )
  })

  it('clears a previous true when a later read returns an empty list', async () => {
    mockAuthedFetch.mockResolvedValueOnce({ ok: true, data: { alerts: [{ id: 'a1' }] } })
    const { result, rerender } = renderHook(({ enabled }) => useHasSavedTraderAlerts(enabled), {
      initialProps: { enabled: true },
    })
    await waitFor(() => expect(result.current).toBe(true))

    // The viewer opens the alerts tab (check paused), removes the last alert,
    // then returns to another tab (check re-enabled).
    rerender({ enabled: false })
    mockAuthedFetch.mockResolvedValueOnce({ ok: true, data: { alerts: [] } })
    rerender({ enabled: true })

    await waitFor(() => expect(result.current).toBe(false))
    expect(mockAuthedFetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an empty list', { ok: true, data: { data: { alerts: [] } } }],
    ['a failed read', { ok: false, status: 503, data: null }],
    ['a stale response', { ok: true, stale: true, data: { alerts: [{ id: 'a1' }] } }],
  ])('stays false for %s', async (_label, response) => {
    mockAuthedFetch.mockResolvedValue(response)
    const { result } = renderHook(() => useHasSavedTraderAlerts(true))
    await waitFor(() => expect(mockAuthedFetch).toHaveBeenCalledTimes(1))
    expect(result.current).toBe(false)
  })
})
