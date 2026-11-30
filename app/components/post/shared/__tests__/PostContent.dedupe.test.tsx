import { render, screen } from '@testing-library/react'
import { PostContent } from '../PostContent'

const post = {
  id: 'p1',
  title: '爆仓记录：',
  content: '爆仓记录：$BTC 多单爆仓',
  author_handle: 'botrunner',
  author_avatar_url: 'https://robohash.org/x.png',
  created_at: '2026-11-29T00:00:00.000Z',
}

describe('PostContent duplicate suppression', () => {
  it('omits author/time row when the host card already shows them', () => {
    const { container } = render(
      <PostContent post={post} language="zh" showGroup={false} showMeta={false} t={(k) => k} />
    )
    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByText('@botrunner')).toBeNull()
  })

  it('does not repeat the title at the start of the body', () => {
    const { container } = render(
      <PostContent post={post} language="zh" showMeta={false} t={(k) => k} />
    )
    expect(container.textContent).toBe('爆仓记录：$BTC 多单爆仓')
  })

  it('keeps the meta row by default', () => {
    render(<PostContent post={post} language="zh" t={(k) => k} />)
    expect(screen.getByText('@botrunner')).toBeInTheDocument()
  })
})
