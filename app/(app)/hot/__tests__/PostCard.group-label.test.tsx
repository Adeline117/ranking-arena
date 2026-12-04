/**
 * #908 group 2: when every post on /hot carries the same group label
 * ("综合讨论"), the label is noise and the cards drop it.
 */
import { render, screen } from '@testing-library/react'
import { PostCard } from '../components/PostCard'
import type { Post } from '../types'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'zh' }),
}))

const post: Post = {
  id: 'p1',
  group: '综合讨论',
  title: 'Title',
  author: 'alice',
  author_handle: 'alice',
  time: '1 天前',
  body: 'Body text',
  comments: 0,
  likes: 0,
  hotScore: 1,
  views: 0,
}

function renderCard(props: { showGroup?: boolean; post?: Post }) {
  return render(
    <PostCard
      post={props.post ?? post}
      rank={4}
      hotTag={null}
      showGroup={props.showGroup}
      isExpanded={false}
      onToggleExpand={() => {}}
      onOpenPost={() => {}}
      localizedName={(zh) => zh}
      t={(key) => key}
      language="zh"
    />
  )
}

describe('/hot post card group label', () => {
  it('shows the group label by default', () => {
    renderCard({})
    expect(screen.getByText('综合讨论')).toBeInTheDocument()
  })

  it('hides the label when the list says it is the same on every post', () => {
    renderCard({ showGroup: false })
    expect(screen.queryByText('综合讨论')).not.toBeInTheDocument()
    expect(screen.getByText('#4')).toBeInTheDocument()
  })

  it('renders no empty pill when a post has no group name', () => {
    const { container } = renderCard({ post: { ...post, group: '' } })
    const meta = container.querySelector('.hot-post-meta')
    expect(meta?.children).toHaveLength(1)
  })
})
