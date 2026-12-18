import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BASE_URL } from '@/lib/constants/urls'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { getPostsByHashtag } from '@/lib/data/hashtags'
import HashtagClient from './HashtagClient'
import { features } from '@/lib/features'

// Whether a topic has any publicly readable post can change at any time
// (new posts, audience changes); never cache the existence decision.
export const dynamic = 'force-dynamic'

// How many of the newest tagged posts to inspect for a publicly readable one.
const EXISTENCE_PROBE_LIMIT = 50

interface HashtagPageProps {
  params: Promise<{ tag: string }>
}

// 畸形的 % 序列会让 decodeURIComponent 抛 URIError（→ 500）。
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export async function generateMetadata({ params }: HashtagPageProps): Promise<Metadata> {
  // Social off: the route is a 404, so no post/group data goes into its metadata.
  if (!features.social) return { robots: { index: false, follow: false } }
  const { tag } = await params
  const decodedTag = safeDecode(tag)
  const title = `#${decodedTag} - Arena`
  const description = `Posts tagged with #${decodedTag} on Arena, the crypto trader ranking platform.`

  return {
    title,
    description,
    // 任意字符串、任意大小写都能打开这个页面，且帖子列表只在客户端加载，
    // 服务端 HTML 没有内容：不收录，只让爬虫沿链接继续走。
    robots: { index: false, follow: true },
    alternates: {
      canonical: `${BASE_URL}/hashtag/${encodeURIComponent(decodedTag.toLowerCase())}`,
    },
    openGraph: {
      title,
      description,
      url: `${BASE_URL}/hashtag/${tag}`,
      siteName: 'Arena',
      type: 'website',
      images: [{ url: `${BASE_URL}/og-image.png`, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [`${BASE_URL}/og-image.png`],
      creator: '@arenafi',
    },
  }
}

export default async function HashtagPage({ params }: HashtagPageProps) {
  // Hashtag pages list posts: 404 while social is outside the launch scope.
  if (!features.social) notFound()

  const { tag } = await params
  const decodedTag = safeDecode(tag)

  // #827: the page used to open for any string, so a topic nobody posted
  // under rendered an empty 200 page. A topic with no publicly readable post
  // is a real 404. The data layer re-applies the public post audience.
  const { posts } = await getPostsByHashtag(getSupabaseAdmin(), decodedTag, {
    limit: EXISTENCE_PROBE_LIMIT,
  })
  // 流式渲染下（loading.tsx）此处状态码为 200，只显示未找到界面 + noindex；
  // 已评估过在 proxy 里先探测以返回真实 404 的方案，成本不值（#846）。
  if (posts.length === 0) notFound()

  return <HashtagClient tag={decodedTag} />
}
