/**
 * Spotify Wrapped-style rank card OG image
 * GET /api/og/rank?handle=<trader id or nickname>&platform=<source>&window=7d|30d|90d
 *
 * The request names a trader and a window; nothing else in the URL is read.
 * Name, rank, ROI, PnL, win rate and score are the trader's published row in
 * `public_ranked_leaderboard` for that window (lib/data/trader/share-rank.ts,
 * the reader the /share/rank page uses). A trader that does not exist or is
 * not on that board gets a 404 and no image; a failed lookup gets a 503.
 *
 * Edge runtime (Supabase client over fetch).
 * Dimensions: 1200 x 630 (Twitter/X recommended).
 */

import { NULL_DISPLAY, formatROI, formatScoreWhole } from '@/lib/utils/format'
import { formatVerifiedPnl } from '@/lib/utils/pnl-currency'
import { ImageResponse } from 'next/og'
import { NextRequest } from 'next/server'
import { verifyOgVerificationProof } from '@/lib/utils/og-verification-proof'
import { isPublicRankingSourceAllowed } from '@/lib/rankings/publication-policy'
import {
  publicRankingResponseCacheHeaders,
  publicRankingResponseRejectionHeaders,
  redirectToPublicRankingResponseCacheEpoch,
} from '@/lib/rankings/public-response-cache'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { parseShareRankWindow, readPublishedShareRank } from '@/lib/data/trader/share-rank'

export const runtime = 'edge'

// Brand color palette -- dark gradient theme
const C = {
  bgTop: '#0A0A0F',
  bgBottom: '#1A1A2E',
  card: '#12121F',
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

// Platform colors for badges
const PLATFORM_COLORS: Record<string, string> = {
  binance_futures: '#F0B90B',
  binance_spot: '#F0B90B',
  binance_web3: '#F0B90B',
  bybit: '#F7A600',
  bybit_spot: '#F7A600',
  okx: '#FFFFFF',
  okx_futures: '#FFFFFF',
  okx_spot: '#FFFFFF',
  bitget_futures: '#00D4AA',
  bitget_spot: '#00D4AA',
  hyperliquid: '#50E3C2',
  gmx: '#4B8FEE',
  dydx: '#6966FF',
  mexc: '#00B897',
  kucoin: '#24AE8F',
  gateio: '#2354E6',
  htx_futures: '#2E7CF6',
  coinex: '#3FB68B',
}

function formatPlatform(p: string): string {
  const map: Record<string, string> = {
    binance_futures: 'Binance',
    binance_spot: 'Binance Spot',
    binance_web3: 'Binance Web3',
    bybit: 'Bybit',
    bybit_spot: 'Bybit Spot',
    bitget_futures: 'Bitget',
    bitget_spot: 'Bitget Spot',
    okx: 'OKX',
    okx_spot: 'OKX Spot',
    okx_web3: 'OKX Web3',
    okx_futures: 'OKX',
    hyperliquid: 'Hyperliquid',
    gmx: 'GMX',
    dydx: 'dYdX',
    mexc: 'MEXC',
    kucoin: 'KuCoin',
    gateio: 'Gate.io',
    htx_futures: 'HTX',
    weex: 'Weex',
    blofin: 'Blofin',
    coinex: 'CoinEx',
  }
  return map[p] ?? p.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)

  // The request says WHOSE card and WHICH window. `name`, `rank`, `roi`,
  // `score`, `pnl`, `winRate`, `total`, `rankChange`, `board` and `idle` from
  // older links are not read at all.
  const handle = (searchParams.get('handle') || '').slice(0, 300)
  const platform = searchParams.get('platform') || ''
  if (!handle || (platform && !isPublicRankingSourceAllowed(platform))) {
    return new Response('No published rank card for this request', {
      status: 404,
      headers: publicRankingResponseRejectionHeaders(),
    })
  }
  const seasonId = parseShareRankWindow(searchParams.get('window'))
  if (seasonId === null) {
    return new Response('Invalid window: expected 7d, 30d or 90d', {
      status: 400,
      headers: publicRankingResponseRejectionHeaders(),
    })
  }

  const epochRedirect = redirectToPublicRankingResponseCacheEpoch(request)
  if (epochRedirect) return epochRedirect

  const result = await readPublishedShareRank(getSupabaseAdmin(), {
    traderKey: handle,
    platform: platform || undefined,
    window: seasonId,
  })
  if (result.status === 'unavailable') {
    // No answer is not "no such trader": never draw from the URL instead, and
    // do not let a 404 be cached for it. The reader has logged the failure.
    return new Response('Rank card lookup unavailable', {
      status: 503,
      headers: publicRankingResponseRejectionHeaders(),
    })
  }
  if (result.status !== 'found') {
    return new Response('No published rank card for this trader and window', {
      status: 404,
      headers: publicRankingResponseRejectionHeaders(),
    })
  }
  const card = result.card
  const name = card.name
  const source = card.source

  try {
    // Ranked in this window but no trading (idle window): the card says so and
    // draws no score, return or rank.
    const idle = card.idle
    const rank = card.rank ?? 0
    // Rank board (#728): a USDx-board rank restarts at 1, so the card names it.
    const usdxBoard = card.rankBoard === 'usdx'
    // Positive = climbed (same convention as leaderboard_ranks.rank_change).
    const rankChange = card.rankChange ?? 0
    // Verified is a trust claim, not a cosmetic URL option. The server page
    // provides a short-lived proof only after checking an active read-only
    // authorization; unsigned `verified=1` style parameters never render it.
    // The proof must be for the account on this card, as read from the
    // database: a proof minted for another account does not verify.
    const verified = await verifyOgVerificationProof(
      source,
      card.sourceTraderId,
      searchParams.get('verification')
    )
    // No same-seal count of the board is available on this path, so the card
    // shows no "/ N traders" and no "Top X%".
    const roi = card.roi ?? NaN
    const winRate = card.winRate ?? NaN
    const score = card.score ?? NaN
    const pnl = card.pnl ?? NaN

    const roiValid = !isNaN(roi)
    const winRateValid = !isNaN(winRate)
    const scoreValid = !isNaN(score)
    // #802: a PnL is drawn only with a recognised settlement currency
    // ("+82.2K USDT"); without one the tile is omitted, never labelled "$".
    const pnlStr = formatVerifiedPnl(pnl, card.pnlCurrency)
    const pnlValid = pnlStr !== NULL_DISPLAY
    const rankValid = !idle && rank > 0
    const rankChangeValid = !idle && rankChange !== 0
    const rankChangeUp = rankChange > 0
    const roiColor = roiValid && roi >= 0 ? C.success : C.error
    const roiStr = roiValid ? formatROI(roi) : '--'
    const platformLabel = formatPlatform(source)
    const windowLabel = card.window
    const platformColor = PLATFORM_COLORS[source] || C.purpleLight

    const rankDisplay = rankValid
      ? rank <= 9999
        ? String(rank)
        : (rank / 1000).toFixed(0) + 'K'
      : '--'

    return new ImageResponse(
      <div
        style={{
          width: 1200,
          height: 630,
          display: 'flex',
          flexDirection: 'column',
          background: 'linear-gradient(180deg, #0A0A0F 0%, #1A1A2E 100%)',
          fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Background gradient blobs */}
        <div
          style={{
            position: 'absolute',
            top: -120,
            left: -80,
            width: 480,
            height: 480,
            background: 'radial-gradient(circle, rgba(139,92,246,0.18) 0%, transparent 70%)',
            display: 'flex',
          }}
        />
        <div
          style={{
            position: 'absolute',
            bottom: -100,
            right: -60,
            width: 400,
            height: 400,
            background: 'radial-gradient(circle, rgba(212,175,55,0.12) 0%, transparent 70%)',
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

        {/* Main content */}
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
          {/* Top row: Logo + Arena branding */}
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
              <span
                style={{ fontSize: 16, fontWeight: 800, color: C.gold, letterSpacing: '1.5px' }}
              >
                ARENA
              </span>
              <span style={{ fontSize: 13, color: C.dimmer, marginLeft: 4 }}>arenafi.org</span>
            </div>
            {/* Window badge */}
            <div
              style={{
                display: 'flex',
                padding: '6px 16px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.12)',
              }}
            >
              <span style={{ fontSize: 14, fontWeight: 700, color: C.dim, letterSpacing: '1px' }}>
                {windowLabel}
              </span>
            </div>
          </div>

          {/* Center: Trader name + platform */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 28 }}>
            <div
              style={{
                fontSize: name.length > 18 ? 32 : 40,
                fontWeight: 900,
                color: C.white,
                letterSpacing: '-0.5px',
                display: 'flex',
              }}
            >
              {name.length > 24 ? name.slice(0, 24) + '...' : name}
            </div>
            {platformLabel && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 14px',
                  borderRadius: 6,
                  background: platformColor + '15',
                  border: '1px solid ' + platformColor + '30',
                  alignSelf: 'flex-start',
                }}
              >
                <div
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: platformColor,
                    display: 'flex',
                  }}
                />
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    color: platformColor,
                    letterSpacing: '0.5px',
                  }}
                >
                  {platformLabel}
                </span>
              </div>
            )}
          </div>

          {/* Data cards row */}
          <div style={{ display: 'flex', gap: 16, flex: 1, alignItems: 'stretch' }}>
            {idle && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  flex: 2.4,
                  padding: '20px 24px',
                  borderRadius: 16,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.10)',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 36,
                    fontWeight: 800,
                    color: C.dimmer,
                    letterSpacing: '-1px',
                    lineHeight: 1.1,
                    display: 'flex',
                  }}
                >
                  No trading this period
                </span>
              </div>
            )}
            {/* Arena Score - most prominent, gold accent */}
            {!idle && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 1.2,
                  padding: '20px 24px',
                  borderRadius: 16,
                  background: C.goldDim,
                  border: '1px solid ' + C.borderGold,
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: C.goldLight,
                    letterSpacing: '2px',
                    display: 'flex',
                  }}
                >
                  ARENA SCORE
                </span>
                <span
                  style={{
                    fontSize: 52,
                    fontWeight: 900,
                    color: C.goldLight,
                    letterSpacing: '-2px',
                    lineHeight: 1,
                    display: 'flex',
                  }}
                >
                  {scoreValid ? formatScoreWhole(score) : '--'}
                </span>
              </div>
            )}

            {/* ROI */}
            {!idle && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 1.2,
                  padding: '20px 24px',
                  borderRadius: 16,
                  background:
                    roiValid && roi >= 0 ? 'rgba(47,229,125,0.07)' : 'rgba(255,85,85,0.07)',
                  border:
                    roiValid && roi >= 0
                      ? '1px solid rgba(47,229,125,0.25)'
                      : '1px solid rgba(255,85,85,0.25)',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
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
                    fontSize: 48,
                    fontWeight: 900,
                    color: roiColor,
                    letterSpacing: '-2px',
                    lineHeight: 1,
                    display: 'flex',
                  }}
                >
                  {roiStr}
                </span>
              </div>
            )}

            {/* PnL — only render when passed. No caller supplied pnl, so this tile
                was ALWAYS a dead "PNL --"; conditional render + flex lets the
                remaining tiles fill instead of showing a blank. */}
            {pnlValid && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 1,
                  padding: '20px 24px',
                  borderRadius: 16,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: C.dimmer,
                    letterSpacing: '2px',
                    display: 'flex',
                  }}
                >
                  PNL
                </span>
                <span
                  style={{
                    fontSize: 36,
                    fontWeight: 900,
                    color: pnl >= 0 ? C.success : C.error,
                    letterSpacing: '-1px',
                    lineHeight: 1,
                    display: 'flex',
                  }}
                >
                  {pnlStr}
                </span>
              </div>
            )}

            {/* Win Rate — only when passed (trader-detail shares omit it → blank). */}
            {winRateValid && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 0.8,
                  padding: '20px 24px',
                  borderRadius: 16,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: C.dimmer,
                    letterSpacing: '2px',
                    display: 'flex',
                  }}
                >
                  WIN RATE
                </span>
                <span
                  style={{
                    fontSize: 36,
                    fontWeight: 900,
                    color: C.offWhite,
                    letterSpacing: '-1px',
                    lineHeight: 1,
                    display: 'flex',
                  }}
                >
                  {winRate.toFixed(0) + '%'}
                </span>
              </div>
            )}
          </div>

          {/* Bottom row: Rank + CTA */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginTop: 24,
              paddingTop: 20,
              borderTop: '1px solid rgba(255,255,255,0.06)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              {/* Rank */}
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span
                  style={{ fontSize: 13, fontWeight: 600, color: C.dimmer, letterSpacing: '1px' }}
                >
                  {usdxBoard ? 'RANKED · USDx BOARD' : 'RANKED'}
                </span>
                <span
                  style={{ fontSize: 28, fontWeight: 900, color: C.white, letterSpacing: '-1px' }}
                >
                  {rankDisplay}
                </span>
              </div>
              {rankChangeValid && (
                <div
                  style={{
                    display: 'flex',
                    padding: '4px 12px',
                    borderRadius: 999,
                    background: rankChangeUp ? 'rgba(47,229,125,0.12)' : 'rgba(255,85,85,0.12)',
                    border: `1px solid ${rankChangeUp ? 'rgba(47,229,125,0.35)' : 'rgba(255,85,85,0.35)'}`,
                  }}
                >
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 800,
                      color: rankChangeUp ? C.success : C.error,
                      letterSpacing: '0.3px',
                    }}
                  >
                    {rankChangeUp ? '▲' : '▼'} {Math.abs(rankChange)} places
                  </span>
                </div>
              )}
              {verified && (
                <div
                  style={{
                    display: 'flex',
                    padding: '4px 12px',
                    borderRadius: 999,
                    background: 'rgba(47,229,125,0.12)',
                    border: '1px solid rgba(47,229,125,0.35)',
                  }}
                >
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 800,
                      color: C.success,
                      letterSpacing: '0.3px',
                    }}
                  >
                    ✓ VERIFIED DATA
                  </span>
                </div>
              )}
            </div>
            <span style={{ fontSize: 14, fontWeight: 600, color: C.dim }}>
              Check your rank at arenafi.org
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
  } catch (error) {
    // A render throw would otherwise return a raw 500 = broken social preview.
    // Return a minimal fallback card instead (mirrors og/trader). The name is
    // the published one read above, never a URL parameter.
    console.error('[OG Rank] Error:', error) // edge runtime — console, not node logger
    const fallbackName = name.slice(0, 24)
    try {
      return new ImageResponse(
        <div
          style={{
            width: 1200,
            height: 630,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'linear-gradient(135deg, #0A0A0F 0%, #1A1A2E 50%, #0A0A0F 100%)',
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
        >
          <span style={{ fontSize: 40, fontWeight: 900, color: C.white, marginBottom: 12 }}>
            {fallbackName}
          </span>
          <span style={{ fontSize: 18, color: C.gold, fontWeight: 700, letterSpacing: '1.5px' }}>
            ARENA — Crypto Trader Rankings
          </span>
          <span style={{ fontSize: 14, color: C.dim, marginTop: 8 }}>arenafi.org</span>
        </div>,
        {
          width: 1200,
          height: 630,
          headers: publicRankingResponseCacheHeaders(
            'public, s-maxage=60, stale-while-revalidate=300'
          ),
        }
      )
    } catch {
      return new Response('Failed to generate image', {
        status: 500,
        headers: publicRankingResponseRejectionHeaders(),
      })
    }
  }
}
