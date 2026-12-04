/**
 * #908 group 4: group detail header — long date through the shared formatter,
 * initials instead of the grey default silhouette, the owner handle centred on
 * its label, and no "← 返回" wedged into the stacked mobile header.
 */
import { render, screen } from '@testing-library/react'
import GroupHeader from '../ui/GroupHeader'
import MasonryPostCard from '@/app/components/post/MasonryPostCard'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'zh',
    t: (key: string) =>
      (({ groupOwner: '群主', back: '返回', groupMembers: '成员' }) as Record<string, string>)[
        key
      ] ?? key,
  }),
}))

jest.mock('@/lib/hooks/useLoginModal', () => ({
  useLoginModal: { getState: () => ({ openLoginModal: jest.fn() }) },
}))

function renderHeader() {
  return render(
    <GroupHeader
      group={{
        id: 'g1',
        name: 'Alpha',
        // A source the browser cannot load directly used to paint the grey
        // default silhouette over the initial.
        avatar_url: 'https://cdn.example.com/group.png',
        member_count: 3,
        created_at: '2026-03-11T12:00:00Z',
        owner_handle: 'alice',
      }}
      groupId="g1"
      language="zh"
      userId={null}
      isMember={false}
      userRole={null}
      joining={false}
      onJoin={() => {}}
      onLeave={() => {}}
      onShowGroupInfo={() => {}}
      onShowMembers={() => {}}
      memberPreviews={[
        { avatar_url: 'https://cdn.example.com/member.png', handle: 'bob' },
        { avatar_url: null, handle: 'carol' },
      ]}
    />
  )
}

describe('GroupHeader display', () => {
  it('formats the creation date with the shared long format', () => {
    renderHeader()
    expect(screen.getByText('2026年3月11日')).toBeInTheDocument()
    expect(screen.queryByText(/2026\/3\/11/)).not.toBeInTheDocument()
  })

  it('shows initials, never a default-silhouette image, for group and members', () => {
    const { container } = renderHeader()

    expect(container.querySelector('img')).not.toBeInTheDocument()
    const memberButton = screen.getByRole('button', { name: /成员/ })
    expect(memberButton).toHaveTextContent('B')
    expect(memberButton).toHaveTextContent('C')
    expect(screen.getByText('A')).toBeInTheDocument()
  })

  it('centres the owner handle inside its tap box so it lines up with the label', () => {
    renderHeader()
    const owner = screen.getByRole('link', { name: '@alice' })
    expect(owner.style.display).toBe('inline-flex')
    expect(owner.style.alignItems).toBe('center')
  })

  it('keeps the back link out of the stacked mobile header', () => {
    renderHeader()
    expect(screen.getByRole('link', { name: /返回/ })).toHaveClass('hide-mobile')
  })
})

describe('MasonryPostCard in the group post grid', () => {
  it('is a block-level link so the grid spacing between cards applies', () => {
    render(
      <MasonryPostCard
        post={{
          id: 'p1',
          title: 'Title',
          author_handle: 'alice',
          created_at: '2026-03-01T00:00:00Z',
          like_count: 0,
          comment_count: 0,
        }}
        language="zh"
      />
    )
    expect(screen.getByRole('link', { name: /Title/ }).style.display).toBe('block')
  })
})
