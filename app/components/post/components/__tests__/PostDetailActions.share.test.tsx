import { act, fireEvent, render, screen } from '@testing-library/react'

jest.mock('@/app/components/ui/ReportModal', () => () => null)

import { PostDetailActions } from '../PostDetailActions'

// #1582: the action bar is the post page's only share entry point.
describe('PostDetailActions share', () => {
  it('copies the post link on desktop and confirms it', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const showToast = jest.fn()

    render(
      <PostDetailActions
        postId="p1"
        postTitle="Hello"
        authorId="a1"
        currentUserId={null}
        userReaction={null}
        likeCount={0}
        dislikeCount={0}
        isBookmarked={false}
        bookmarkCount={0}
        accessToken={null}
        onToggleReaction={jest.fn()}
        onBookmark={jest.fn()}
        onOpenBookmarkFolder={jest.fn()}
        onRepost={jest.fn()}
        showToast={showToast}
        t={(key) => key}
      />
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /share/ }))
    })

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/post/p1`)
    expect(showToast).toHaveBeenCalledWith('linkCopied', 'success')
  })
})
