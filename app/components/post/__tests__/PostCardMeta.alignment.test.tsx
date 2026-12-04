/**
 * Post card meta rows (author · time · comments · likes) must stay on one
 * line: a long @handle truncates with an ellipsis instead of wrapping onto its
 * own line and pushing the time/counters half a line down (UI walk-through,
 * /hot + /groups on mobile).
 */
import { render, screen, within } from '@testing-library/react'
import { PostCard } from '@/app/(app)/hot/components/PostCard'
import MasonryPostCard from '@/app/components/post/MasonryPostCard'
import type { Post } from '@/app/(app)/hot/types'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

const LONG_HANDLE = 'a_really_long_trader_handle_that_would_wrap_on_mobile'

function expectSingleLine(meta: HTMLElement) {
  expect(meta.style.display).toBe('flex')
  expect(meta.style.flexWrap).toBe('nowrap')
  expect(meta.style.alignItems).toBe('center')
}

function expectTruncates(el: HTMLElement) {
  expect(el.style.whiteSpace).toBe('nowrap')
  expect(el.style.textOverflow).toBe('ellipsis')
  expect(el.style.overflow).toBe('hidden')
  expect(['0', '0px']).toContain(el.style.minWidth)
}

describe('post card meta alignment', () => {
  it('keeps the /hot card author, time, comments and likes in one non-wrapping row', () => {
    const post: Post = {
      id: 'p1',
      group: 'g',
      title: 'Title',
      author: LONG_HANDLE,
      author_handle: LONG_HANDLE,
      time: '8 months ago',
      body: 'Body text',
      comments: 3,
      likes: 7,
      hotScore: 1,
      views: 0,
    }
    render(
      <PostCard
        post={post}
        rank={1}
        hotTag={null}
        isExpanded={false}
        onToggleExpand={() => {}}
        onOpenPost={() => {}}
        localizedName={(zh) => zh}
        t={(key) => key}
        language="en"
      />
    )

    const meta = screen.getByTestId('post-card-meta')
    expectSingleLine(meta)
    const author = within(meta).getByText(/^@a_really_long_trader/)
    expectTruncates(author)
    // The link centres its text in the 44px mobile tap box, so the handle
    // shares a line with the time and counters (#908).
    const authorLink = within(meta).getByRole('link', { name: /^@a_really_long_trader/ })
    expect(authorLink.style.display).toBe('inline-flex')
    expect(authorLink.style.alignItems).toBe('center')
    expect(within(meta).getByText('8 months ago')).toBeInTheDocument()
    expect(meta).toHaveTextContent('3')
    expect(meta).toHaveTextContent('7')
    // Time renders inline (span), not as a block <p> with its own line box.
    expect(within(meta).getByText('8 months ago').tagName).toBe('SPAN')
  })

  it('keeps the masonry card author and date on one line with a truncating handle', () => {
    render(
      <MasonryPostCard
        post={{
          id: 'p2',
          title: 'Title',
          author_handle: LONG_HANDLE,
          created_at: '2026-03-01T00:00:00Z',
          like_count: 2,
          comment_count: 1,
        }}
        language="en"
      />
    )

    const meta = screen.getByTestId('post-card-meta')
    expectSingleLine(meta)
    const author = within(meta).getByText(/^@a_really_long_trader/)
    expectTruncates(author)
    expect(meta.children).toHaveLength(2)
    expect((meta.children[1] as HTMLElement).style.flexShrink).toBe('0')
  })
})
