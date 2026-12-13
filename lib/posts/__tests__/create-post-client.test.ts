const mockGetValidToken = jest.fn()
jest.mock('@/lib/auth/token-refresh', () => ({
  tokenRefreshCoordinator: { getValidToken: () => mockGetValidToken() },
}))
jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({ 'x-csrf-token': 'csrf' }) }))

import { createPostViaApi, updatePostViaApi, type CreatePostRequest } from '../create-post-client'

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

describe('updatePostViaApi', () => {
  const mockFetch = jest.fn()
  const edit = { title: 'T', content: 'a\nb', images: ['https://cdn.example/a.png'] }
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = mockFetch as never
    mockGetValidToken.mockResolvedValue('token-1')
  })

  it('sends the edit to PUT /api/posts/[id]/edit with auth and CSRF headers', async () => {
    mockFetch.mockResolvedValue(respond(200, { success: true, post: { id: 'p1' } }))

    await expect(updatePostViaApi('p1', edit)).resolves.toEqual({ ok: true })

    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/posts/p1/edit')
    expect(init.method).toBe('PUT')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer token-1', 'x-csrf-token': 'csrf' })
    expect(JSON.parse(init.body as string)).toEqual(edit)
  })

  it('does not call the API without a session token', async () => {
    mockGetValidToken.mockResolvedValue(null)
    await expect(updatePostViaApi('p1', edit)).resolves.toMatchObject({ ok: false, status: 401 })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('reports a rejection with its status and message', async () => {
    mockFetch.mockResolvedValue(respond(403, { error: 'No permission to edit this post' }))
    await expect(updatePostViaApi('p1', edit)).resolves.toEqual({
      ok: false,
      status: 403,
      message: 'No permission to edit this post',
    })
  })
})
