/**
 * Hydration contract for useAuthSession (#846, React #418 "HTML").
 *
 * The auth store is module state. It resolves soon after the first consumer
 * mounts, while Suspense boundaries (loading.tsx, streamed pages) hydrate
 * later. Their first client render must still match the server HTML, which is
 * always the "pending" branch.
 */

const mockGetSession = jest.fn()
const mockOnAuthStateChange = jest.fn(() => ({
  data: { subscription: { unsubscribe: jest.fn() } },
}))

jest.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: mockGetSession,
      onAuthStateChange: mockOnAuthStateChange,
      refreshSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
      signOut: jest.fn().mockResolvedValue({}),
    },
  },
}))

import React from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useAuthSession } from '../useAuthSession'

/** Mirrors the auth-walled pages: a skeleton until auth resolves, then content. */
function AuthGatedPage() {
  const { isLoggedIn, loading, authChecked, email } = useAuthSession()
  if (loading || !authChecked || !isLoggedIn) {
    return <div data-testid="skeleton">loading</div>
  }
  return (
    <section data-testid="content">
      <h1>{email}</h1>
    </section>
  )
}

describe('useAuthSession hydration', () => {
  it('hydrates a late boundary with the server snapshot even after auth has resolved', async () => {
    mockGetSession.mockResolvedValue({
      data: {
        session: {
          user: { id: 'user-a', email: 'a@example.test' },
          access_token: 'token-a',
          refresh_token: 'refresh-a',
        },
      },
    })

    // Server render: auth is unknown, so the HTML is the pending branch.
    const serverHtml = renderToString(<AuthGatedPage />)
    expect(serverHtml).toContain('data-testid="skeleton"')

    // An earlier-hydrating consumer (the nav) resolves the shared store first.
    const nav = renderHook(() => useAuthSession())
    await waitFor(() => expect(nav.result.current.isLoggedIn).toBe(true))

    // The page boundary hydrates afterwards against the pending server HTML.
    const container = document.createElement('div')
    container.innerHTML = serverHtml
    document.body.appendChild(container)
    const recoverableErrors: unknown[] = []
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})

    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, <AuthGatedPage />, {
        onRecoverableError: (error) => recoverableErrors.push(error),
      })
    })

    expect(recoverableErrors).toEqual([])
    const hydrationComplaints = consoleError.mock.calls.filter((call) =>
      /hydrat/i.test(String(call[0]))
    )
    expect(hydrationComplaints).toEqual([])

    // After hydration the live store takes over without a mismatch.
    await waitFor(() => expect(container.querySelector('[data-testid="content"]')).not.toBeNull())
    expect(container.querySelector('h1')?.textContent).toBe('a@example.test')

    act(() => root?.unmount())
    consoleError.mockRestore()
    container.remove()
    nav.unmount()
  })
})
