/**
 * Generic site card.
 * GET /api/og                         site card
 * GET /api/og?type=site               site card
 * GET /api/og?type=learn              Arena Learn index card
 * GET /api/og?type=learn&slug=<slug>  one Learn article (title from the article list)
 * GET /api/og?type=claim              claim page card (404 while claim is off)
 *
 * Every word on the image is written here or read from the repository's own
 * article list: a request picks a card from this closed set and nothing else
 * in the URL is drawn. `title`, `subtitle`, `s1l`/`s1v`…, `avatar` and
 * `author` from older links are not read at all. A `type` outside the set, or
 * a `slug` that is not an article, is a 404 with no image.
 */
import { ImageResponse } from 'next/og'
import { NextRequest } from 'next/server'
import { checkRateLimit, RateLimitPresets } from '@/lib/api'
import { getArticleBySlug } from '@/app/(app)/learn/articles'
import { features } from '@/lib/features'

export const runtime = 'edge'

interface SiteCardText {
  title: string
  subtitle: string
}

const SITE_CARD: SiteCardText = { title: 'Arena', subtitle: 'Crypto Trader Leaderboard' }
const LEARN_CARD: SiteCardText = { title: 'Learn', subtitle: 'Arena Learn' }
const CLAIM_CARD: SiteCardText = {
  title: 'Claim Your Trader Profile',
  subtitle: 'Verify ownership and take control',
}

/** The card a request selects, or null when it selects nothing in the set. */
function selectCard(searchParams: URLSearchParams): SiteCardText | null {
  const type = searchParams.get('type')
  if (type === null || type === 'site') return SITE_CARD
  // The claim card belongs to the claim page; with claim off that page is a 404.
  if (type === 'claim') return features.claim ? CLAIM_CARD : null
  if (type === 'learn') {
    const slug = searchParams.get('slug')
    if (slug === null) return LEARN_CARD
    const article = getArticleBySlug(slug)
    // The image URL carries no language, so the card uses the English title.
    return article ? { title: article.title.en, subtitle: LEARN_CARD.subtitle } : null
  }
  return null
}

export async function GET(request: NextRequest) {
  const rateLimitResp = await checkRateLimit(request, RateLimitPresets.public)
  if (rateLimitResp) return rateLimitResp

  const card = selectCard(request.nextUrl.searchParams)
  if (!card) {
    return new Response('No such card', {
      status: 404,
      headers: { 'Cache-Control': 'private, no-store, max-age=0' },
    })
  }
  const { title, subtitle } = card

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'linear-gradient(135deg, #0f0f1a 0%, #1a1a2e 50%, #16213e 100%)',
        fontFamily: 'sans-serif',
        color: '#fff',
        padding: 0,
      }}
    >
      {/* Top accent bar */}
      <div
        style={{
          height: 6,
          background: 'linear-gradient(90deg, #8b6fa8, #6366f1, #8b6fa8)',
          display: 'flex',
        }}
      />

      {/* Content */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          padding: '48px 56px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div
              style={{
                fontSize: 40,
                fontWeight: 800,
                lineHeight: 1.15,
                letterSpacing: '-0.02em',
              }}
            >
              {title}
            </div>
            <div
              style={{
                fontSize: 22,
                color: 'rgba(255,255,255,0.65)',
                marginTop: 4,
              }}
            >
              {subtitle}
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '16px 56px',
          borderTop: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div style={{ fontSize: 20, fontWeight: 700, color: 'rgba(255,255,255,0.7)' }}>Arena</div>
        <div style={{ fontSize: 14, color: 'rgba(255,255,255,0.35)' }}>arenafi.org</div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    }
  )
}
