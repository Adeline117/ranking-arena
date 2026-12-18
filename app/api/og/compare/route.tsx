/**
 * Compare traders OG image
 * GET /api/og/compare?ids=<id>,<id>&platforms=<source>,<source>&window=7d|30d|90d
 *
 * The request names WHICH accounts (the same paired `ids`/`platforms` the
 * /compare page uses) and WHICH window; nothing else in the URL is read. Name,
 * score and ROI of every card are that trader's published row in
 * `public_ranked_leaderboard` for the window (lib/data/trader/share-rank.ts,
 * the reader behind the rank card). If any requested trader does not exist or
 * is not on that board there is a 404 and no image; a failed lookup is a 503.
 *
 * Edge runtime (Supabase client over fetch). 1200x630, 1-3 traders.
 */

import { ImageResponse } from 'next/og'
import { formatROI, formatScoreWhole } from '@/lib/utils/format'
import { NextRequest } from 'next/server'
import { isPublicRankingSourceAllowed } from '@/lib/rankings/publication-policy'
import {
  publicRankingResponseCacheHeaders,
  publicRankingResponseRejectionHeaders,
  redirectToPublicRankingResponseCacheEpoch,
} from '@/lib/rankings/public-response-cache'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { parseCompareAccounts } from '@/lib/compare/identity'
import {
  parseShareRankWindow,
  readPublishedShareRank,
  type PublishedShareRank,
} from '@/lib/data/trader/share-rank'

export const runtime = 'edge'

const C = {
  bgTop: '#0A0A0F',
  bgBottom: '#1A1A2E',
  purple: '#8B5CF6',
  purpleLight: '#A78BFA',
  purpleDim: 'rgba(139,92,246,0.18)',
  gold: '#D4AF37',
  goldLight: '#F0D060',
  goldDim: 'rgba(212,175,55,0.15)',
  white: '#FFFFFF',
  offWhite: '#EDEDED',
  dim: 'rgba(255,255,255,0.50)',
  dimmer: 'rgba(255,255,255,0.28)',
  success: '#2FE57D',
  error: '#FF5555',
  border: 'rgba(139,92,246,0.25)',
  borderGold: 'rgba(212,175,55,0.35)',
}

/** The card has room for three traders; the /compare page sends at most three. */
const MAX_TRADERS_ON_CARD = 3

function reject(message: string, status: 400 | 404 | 503): Response {
  return new Response(message, { status, headers: publicRankingResponseRejectionHeaders() })
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)

  // `names`, `rois`, `scores` and `pnls` from older links are not read at all.
  const idsParam = searchParams.get('ids')
  const platformsParam = searchParams.get('platforms')
  if (!idsParam || !platformsParam) {
    return reject('No published comparison card for this request', 404)
  }
  const parsed = parseCompareAccounts(idsParam.slice(0, 1000), platformsParam.slice(0, 300))
  if (!parsed.ok) {
    return reject('Invalid comparison: expected paired ids and platforms', 400)
  }
  const accounts = parsed.accounts
  if (accounts.length > MAX_TRADERS_ON_CARD) {
    return reject(`Invalid comparison: at most ${MAX_TRADERS_ON_CARD} traders`, 400)
  }
  if (accounts.some((account) => !isPublicRankingSourceAllowed(account.source))) {
    return reject('Unknown or unavailable ranking source', 404)
  }
  const seasonId = parseShareRankWindow(searchParams.get('window'))
  if (seasonId === null) {
    return reject('Invalid window: expected 7d, 30d or 90d', 400)
  }

  const epochRedirect = redirectToPublicRankingResponseCacheEpoch(request)
  if (epochRedirect) return epochRedirect

  const supabase = getSupabaseAdmin()
  const results = await Promise.all(
    accounts.map((account) =>
      readPublishedShareRank(supabase, {
        traderKey: account.id,
        platform: account.source,
        window: seasonId,
      })
    )
  )
  // No answer is not "no such trader": never draw from the URL instead, and do
  // not let a 404 be cached for it. The reader has logged the failure.
  if (results.some((result) => result.status === 'unavailable')) {
    return reject('Comparison card lookup unavailable', 503)
  }
  // A partial card would silently change the comparison the URL names.
  const traders: PublishedShareRank[] = []
  for (const result of results) {
    if (result.status !== 'found') {
      return reject('No published comparison card for these traders and window', 404)
    }
    traders.push(result.card)
  }
  // Scores of two rank boards are percentiles of different cohorts (#728): a
  // card that sets them side by side would compare what cannot be compared.
  if (new Set(traders.map((trader) => trader.rankBoard)).size > 1) {
    return reject('No published comparison card for traders of different rank boards', 404)
  }

  const cardWidth = traders.length === 1 ? 900 : traders.length === 2 ? 440 : 280

  return new ImageResponse(
    <div
      style={{
        width: 1200,
        height: 630,
        display: 'flex',
        flexDirection: 'column',
        background: 'linear-gradient(180deg, #0A0A0F 0%, #1A1A2E 100%)',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Background blobs */}
      <div
        style={{
          position: 'absolute',
          top: -100,
          left: -60,
          width: 400,
          height: 400,
          background: 'radial-gradient(circle, rgba(139,92,246,0.15) 0%, transparent 70%)',
          display: 'flex',
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: -80,
          right: -40,
          width: 350,
          height: 350,
          background: 'radial-gradient(circle, rgba(212,175,55,0.10) 0%, transparent 70%)',
          display: 'flex',
        }}
      />

      {/* Top accent bar */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 3,
          background: 'linear-gradient(90deg, #8B5CF6 0%, #D4AF37 50%, #8B5CF6 100%)',
          display: 'flex',
        }}
      />

      {/* Content */}
      <div
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          padding: '40px 56px 36px',
          zIndex: 1,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 32,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: C.gold,
                display: 'flex',
              }}
            />
            <span style={{ fontSize: 16, fontWeight: 800, color: C.gold, letterSpacing: '1.5px' }}>
              ARENA
            </span>
            <span style={{ fontSize: 14, fontWeight: 700, color: C.purpleLight, marginLeft: 8 }}>
              TRADER COMPARISON
            </span>
            <span style={{ fontSize: 14, fontWeight: 700, color: C.dim, marginLeft: 8 }}>
              {seasonId}
            </span>
          </div>
          <span style={{ fontSize: 13, color: C.dimmer }}>arenafi.org</span>
        </div>

        {/* Trader cards */}
        <div
          style={{
            display: 'flex',
            gap: 20,
            flex: 1,
            justifyContent: 'center',
            alignItems: 'stretch',
          }}
        >
          {traders.map((trader, i) => {
            // Ranked in this window but no trading (idle window): the card says
            // so and draws no score or return, as the rank card does.
            const roi = trader.idle ? null : trader.roi
            const score = trader.idle ? null : trader.score
            const roiColor = roi === null ? C.dim : roi >= 0 ? C.success : C.error
            return (
              <div
                key={i}
                style={{
                  width: cardWidth,
                  display: 'flex',
                  flexDirection: 'column',
                  padding: '28px 24px',
                  borderRadius: 16,
                  background: 'rgba(255,255,255,0.03)',
                  border:
                    i === 0 ? '1px solid ' + C.borderGold : '1px solid rgba(255,255,255,0.08)',
                  gap: 20,
                }}
              >
                {/* Name */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span
                    style={{
                      fontSize: traders.length <= 2 ? 24 : 18,
                      fontWeight: 900,
                      color: C.white,
                      letterSpacing: '-0.5px',
                      overflow: 'hidden',
                      display: 'flex',
                    }}
                  >
                    {trader.name.length > 16 ? trader.name.slice(0, 16) + '...' : trader.name}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 600, color: C.dim }}>
                    {trader.source}
                  </span>
                </div>

                {trader.idle && (
                  <span
                    style={{
                      fontSize: traders.length <= 2 ? 24 : 18,
                      fontWeight: 800,
                      color: C.dimmer,
                      display: 'flex',
                    }}
                  >
                    No trading this period
                  </span>
                )}

                {/* Score */}
                {!trader.idle && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: C.goldLight,
                        letterSpacing: '2px',
                        display: 'flex',
                      }}
                    >
                      SCORE
                    </span>
                    <span
                      style={{
                        fontSize: traders.length <= 2 ? 40 : 32,
                        fontWeight: 900,
                        color: C.goldLight,
                        letterSpacing: '-1px',
                        lineHeight: 1,
                        display: 'flex',
                      }}
                    >
                      {score !== null && score > 0 ? formatScoreWhole(score) : '--'}
                    </span>
                  </div>
                )}

                {/* ROI */}
                {!trader.idle && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: C.dimmer,
                        letterSpacing: '2px',
                        display: 'flex',
                      }}
                    >
                      ROI
                    </span>
                    <span
                      style={{
                        fontSize: traders.length <= 2 ? 36 : 28,
                        fontWeight: 900,
                        color: roiColor,
                        letterSpacing: '-1px',
                        lineHeight: 1,
                        display: 'flex',
                      }}
                    >
                      {roi === null ? '--' : formatROI(roi)}
                    </span>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Bottom CTA */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: 20,
            paddingTop: 16,
            borderTop: '1px solid rgba(255,255,255,0.06)',
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600, color: C.dim }}>
            Compare traders at arenafi.org/compare
          </span>
        </div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      headers: publicRankingResponseCacheHeaders(
        'public, s-maxage=300, stale-while-revalidate=3600'
      ),
    }
  )
}
