import { act } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'

let mockPathname = '/settings'
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))

import FeedbackWidget from '../FeedbackWidget'

/**
 * Server-render the widget for one route, then hydrate it while the router
 * already reports another: what happens when a page redirects on the client
 * before this late chunk has hydrated (#937).
 */
async function hydrateAfterRouteChange(serverPath: string, clientPath: string) {
  mockPathname = serverPath
  const container = document.createElement('div')
  container.innerHTML = renderToString(<FeedbackWidget />)
  document.body.appendChild(container)
  const serverHtml = container.innerHTML

  mockPathname = clientPath
  const recoverable: unknown[] = []
  let root: ReturnType<typeof hydrateRoot> | undefined
  await act(async () => {
    root = hydrateRoot(container, <FeedbackWidget />, {
      onRecoverableError: (error) => recoverable.push(error),
    })
  })
  return { container, serverHtml, recoverable, unmount: () => act(() => root?.unmount()) }
}

describe('FeedbackWidget hydration across a client redirect (#937)', () => {
  beforeEach(() => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never
  })
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('hydrates without an error when the route became one that hides the widget', async () => {
    const { container, recoverable, unmount } = await hydrateAfterRouteChange('/settings', '/login')

    expect(recoverable).toEqual([])
    // Once mounted, the login page has no feedback launcher.
    expect(container.querySelector('.feedback-launch-button')).toBeNull()
    unmount()
  })

  it('hydrates without an error when the route became one that shows the widget', async () => {
    const { container, recoverable, unmount } = await hydrateAfterRouteChange('/login', '/')

    expect(recoverable).toEqual([])
    const launcher = container.querySelector('.feedback-launch-button') as HTMLElement
    expect(launcher).not.toBeNull()
    expect(launcher.style.visibility).not.toBe('hidden')
    unmount()
  })

  it('server-renders the same not-yet-visible launcher on every route', () => {
    mockPathname = '/login'
    const onLogin = renderToString(<FeedbackWidget />)
    mockPathname = '/settings'
    const onSettings = renderToString(<FeedbackWidget />)

    expect(onLogin).toBe(onSettings)
    expect(onLogin).toContain('visibility:hidden')
  })
})
