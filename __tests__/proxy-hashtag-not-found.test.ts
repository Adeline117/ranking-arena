/**
 * #846: /hashtag/[tag] for a topic with no public post must answer with a real
 * HTTP 404. The page renders under loading.tsx (status already committed as
 * 200), so the proxy decides before rendering starts.
 */

type MockInit = ResponseInit & { request?: { headers: Headers } }

jest.mock('next/server', () => {
  class MockNextResponse {
    status: number
    headers: Headers
    kind: 'next' | 'rewrite' | 'other'
    rewriteUrl?: { pathname: string; search: string }
    forwardedRequestHeaders?: Headers

    constructor(_body?: unknown, init: ResponseInit = {}) {
      this.status = init.status ?? 200
      this.headers = new Headers(init.headers)
      this.kind = 'other'
    }

    static json(_data: unknown, init?: ResponseInit) {
      return new MockNextResponse(null, init)
    }

    static next(init?: MockInit) {
      const response = new MockNextResponse()
      response.kind = 'next'
      response.forwardedRequestHeaders = init?.request?.headers
      return response
    }

    static rewrite(url: { pathname: string; search: string }) {
      const response = new MockNextResponse()
      response.kind = 'rewrite'
      response.rewriteUrl = { pathname: url.pathname, search: url.search }
      return response
    }
  }

  return { NextResponse: MockNextResponse }
})

jest.mock('@supabase/ssr', () => ({ createServerClient: jest.fn() }))
jest.mock('@upstash/ratelimit', () => ({
  Ratelimit: class MockRatelimit {
    static slidingWindow() {
      return {}
    }
  },
}))
jest.mock('@upstash/redis', () => ({ Redis: class MockRedis {} }))
jest.mock('@/lib/utils/logger', () => ({ generateRequestId: () => 'request-id' }))

const mockGateHashtagPage = jest.fn()
jest.mock('@/lib/hashtags/page-existence', () => ({
  gateHashtagPage: (...args: unknown[]) => mockGateHashtagPage(...args),
}))

import { proxy } from '@/proxy'

type ProxyResult = {
  kind: 'next' | 'rewrite' | 'other'
  headers: Headers
  rewriteUrl?: { pathname: string; search: string }
  forwardedRequestHeaders?: Headers
}

function pageRequest(pathname: string, search = '') {
  const nextUrl = {
    pathname,
    search,
    clone() {
      return { ...this }
    },
  }
  return {
    nextUrl,
    method: 'GET',
    headers: new Headers({ accept: 'text/html', 'user-agent': 'proxy-hashtag-test' }),
    cookies: { get: () => undefined },
  } as never
}

describe('proxy: /hashtag/[tag] existence gate', () => {
  beforeEach(() => {
    mockGateHashtagPage.mockReset()
  })

  it('rewrites a missing topic to the 404 page, with the usual document headers', async () => {
    mockGateHashtagPage.mockResolvedValue({ notFound: true })

    const response = (await proxy(
      pageRequest('/hashtag/nosuchtopic', '?utm=x')
    )) as unknown as ProxyResult

    expect(response.kind).toBe('rewrite')
    expect(response.rewriteUrl).toEqual({ pathname: '/404', search: '' })
    expect(response.headers.get('x-request-id')).toBe('request-id')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('continues to the page with the gate-sanitized request headers', async () => {
    const requestHeaders = new Headers({ 'x-arena-hashtag-probe': 'exists' })
    mockGateHashtagPage.mockResolvedValue({ notFound: false, requestHeaders })

    const response = (await proxy(pageRequest('/hashtag/btc'))) as unknown as ProxyResult

    expect(response.kind).toBe('next')
    expect(response.forwardedRequestHeaders).toBe(requestHeaders)
  })

  it('leaves every other page untouched', async () => {
    mockGateHashtagPage.mockResolvedValue(null)

    const response = (await proxy(pageRequest('/rankings'))) as unknown as ProxyResult

    expect(response.kind).toBe('next')
    expect(response.forwardedRequestHeaders).toBeUndefined()
  })
})
