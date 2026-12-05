import type { SupabaseClient } from '@supabase/supabase-js'
import {
  fetchCommentAuthorProfiles,
  fetchVisibleGroupComments,
  unresolvedCommentAuthorIds,
  withCommentAuthors,
  type StoredComment,
} from '../comment-authors'

const comment = (id: string, user_id: string) => ({
  id,
  content: `c-${id}`,
  created_at: '2026-12-01T00:00:00.000Z',
  post_id: 'p1',
  user_id,
})

describe('group manage comment authors', () => {
  const known = new Map([['member-1', { handle: 'alice' }]])

  it('asks only for authors the member lookup did not return, each once', () => {
    const rows = [comment('1', 'member-1'), comment('2', 'guest-1'), comment('3', 'guest-1')]
    expect(unresolvedCommentAuthorIds(rows, known)).toEqual(['guest-1'])
  })

  it('asks for nothing when every author is already known', () => {
    expect(unresolvedCommentAuthorIds([comment('1', 'member-1')], known)).toEqual([])
  })

  it('attaches the handle and drops the user id from the rendered row', () => {
    expect(withCommentAuthors([comment('1', 'member-1')], known)).toEqual([
      {
        id: '1',
        content: 'c-1',
        created_at: '2026-12-01T00:00:00.000Z',
        post_id: 'p1',
        author_handle: 'alice',
      },
    ])
  })

  it('renders a null author when the profile no longer exists', () => {
    expect(withCommentAuthors([comment('1', 'gone')], known)[0].author_handle).toBeNull()
  })
})

/** In-memory tables that honour the filters the page's reads apply. */
function database(tables: Record<string, Array<Record<string, unknown>>>) {
  const from = (name: string) => {
    let rows = [...(tables[name] ?? [])]
    let cap = Infinity
    const chain: Record<string, unknown> = {
      select: () => chain,
      in: (field: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[field]))
        return chain
      },
      is: (field: string, value: unknown) => {
        rows = rows.filter((row) => (row[field] ?? null) === value)
        return chain
      },
      order: (field: string, options: { ascending: boolean }) => {
        rows.sort((a, b) =>
          options.ascending
            ? String(a[field]).localeCompare(String(b[field]))
            : String(b[field]).localeCompare(String(a[field]))
        )
        return chain
      },
      limit: (count: number) => {
        cap = count
        return chain
      },
      then: (resolve: (value: unknown) => void) =>
        resolve({ data: rows.slice(0, cap), error: null }),
    }
    return chain
  }
  return { from } as unknown as SupabaseClient
}

describe('group manage comment reads', () => {
  const supabase = database({
    comments: [
      {
        id: 'c-old',
        content: 'kept',
        user_id: 'guest-1',
        created_at: '2026-12-01T00:00:00.000Z',
        post_id: 'p1',
        deleted_at: null,
      },
      {
        id: 'c-deleted',
        content: 'removed by moderation',
        user_id: 'member-1',
        created_at: '2026-12-02T00:00:00.000Z',
        post_id: 'p1',
        deleted_at: '2026-12-03T00:00:00.000Z',
      },
      {
        id: 'c-new',
        content: 'kept too',
        user_id: 'member-1',
        created_at: '2026-12-04T00:00:00.000Z',
        post_id: 'p1',
        deleted_at: null,
      },
      {
        id: 'c-other-group',
        content: 'another post',
        user_id: 'member-1',
        created_at: '2026-12-05T00:00:00.000Z',
        post_id: 'p-elsewhere',
        deleted_at: null,
      },
    ],
    user_profiles: [
      { id: 'guest-1', handle: 'bob', avatar_url: null },
      { id: 'someone-else', handle: 'zed', avatar_url: null },
    ],
  })

  it('hides soft-deleted comments and comments on other posts, newest first', async () => {
    const { data } = await fetchVisibleGroupComments(supabase, ['p1'])
    expect((data ?? []).map((row) => row.id)).toEqual(['c-new', 'c-old'])
  })

  it('makes a non-member comment findable by its author handle', async () => {
    const members = new Map([['member-1', { handle: 'alice' }]])
    const { data: comments } = await fetchVisibleGroupComments(supabase, ['p1'])
    const stored = (comments ?? []) as StoredComment[]

    const missing = unresolvedCommentAuthorIds(stored, members)
    expect(missing).toEqual(['guest-1'])

    const { data: profiles } = await fetchCommentAuthorProfiles(supabase, missing)
    const known = new Map<string, { handle?: string | null }>(members)
    for (const profile of profiles ?? []) known.set(profile.id, { handle: profile.handle })

    expect(withCommentAuthors(stored, known).map((c) => [c.id, c.author_handle])).toEqual([
      ['c-new', 'alice'],
      ['c-old', 'bob'],
    ])
  })
})
