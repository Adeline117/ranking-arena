import { postEngagement } from '@/lib/posts/hot-rank'

export interface HotPostSource {
  id: string
  title?: string | null
  content?: string | null
  view_count?: number | null
  like_count?: number | null
  comment_count?: number | null
  repost_count?: number | null
}

export interface HotPostItem {
  id: string
  title: string
  hotScore: number
  rank: number
  view_count?: number
}

export function mapHotPosts(posts: HotPostSource[], noTitle: string): HotPostItem[] {
  return posts.map((post, index) => {
    const rawTitle = post.title?.trim()
    const hasRealTitle = rawTitle && rawTitle.toLowerCase() !== 'untitled'
    let title: string

    if (hasRealTitle) {
      title = rawTitle
    } else if (post.content) {
      const plain = post.content.replace(/[#*_~`>|\[\]()]/g, '').trim()
      title = plain.length > 80 ? `${plain.slice(0, 80)}...` : plain
    } else {
      title = noTitle
    }

    return {
      id: post.id,
      title,
      // Live interaction heat, the same number /hot and the home rail show.
      hotScore: postEngagement(post),
      rank: index + 1,
      view_count: post.view_count ?? undefined,
    }
  })
}
