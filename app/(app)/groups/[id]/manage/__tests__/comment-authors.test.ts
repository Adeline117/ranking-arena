import { unresolvedCommentAuthorIds, withCommentAuthors } from '../comment-authors'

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
