/**
 * PUT /api/posts/[id]/edit — the inline editors and the edit page both save
 * through this route. It must keep the author's line breaks (it used to strip
 * them), leave attachments alone unless a new list is sent, and only let the
 * author edit.
 */

jest.mock('next/server', () => {
  class MockNextResponse {
    status: number
    constructor(
      private readonly body: unknown,
      init: { status?: number } = {}
    ) {
      this.status = init.status ?? 200
    }
    async json() {
      return this.body
    }
    static json(body: unknown, init?: { status?: number }) {
      return new MockNextResponse(body, init)
    }
  }
  return { NextResponse: MockNextResponse, NextRequest: class {} }
})

const mockContext: { user: { id: string }; supabase: unknown } = {
  user: { id: 'author-1' },
  supabase: null,
}
jest.mock('@/lib/api/middleware', () => ({
  // Like the real middleware: a thrown ApiError becomes a response with its status.
  withAuth: (handler: (ctx: unknown) => unknown) => async (request: unknown) => {
    try {
      return await handler({ ...mockContext, request })
    } catch (error) {
      const { NextResponse } = jest.requireMock<typeof import('next/server')>('next/server')
      const status = (error as { statusCode?: number }).statusCode ?? 500
      return NextResponse.json({ success: false, error: { message: String(error) } }, { status })
    }
  },
}))
jest.mock('@/lib/features', () => ({ socialFeatureGuard: () => null }))
jest.mock('@/lib/utils/server-cache', () => ({ deleteServerCacheByPrefix: jest.fn() }))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))

import { PUT } from '../route'

/** One post row; records the update the route applies. */
function database(post: { author_id: string } | null) {
  const updates: Array<Record<string, unknown>> = []
  const supabase = {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: post, error: post ? null : { message: 'none' } }),
        }),
      }),
      update: (row: Record<string, unknown>) => {
        updates.push(row)
        return {
          eq: () => ({
            select: () => ({ single: async () => ({ data: { id: 'p1', ...row }, error: null }) }),
          }),
        }
      },
    }),
  }
  return { supabase, updates }
}

async function put(body: unknown, db: ReturnType<typeof database>) {
  mockContext.supabase = db.supabase
  const request = { json: async () => body }
  const response = await PUT(request as never, { params: Promise.resolve({ id: 'p1' }) })
  return response as unknown as { status: number; json: () => Promise<unknown> }
}

describe('PUT /api/posts/[id]/edit', () => {
  it('keeps paragraph breaks and image lines in the saved content', async () => {
    const db = database({ author_id: 'author-1' })
    const content = 'first paragraph\n\nsecond paragraph\n![image](https://cdn.example/a.png)'

    const response = await put({ title: 'Title', content }, db)

    expect(response.status).toBe(200)
    expect(db.updates[0].content).toBe(content)
  })

  it('strips markup from the content', async () => {
    const db = database({ author_id: 'author-1' })
    await put({ title: 'Title', content: 'safe<script>alert(1)</script> text' }, db)
    expect(db.updates[0].content).not.toContain('<script>')
  })

  it('leaves the attachment list alone when none is sent (inline editors)', async () => {
    const db = database({ author_id: 'author-1' })
    await put({ title: 'Title', content: 'text' }, db)
    expect(db.updates[0]).not.toHaveProperty('images')
  })

  it('replaces the attachment list when the edit page sends one', async () => {
    const db = database({ author_id: 'author-1' })
    await put({ title: 'Title', content: 'text', images: ['https://cdn.example/a.png'] }, db)
    expect(db.updates[0].images).toEqual(['https://cdn.example/a.png'])
  })

  it('stores an empty body as an empty string', async () => {
    const db = database({ author_id: 'author-1' })
    await put({ title: 'Title only' }, db)
    expect(db.updates[0].content).toBe('')
  })

  it.each([
    ['a non-https URL', ['http://cdn.example/a.png']],
    ['more than nine images', Array.from({ length: 10 }, (_, i) => `https://cdn.example/${i}.png`)],
    ['a non-array', 'https://cdn.example/a.png'],
    ['a bare https:// prefix', ['https://']],
    ['an https URL that does not parse', ['https://bad host/image.png']],
  ])('rejects %s without updating', async (_label, images) => {
    const db = database({ author_id: 'author-1' })
    const response = await put({ title: 'Title', content: 'text', images }, db)
    expect(response.status).toBe(400)
    expect(db.updates).toEqual([])
  })

  it('refuses to edit a post the viewer did not write', async () => {
    const db = database({ author_id: 'someone-else' })
    const response = await put({ title: 'Title', content: 'text' }, db)
    expect(response.status).toBe(403)
    expect(db.updates).toEqual([])
  })

  it('answers 404 for a missing post and 400 for an empty title', async () => {
    expect((await put({ title: 'Title', content: 'text' }, database(null))).status).toBe(404)
    expect(
      (await put({ title: '  ', content: 'text' }, database({ author_id: 'author-1' }))).status
    ).toBe(400)
  })
})
