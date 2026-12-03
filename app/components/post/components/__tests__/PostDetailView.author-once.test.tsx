import React from 'react'
import { render, screen } from '@testing-library/react'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/ui/Dynamic', () => ({ DynamicCommentsModal: () => null }))
jest.mock('@/app/components/ui/ProBadge', () => ({ ProBadgeOverlay: () => null }))
jest.mock('../PostDetailActions', () => ({ PostDetailActions: () => null }))
jest.mock('../PostModal', () => ({
  PostModal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
jest.mock('../CustomPollCard', () => ({ CustomPollCard: () => null }))

import PostDetailView from '../PostDetailView'

type Props = React.ComponentProps<typeof PostDetailView>

function props(authorHandle: string | null): Props {
  return {
    openPost: {
      id: 'post-1',
      title: 'Is this a real breakout',
      content: 'Body text',
      author_handle: authorHandle,
      author_avatar_url: 'https://example.com/a.png',
      created_at: '2026-04-01T00:00:00.000Z',
      comment_count: 8,
      like_count: 0,
      dislike_count: 0,
    },
    onClose: jest.fn(),
    asPage: true,
    language: 'en',
    currentUserId: null,
    viewerKey: 'anon',
    accessToken: null,
    showingOriginal: true,
    setShowingOriginal: jest.fn(),
    translatedContent: null,
    translating: false,
    translatedListPosts: {},
    removeImagesFromContent: (content: string) => content,
    customPoll: null,
    loadingCustomPoll: false,
    customPollUserVotes: [],
    selectedPollOptions: [],
    setSelectedPollOptions: jest.fn(),
    votingCustomPoll: false,
    submitCustomPollVote: jest.fn(),
    userReaction: null,
    userBookmarks: {},
    bookmarkCounts: {},
    onToggleReaction: jest.fn(),
    onBookmark: jest.fn(),
    onOpenBookmarkFolder: jest.fn(),
    onRepost: jest.fn(),
    showToast: jest.fn(),
    comments: [],
    loadingComments: false,
    submittingComment: false,
    onSubmitComment: jest.fn(),
    replyingTo: null,
    setReplyingTo: jest.fn(),
    submittingReply: false,
    onSubmitReply: jest.fn(),
    commentLikeLoading: {},
    onToggleCommentLike: jest.fn(),
    onToggleCommentDislike: jest.fn(),
    deletingCommentId: null,
    onDeleteComment: jest.fn(),
    expandedReplies: {},
    setExpandedReplies: jest.fn(),
    translatedComments: {},
    t: (key: string) => key,
  } as unknown as Props
}

// #874: the post page showed an avatar + "suoha" at the top right and
// "@suoha" again on the next line.
describe('PostDetailView author', () => {
  it('links to the author exactly once', () => {
    render(<PostDetailView {...props('suoha')} />)

    const authorLinks = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/u/suoha')
    expect(authorLinks).toHaveLength(1)
    expect(authorLinks[0]).toHaveTextContent('suoha')
    expect(screen.queryByText('@suoha')).not.toBeInTheDocument()
  })

  it('keeps the placeholder for a post without an author handle', () => {
    render(<PostDetailView {...props(null)} />)

    expect(screen.getByText('user')).toBeInTheDocument()
  })
})
