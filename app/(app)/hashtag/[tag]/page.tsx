import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { BASE_URL } from '@/lib/constants/urls'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { probePublicHashtag } from '@/lib/data/hashtags'
import {
  HASHTAG_EXISTENCE_PROBE_LIMIT,
  HASHTAG_PROBE_HEADER,
  decodeHashtagParam,
  isPublicHashtagProbe,
} from '@/lib/hashtags/page-existence'
import HashtagClient from './HashtagClient'

// Whether a topic has any publicly readable post can change at any time
// (new posts, audience changes); never cache the existence decision.
export const dynamic = 'force-dynamic'

interface HashtagPageProps {
  params: Promise<{ tag: string }>
}

export async function generateMetadata({ params }: HashtagPageProps): Promise<Metadata> {
  const { tag } = await params
  const decodedTag = decodeHashtagParam(tag)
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
  const { tag } = await params
  const decodedTag = decodeHashtagParam(tag)

  // #827: the page used to open for any string, so a topic nobody posted
  // under rendered an empty 200 page. A topic with no publicly readable post
  // is a 404.
  //
  // #846: this component runs under the loading.tsx boundary, after the
  // response is already committed with HTTP 200 — notFound() here can only
  // swap in the not-found view. The real 404 status comes from the proxy
  // (lib/hashtags/page-existence.ts), which probes document requests before
  // rendering starts and forwards its verdict in a request header. Probe here
  // only when the proxy did not (client-side navigations), so a request never
  // pays for the lookup twice.
  const proxyVerdict = (await headers()).get(HASHTAG_PROBE_HEADER)
  const verdict = isPublicHashtagProbe(proxyVerdict)
    ? proxyVerdict
    : await probePublicHashtag(getSupabaseAdmin(), decodedTag, {
        limit: HASHTAG_EXISTENCE_PROBE_LIMIT,
      })
  if (verdict === 'missing') notFound()

  return <HashtagClient tag={decodedTag} />
}
