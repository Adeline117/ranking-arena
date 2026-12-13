const mockGetValidToken = jest.fn()
jest.mock('@/lib/auth/token-refresh', () => ({
  tokenRefreshCoordinator: { getValidToken: () => mockGetValidToken() },
}))
jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({ 'x-csrf-token': 'csrf' }) }))

import { createPostViaApi, type CreatePostRequest } from '../create-post-client'

const request: CreatePostRequest = {
  title: 'Hello',
  content: 'line one\n\n![image](https://cdn.example/a.png)',
  images: ['https://cdn.example/a.png'],
  poll_enabled: false,
  visibility: 'public',
  is_sensitive: false,
  content_warning: null,
}

function respond(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

describe('createPostViaApi', () => {
  const mockFetch = jest.fn()
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = mockFetch as never
    mockGetValidToken.mockResolvedValue('token-1')
  })

  it('posts the composer payload to /api/posts with auth and CSRF headers', async () => {
    mockFetch.mockResolvedValue(respond(201, { success: true, data: { post: { id: 'p1' } } }))

    await expect(createPostViaApi(request)).resolves.toEqual({ ok: true, postId: 'p1' })

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/posts')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer token-1',
      'x-csrf-token': 'csrf',
    })
    expect(JSON.parse(init.body as string)).toEqual(request)
  })

  it('does not call the API without a session token', async () => {
    mockGetValidToken.mockResolvedValue(null)
    await expect(createPostViaApi(request)).resolves.toEqual({
      ok: false,
      status: 401,
      message: null,
    })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('returns the server status and message on rejection', async () => {
    mockFetch.mockResolvedValue(
      respond(403, { success: false, error: { message: 'You are muted in this group' } })
    )
    await expect(createPostViaApi(request)).resolves.toEqual({
      ok: false,
      status: 403,
      message: 'You are muted in this group',
    })
  })

  it('reads a plain string error too', async () => {
    mockFetch.mockResolvedValue(respond(400, { error: 'Invalid input' }))
    await expect(createPostViaApi(request)).resolves.toMatchObject({ message: 'Invalid input' })
  })

  it('treats a 2xx without a post id as a failure', async () => {
    mockFetch.mockResolvedValue(respond(201, { success: true, data: {} }))
    await expect(createPostViaApi(request)).resolves.toEqual({
      ok: false,
      status: 502,
      message: null,
    })
  })
})
