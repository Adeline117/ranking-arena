import { getCsrfHeaders } from '@/lib/api/client'
import { tokenRefreshCoordinator } from '@/lib/auth/token-refresh'

/**
 * Browser-side post creation. Both composers go through `POST /api/posts`, so
 * every new post gets the server-side steps a direct table insert skipped:
 * content sanitising, language detection, hashtag sync, @mention
 * notifications, group posting rules and list-cache invalidation. The author
 * handle is resolved on the server from the session, never sent by the page.
 */

export interface CreatePostRequest {
  title: string
  content: string
  images: string[]
  group_id?: string
  poll_enabled: boolean
  visibility: 'public' | 'followers' | 'group'
  is_sensitive: boolean
  content_warning: string | null
}

export type CreatePostResult =
  | { ok: true; postId: string }
  | { ok: false; status: number; message: string | null }

function readPostId(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const data = (body as { data?: unknown }).data
  if (typeof data !== 'object' || data === null) return null
  const post = (data as { post?: unknown }).post
  if (typeof post !== 'object' || post === null) return null
  const id = (post as { id?: unknown }).id
  return typeof id === 'string' && id.length > 0 ? id : null
}

function readErrorMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const error = (body as { error?: unknown }).error
  if (typeof error === 'string' && error.length > 0) return error
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.length > 0) return message
  }
  return null
}

export async function createPostViaApi(request: CreatePostRequest): Promise<CreatePostResult> {
  const token = await tokenRefreshCoordinator.getValidToken()
  if (!token) return { ok: false, status: 401, message: null }

  const response = await fetch('/api/posts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...getCsrfHeaders(),
    },
    body: JSON.stringify(request),
  })
  const body: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    return { ok: false, status: response.status, message: readErrorMessage(body) }
  }
  const postId = readPostId(body)
  // A 2xx without a post id is a contract break, not a published post.
  if (!postId) return { ok: false, status: 502, message: null }
  return { ok: true, postId }
}

export interface UpdatePostRequest {
  title: string
  content: string
  images: string[]
}

export type UpdatePostResult = { ok: true } | { ok: false; status: number; message: string | null }

/**
 * Browser-side post edit through `PUT /api/posts/[id]/edit`: the server
 * verifies ownership and sanitises the content, which a direct table update
 * from the page skipped.
 */
export async function updatePostViaApi(
  postId: string,
  request: UpdatePostRequest
): Promise<UpdatePostResult> {
  const token = await tokenRefreshCoordinator.getValidToken()
  if (!token) return { ok: false, status: 401, message: null }

  const response = await fetch(`/api/posts/${encodeURIComponent(postId)}/edit`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...getCsrfHeaders(),
    },
    body: JSON.stringify(request),
  })
  if (response.ok) return { ok: true }
  const body: unknown = await response.json().catch(() => null)
  return { ok: false, status: response.status, message: readErrorMessage(body) }
}
