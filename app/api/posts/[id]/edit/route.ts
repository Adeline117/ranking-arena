import { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api/middleware'
import { ApiError } from '@/lib/api/errors'
import { createLogger } from '@/lib/utils/logger'
import { deleteServerCacheByPrefix } from '@/lib/utils/server-cache'
import { socialFeatureGuard } from '@/lib/features'
import { sanitizeInput, sanitizeText } from '@/lib/utils/sanitize'

const logger = createLogger('posts-edit')

// 内容长度限制
const MAX_TITLE_LENGTH = 200
const MAX_CONTENT_LENGTH = 50000
/** Same limit the composers enforce before upload. */
const MAX_POST_IMAGES = 9

/** A well-formed absolute https URL (a bare `https://` prefix is not enough). */
function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname.length > 0
  } catch {
    return false
  }
}

/** Uploaded image URLs: an array of at most nine https URLs, or absent. */
function readImages(value: unknown): string[] | null | 'invalid' {
  if (value === undefined) return null
  if (!Array.isArray(value) || value.length > MAX_POST_IMAGES) return 'invalid'
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 2048 || !isHttpsUrl(item)) return 'invalid'
  }
  return value
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = socialFeatureGuard()
  if (guard) return guard

  const { id: postId } = await params

  const handler = withAuth(
    async ({ user, supabase, request: req }) => {
      let body: Record<string, unknown>
      try {
        body = await req.json()
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
      }

      const { title, content } = body as { title?: string; content?: string }
      const images = readImages(body.images)
      if (images === 'invalid') {
        throw ApiError.validation(`Images must be at most ${MAX_POST_IMAGES} https URLs`)
      }

      if (!title?.trim()) {
        return NextResponse.json({ error: 'Title cannot be empty' }, { status: 400 })
      }

      // 内容长度验证
      if ((title as string).length > MAX_TITLE_LENGTH) {
        return NextResponse.json(
          { error: `Title cannot exceed ${MAX_TITLE_LENGTH} characters` },
          { status: 400 }
        )
      }

      if (content && (content as string).length > MAX_CONTENT_LENGTH) {
        return NextResponse.json(
          { error: `Content cannot exceed ${MAX_CONTENT_LENGTH} characters` },
          { status: 400 }
        )
      }

      // 获取帖子信息，验证所有权
      const { data: post, error: fetchError } = await supabase
        .from('posts')
        .select('author_id')
        .eq('id', postId)
        .single()

      if (fetchError || !post) {
        return NextResponse.json({ error: 'Post not found' }, { status: 404 })
      }

      if (post.author_id !== user.id) {
        return NextResponse.json({ error: 'No permission to edit this post' }, { status: 403 })
      }

      // Sanitize to prevent XSS (same as post creation). The body keeps its
      // line breaks: sanitizeInput strips control characters, newlines
      // included, which flattened every edited post into one line.
      const sanitizedTitle = sanitizeInput((title as string).trim())
      const sanitizedContent =
        typeof content === 'string' ? sanitizeText(content, { preserveNewlines: true }) : ''

      // 更新帖子
      const { data: updatedPost, error: updateError } = await supabase
        .from('posts')
        .update({
          title: sanitizedTitle,
          content: sanitizedContent,
          // Only replace the attachment list when the client sent one; the
          // inline editors send title and content only.
          ...(images ? { images } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', postId)
        .select()
        .single()

      if (updateError) {
        logger.error('Update error', { error: updateError, postId, userId: user.id })
        return NextResponse.json({ error: 'Update failed' }, { status: 500 })
      }

      // 清除帖子列表缓存
      deleteServerCacheByPrefix('posts:')

      return NextResponse.json({ success: true, post: updatedPost })
    },
    { name: 'posts-edit', rateLimit: 'write' }
  )

  return handler(request)
}
