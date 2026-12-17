/**
 * OG Image for exchange ranking pages
 * GET /api/og/exchange?exchange=binance_futures
 *
 * Generates a 1200x630 social card showing exchange name, top 3 traders,
 * total trader count, and Arena branding.
 * Edge runtime compatible.
 */

import { formatROI, formatScoreWhole } from '@/lib/utils/format'
import { ImageResponse } from 'next/og'
import { NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import logger from '@/lib/logger'
import { BASE_URL } from '@/lib/constants/urls'
import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import {
  publicRankingResponseCacheHeaders,
  publicRankingResponseRejectionHeaders,
  redirectToPublicRankingResponseCacheEpoch,
} from '@/lib/rankings/public-response-cache'
import { rankBoardOfRow, type RankBoard } from '@/lib/rankings/rank-board'
import { publicCountCohort } from '@/lib/rankings/public-cohort'
import { formatDisplayName } from '@/app/components/ranking/utils'

export const runtime = 'nodejs' // requires Node.js for getSupabaseAdmin()

const C = {
  bgTop: '#0A0A0F',
  bgMid: '#1a1525',
  purple: '#8B5CF6',
  purpleLight: '#A78BFA',
  gold: '#D4AF37',
  goldLight: '#F0D060',
  goldDim: 'rgba(212,175,55,0.15)',
  white: '#FFFFFF',
  dim: 'rgba(255,255,255,0.50)',
  dimmer: 'rgba(255,255,255,0.28)',
  success: '#2FE57D',
  error: '#FF5555',
  borderGold: 'rgba(212,175,55,0.35)',
}

const PLATFORM_COLORS: Record<string, string> = {
  binance_futures: '#F0B90B',
  binance_spot: '#F0B90B',
  binance_web3: '#F0B90B',
  bybit: '#F7A600',
  bybit_spot: '#F7A600',
  okx_futures: '#FFFFFF',
  okx_spot: '#FFFFFF',
  okx_web3: '#FFFFFF',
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
  drift: '#E040FB',
  bitunix: '#3B82F6',
  btcc: '#FF6B35',
  bitfinex: '#A7E92F',
  etoro: '#69C53E',
  blofin: '#00D4FF',
  phemex: '#D4FF00',
  jupiter_perps: '#C7F284',
  aevo: '#FF7A45',
}

const PLATFORM_NAMES: Record<string, string> = {
  binance_futures: 'Binance',
  binance_spot: 'Binance Spot',
  binance_web3: 'Binance Web3',
  bybit: 'Bybit',
  bybit_spot: 'Bybit Spot',
  bitget_futures: 'Bitget',
  bitget_spot: 'Bitget Spot',
  okx_futures: 'OKX',
  okx_spot: 'OKX Spot',
  okx_web3: 'OKX Web3',
  hyperliquid: 'Hyperliquid',
  gmx: 'GMX',
  dydx: 'dYdX',
  mexc: 'MEXC',
  kucoin: 'KuCoin',
  gateio: 'Gate.io',
  htx_futures: 'HTX',
  coinex: 'CoinEx',
  drift: 'Drift',
  bitunix: 'Bitunix',
  btcc: 'BTCC',
  bitfinex: 'Bitfinex',
  etoro: 'eToro',
  blofin: 'BloFin',
  phemex: 'Phemex',
  weex: 'WEEX',
  bingx: 'BingX',
  xt: 'XT.COM',
  jupiter_perps: 'Jupiter Perps',
  aevo: 'Aevo',
  web3_bot: 'Web3 Bot',
  kwenta: 'Kwenta',
}

const OG_TRADER_CARD_LIMIT = 3
const PUBLIC_RANKED_OG_COLUMNS =
  'source,source_trader_id,handle,avatar_url,roi,pnl,win_rate,max_drawdown,arena_score,rank,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,rank_board'

interface TopTrader {
  source_trader_id: string
  handle: string | null
  avatar_url: string | null
  roi: number | null
  arena_score: number | null
  rank: number
  /** Rank board of `rank` (#728): a USDx rank restarts at 1. */
  rankBoard: RankBoard
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function hasPositivePublishedRank(row: unknown, exchange: string): row is Record<string, unknown> {
  return (
    isRecord(row) &&
    row.source === exchange &&
    typeof row.rank === 'number' &&
    Number.isSafeInteger(row.rank) &&
    row.rank > 0
  )
}

function exactCountOrUnknown(
  result: { count: number | null; error: unknown },
  minimumVisibleRows: number
): number | null {
  const count = result.count
  if (
    result.error ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count < minimumVisibleRows
  ) {
    return null
  }
  return count
}

type OgSeason = '90D' | '30D' | '7D'
type OgBoard = { traders: TopTrader[]; total: number | null; season: OgSeason; confirmed: boolean }

// #1420: like the exchange page (#1388), show the first window with published
// traders (90D, else 30D, else 7D); kucoin has only a 30D board and the card
// read "0 ranked traders". An errored or unverified read stops the walk and
// renders the neutral card.
async function fetchExchangeData(exchange: string): Promise<OgBoard> {
  const publicCohort = getSupabaseAdmin()
  let first: OgBoard | null = null
  for (const season of ['90D', '30D', '7D'] as const) {
    const board = await fetchExchangeSeason(publicCohort, exchange, season)
    if (board.traders.length > 0 || !board.confirmed) return board
    first ??= board
  }
  return first as OgBoard
}

async function fetchExchangeSeason(
  publicCohort: ReturnType<typeof getSupabaseAdmin>,
  exchange: string,
  season: OgSeason
): Promise<OgBoard> {
  // The card's total and its top traders are traders with performance in the
  // period: idle-window rows (no ROI and no PnL) are in neither query, as on
  // the exchange page this image belongs to.
  const [topResult, countResult] = await Promise.all([
    publicCountCohort(
      publicCohort
        .from('public_ranked_leaderboard')
        .select(PUBLIC_RANKED_OG_COLUMNS)
        .eq('source', exchange)
        .eq('season_id', season)
    )
      .order('rank', { ascending: true, nullsFirst: false })
      .order('arena_score', { ascending: false, nullsFirst: false })
      .limit(OG_TRADER_CARD_LIMIT),
    publicCountCohort(
      publicCohort
        .from('public_ranked_leaderboard')
        .select('*', { count: 'exact', head: true })
        .eq('source', exchange)
        .eq('season_id', season)
    ),
  ])

  if (topResult.error) {
    logger.error('[OG Exchange] Error fetching public top traders:', topResult.error)
  }
  if (countResult.error) {
    logger.error('[OG Exchange] Error fetching exact public count:', countResult.error)
  }

  const rawTopTraders = Array.isArray(topResult.data) ? topResult.data : []
  const sanitized = sanitizePublicRankingPayload(
    { traders: rawTopTraders, period: season },
    { expectedPeriod: season }
  ) as { traders?: unknown[] }
  const safeTopTraders = Array.isArray(sanitized.traders)
    ? sanitized.traders.filter((row) => hasPositivePublishedRank(row, exchange))
    : ([] as Record<string, unknown>[])

  // A row failing this check means the view/proxy contract is no longer
  // trustworthy. Render a neutral card instead of filling the three slots
  // from a potentially shifted or partial ranking page.
  if (topResult.error || safeTopTraders.length !== rawTopTraders.length) {
    return { traders: [], total: null, season, confirmed: false }
  }

  const traders: TopTrader[] = safeTopTraders.slice(0, OG_TRADER_CARD_LIMIT).map((t) => ({
    source_trader_id: stringOrNull(t.source_trader_id) ?? '',
    handle: stringOrNull(t.handle),
    avatar_url: stringOrNull(t.avatar_url),
    roi: finiteOrNull(t.roi),
    arena_score: finiteOrNull(t.arena_score),
    rank: Number(t.rank),
    rankBoard: rankBoardOfRow(t),
  }))

  return {
    traders,
    total: exactCountOrUnknown(countResult, traders.length),
    season,
    // A failed count leaves an empty top list unconfirmed: stop the walk there.
    confirmed: !countResult.error,
  }
}

const MEDAL_COLORS = ['#FFD700', '#C0C0C0', '#CD7F32']

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const exchange = searchParams.get('exchange')

    if (!exchange) {
      return new Response('Missing exchange parameter', { status: 400 })
    }
    if (!isPublicRankingSourceAllowed(exchange)) {
      return new Response('Unknown or unavailable ranking source', {
        status: 404,
        headers: publicRankingResponseRejectionHeaders(),
      })
    }

    const epochRedirect = redirectToPublicRankingResponseCacheEpoch(request)
    if (epochRedirect) return epochRedirect

    const displayName =
      PLATFORM_NAMES[exchange] ||
      exchange.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    const platformColor = PLATFORM_COLORS[exchange] || C.purpleLight

    const { traders, total, season } = await fetchExchangeData(exchange)
    // One source = one rank board; a USDx board is named and gets no medals
    // (its rank 1 is not the dollar board's rank 1).
    const usdxBoard = traders.some((trader) => trader.rankBoard === 'usdx')

    // V1 permits only already-inline avatar data in OG output. Remote values
    // are omitted rather than triggering a self-request or upstream fetch.
    const avatarDataUrls = traders.map((trader) =>
      trader.avatar_url?.startsWith('data:') ? trader.avatar_url : null
    )

    return new ImageResponse(
      <div
        style={{
          width: 1200,
          height: 630,
          display: 'flex',
          flexDirection: 'column',
          background: `linear-gradient(135deg, ${C.bgTop} 0%, ${C.bgMid} 50%, ${C.bgTop} 100%)`,
          fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: -150,
            right: -100,
            width: 600,
            height: 600,
            background: `radial-gradient(circle, ${platformColor}15 0%, transparent 70%)`,
            display: 'flex',
          }}
        />
        <div
          style={{
            position: 'absolute',
            bottom: -120,
            left: -80,
            width: 500,
            height: 500,
            background: 'radial-gradient(circle, rgba(139,92,246,0.12) 0%, transparent 70%)',
            display: 'flex',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 4,
            background: `linear-gradient(90deg, ${platformColor} 0%, ${C.purple} 50%, ${platformColor} 100%)`,
            display: 'flex',
          }}
        />

        <div
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            padding: '44px 60px 36px',
            zIndex: 1,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 28,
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
                {usdxBoard ? `${season} RANKINGS · USDx BOARD` : `${season} RANKINGS`}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 32 }}>
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 16,
                background: platformColor + '20',
                border: `2px solid ${platformColor}50`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <span style={{ fontSize: 24, fontWeight: 900, color: platformColor }}>
                {displayName.charAt(0)}
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span
                style={{ fontSize: 42, fontWeight: 900, color: C.white, letterSpacing: '-1px' }}
              >
                {displayName} Rankings
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <span style={{ fontSize: 16, color: C.dim }}>
                  {total === null
                    ? 'Ranked trader count unavailable'
                    : `${total.toLocaleString('en-US')} ranked traders`}
                </span>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 10px',
                    borderRadius: 6,
                    background: platformColor + '18',
                    border: '1px solid ' + platformColor + '35',
                  }}
                >
                  <div
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: 999,
                      background: platformColor,
                      display: 'flex',
                    }}
                  />
                  <span style={{ fontSize: 12, fontWeight: 700, color: platformColor }}>
                    {displayName}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {traders.length > 0 ? (
            <div style={{ display: 'flex', gap: 16, flex: 1, alignItems: 'stretch' }}>
              {traders.map((trader, i) => {
                // #1443: the card is this exchange's board, so its badge is the
                // place on that board, as on the exchange page (#694); the stored
                // `rank` is the cross-exchange rank and read as "#3798" here.
                const boardRank = i + 1
                const isMedalRank = !usdxBoard && boardRank <= MEDAL_COLORS.length
                const rankColor = isMedalRank ? (MEDAL_COLORS[boardRank - 1] ?? C.dim) : C.dim
                const roiColor = trader.roi != null && trader.roi >= 0 ? C.success : C.error
                const roiStr = trader.roi != null ? formatROI(trader.roi) : '--'
                // Same name the exchange page shows: no raw masked e-mail.
                const traderName = formatDisplayName(
                  trader.handle?.trim() || trader.source_trader_id,
                  exchange,
                  trader.source_trader_id
                )
                // Only an already-inline source can be present at index i.
                const avatarSrc = avatarDataUrls[i] ?? null

                return (
                  <div
                    key={trader.source_trader_id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      flex: 1,
                      padding: '24px 24px',
                      borderRadius: 16,
                      gap: 16,
                      background:
                        isMedalRank && boardRank === 1
                          ? 'rgba(212,175,55,0.08)'
                          : 'rgba(255,255,255,0.03)',
                      border:
                        isMedalRank && boardRank === 1
                          ? '1px solid rgba(212,175,55,0.25)'
                          : '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      {/* #1310: a pill that grows with the number; "#n" form. */}
                      <div
                        style={{
                          minWidth: 32,
                          height: 32,
                          padding: '0 8px',
                          borderRadius: 999,
                          background: isMedalRank ? `${rankColor}25` : 'rgba(255,255,255,0.06)',
                          border: `2px solid ${rankColor}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <span style={{ fontSize: 14, fontWeight: 900, color: rankColor }}>
                          {`#${boardRank}`}
                        </span>
                      </div>
                      {avatarSrc ? (
                        <img
                          src={avatarSrc}
                          alt=""
                          width={40}
                          height={40}
                          style={{ borderRadius: '50%', objectFit: 'cover' }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 40,
                            height: 40,
                            borderRadius: '50%',
                            background: `linear-gradient(135deg, ${C.purple}, #6366f1)`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 16,
                            fontWeight: 800,
                            color: '#fff',
                          }}
                        >
                          {traderName.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <span
                        style={{
                          fontSize: 16,
                          fontWeight: 800,
                          color: C.white,
                          overflow: 'hidden',
                        }}
                      >
                        {traderName.length > 14 ? traderName.slice(0, 14) + '...' : traderName}
                      </span>
                    </div>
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
                        ARENA SCORE
                      </span>
                      <span
                        style={{
                          fontSize: 36,
                          fontWeight: 900,
                          color: C.goldLight,
                          letterSpacing: '-1px',
                          lineHeight: 1,
                          display: 'flex',
                        }}
                      >
                        {trader.arena_score != null ? formatScoreWhole(trader.arena_score) : '--'}
                      </span>
                    </div>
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
                          fontSize: 28,
                          fontWeight: 900,
                          color: roiColor,
                          letterSpacing: '-1px',
                          lineHeight: 1,
                          display: 'flex',
                        }}
                      >
                        {roiStr}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div
              style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center' }}
            >
              <span style={{ fontSize: 24, color: C.dim }}>Rankings coming soon</span>
            </div>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginTop: 20,
              paddingTop: 16,
              borderTop: '1px solid rgba(255,255,255,0.06)',
            }}
          >
            <span style={{ fontSize: 14, color: C.dim }}>
              Crypto Trader Rankings across live public exchange leaderboards
            </span>
            <span style={{ fontSize: 14, fontWeight: 600, color: C.dim }}>
              View full rankings at arenafi.org
            </span>
          </div>
        </div>
      </div>,
      {
        width: 1200,
        height: 630,
        headers: publicRankingResponseCacheHeaders(
          'public, s-maxage=3600, stale-while-revalidate=86400'
        ),
      }
    )
  } catch (e) {
    logger.error('[OG Exchange] Error:', e)
    // Never 500 an OG endpoint — a broken social preview (no card on Twitter/
    // Discord) is worse than a generic one. Redirect to the static site image
    // (same pattern as og/trader / og/rank fallbacks).
    return new Response(null, {
      status: 302,
      headers: {
        ...publicRankingResponseRejectionHeaders(),
        Location: `${BASE_URL}/og-image.png`,
      },
    })
  }
}
