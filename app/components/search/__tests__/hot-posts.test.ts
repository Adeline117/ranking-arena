import { mapHotPosts } from '../hot-posts'

describe('mapHotPosts', () => {
  it('keeps a real title and shows live interaction heat, not a stored score', () => {
    expect(
      mapHotPosts(
        [
          {
            id: 'post-1',
            title: 'Market update',
            view_count: 12,
            like_count: 3,
          },
        ],
        'No title'
      )
    ).toEqual([
      {
        id: 'post-1',
        title: 'Market update',
        // 3 likes × 3; views are not part of the heat.
        hotScore: 9,
        rank: 1,
        view_count: 12,
      },
    ])
  })

  it('uses a clean content snippet for untitled posts', () => {
    const content = `# ${'A'.repeat(85)} **signal**`
    const [post] = mapHotPosts([{ id: 'post-2', title: 'Untitled', content }], 'No title')

    expect(post.title).toHaveLength(83)
    expect(post.title.endsWith('...')).toBe(true)
  })

  it('computes the heat from likes and comments and localizes an empty title', () => {
    expect(
      mapHotPosts(
        [
          {
            id: 'post-3',
            view_count: 10,
            like_count: 2,
            comment_count: 1,
          },
        ],
        '暂无标题'
      )[0]
    ).toMatchObject({ title: '暂无标题', hotScore: 11, rank: 1 }) // 2×3 + 1×5
  })
})
