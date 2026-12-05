import type { SupabaseClient } from '@supabase/supabase-js'

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))
jest.mock('@/lib/cache', () => ({
  delByPattern: jest.fn().mockResolvedValue(undefined),
  CachePattern: { allPosts: () => 'posts:*' },
}))

import { createPost } from '../posts'

function client() {
  const inserted: Array<Record<string, unknown>> = []
  const supabase = {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row)
        return {
          select: () => ({ single: async () => ({ data: { id: 'p1', ...row }, error: null }) }),
        }
      },
    }),
  } as unknown as SupabaseClient
  return { supabase, inserted }
}

const reputation = { score: 0, verified: false }

describe('createPost', () => {
  it('keeps paragraph breaks and image lines in the stored content', async () => {
    const { supabase, inserted } = client()
    const content = 'first paragraph\n\nsecond paragraph\n![image](https://cdn.example/a.png)'

    await createPost(supabase, 'user-1', 'alice', {
      title: 'Hello',
      content,
      authorReputation: reputation,
    })

    expect(inserted[0].content).toBe(content)
  })

  it('strips markup from the content', async () => {
    const { supabase, inserted } = client()
    await createPost(supabase, 'user-1', 'alice', {
      title: 'Hello',
      content: 'safe<script>alert(1)</script> text',
      authorReputation: reputation,
    })
    expect(inserted[0].content).not.toContain('<script>')
  })

  it('stores attached image URLs and the session author', async () => {
    const { supabase, inserted } = client()
    await createPost(supabase, 'user-1', 'alice', {
      title: 'Hello',
      content: '',
      images: ['https://cdn.example/a.png'],
      authorReputation: reputation,
    })
    expect(inserted[0]).toMatchObject({
      author_id: 'user-1',
      author_handle: 'alice',
      images: ['https://cdn.example/a.png'],
      content: '',
    })
  })

  it('omits the images column when nothing is attached', async () => {
    const { supabase, inserted } = client()
    await createPost(supabase, 'user-1', 'alice', {
      title: 'Hello',
      content: 'text',
      authorReputation: reputation,
    })
    expect(inserted[0]).not.toHaveProperty('images')
  })
})
