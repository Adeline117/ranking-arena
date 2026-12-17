'use client'

import { useCallback } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { STALE_STATIC } from '@/lib/hooks/cache-presets'
import { getScoreColor } from '@/lib/utils/score-colors'
import { formatROI, formatScoreWhole } from '@/lib/utils/format'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import SidebarCard from './SidebarCard'
import { TraderAvatar } from '@/app/components/ranking/shared/TraderDisplay'
import { traderProfilePath } from '@/lib/seo/trader-url'

type Trader = {
  source: string
  source_trader_id: string
  handle: string | null
  avatar_url: string | null
  avatar_url_mirror?: string | null
  roi: number | null
  arena_score: number | null
  rank: number
}

// Theme-aware medal colours for the rank NUMBER. The fixed hex medals read
// 1.27–2.86:1 on the light sidebar; these variables are darkened there (#1274).
const RANK_COLORS = [
  'var(--color-rank-gold-text)',
  'var(--color-rank-silver-text)',
  'var(--color-rank-bronze-text)',
] as const

const _PLATFORM_LABELS: Record<string, string> = {
  binance: 'Binance',
  okx: 'OKX',
  bitget: 'Bitget',
  bybit: 'Bybit',
}

const fetcher = async (url: string) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

export default function TopTraders() {
  const { t } = useLanguage()

  const { data, error, isLoading, refetch } = useQuery<{ traders: Trader[] }>({
    queryKey: ['sidebar-top-traders'],
    queryFn: () => fetcher('/api/sidebar/top-traders'),
    refetchOnWindowFocus: false,
    staleTime: STALE_STATIC,
    refetchInterval: 600000,
    retry: 2,
  })
  const mutate = () => refetch()

  const traders = data?.traders || []
  const loading = isLoading

  const handleMouseEnter = useCallback((e: React.MouseEvent<HTMLAnchorElement>) => {
    e.currentTarget.style.background = tokens.colors.bg.tertiary
  }, [])
  const handleMouseLeave = useCallback((e: React.MouseEvent<HTMLAnchorElement>) => {
    e.currentTarget.style.background = 'transparent'
  }, [])

  return (
    <SidebarCard title={t('sidebarTopTraders')}>
      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[2] }}>
          {[1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="skeleton"
              style={{ height: tokens.spacing[12], borderRadius: tokens.radius.md }}
            />
          ))}
        </div>
      ) : error ? (
        <div
          style={{
            padding: `${tokens.spacing[3]} 0`,
            textAlign: 'center',
            color: tokens.colors.text.tertiary,
            fontSize: tokens.typography.fontSize.sm,
          }}
        >
          <div>{t('sidebarLoadFailed')}</div>
          <button
            onClick={() => mutate()}
            style={{
              marginTop: tokens.spacing[1.5],
              padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
              borderRadius: tokens.radius.sm,
              border: `1px solid ${tokens.colors.border.primary}`,
              background: 'transparent',
              color: tokens.colors.text.secondary,
              fontSize: tokens.typography.fontSize.xs,
              cursor: 'pointer',
            }}
          >
            {t('retry')}
          </button>
        </div>
      ) : traders.length === 0 ? (
        <div
          style={{
            padding: `${tokens.spacing[3]} 0`,
            textAlign: 'center',
            color: tokens.colors.text.tertiary,
            fontSize: tokens.typography.fontSize.sm,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: tokens.spacing[2],
          }}
        >
          {/* Empty top-traders = a soft fetch failure. Offer a real retry rather
              than the old "try refreshing later" copy (which offloads to the user). */}
          <span>{t('noData')}</span>
          <button
            onClick={() => refetch()}
            className="tap-target"
            style={{
              padding: '6px 16px',
              borderRadius: 6,
              border: '1px solid var(--color-border-primary)',
              background: 'transparent',
              color: 'var(--color-accent-primary)',
              fontSize: tokens.typography.fontSize.sm,
              cursor: 'pointer',
            }}
          >
            {t('retry')}
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          {traders.map((trader) => {
            const isAddress = (s: string) => /^0x[0-9a-fA-F]{10,}$/.test(s)
            const isLongNumeric = (s: string) => /^\d{7,}$/.test(s)
            const formatAddr = (s: string) => `${s.slice(0, 6)}...${s.slice(-4)}`
            const formatId = (s: string) =>
              isAddress(s) ? formatAddr(s) : isLongNumeric(s) ? `Trader ${s.slice(-6)}` : s
            const displayName =
              trader.handle && !isAddress(trader.handle) && !isLongNumeric(trader.handle)
                ? trader.handle
                : trader.handle
                  ? formatId(trader.handle)
                  : formatId(trader.source_trader_id)
            const _roiStr = trader.roi != null ? formatROI(trader.roi) : null
            return (
              <Link
                prefetch={true}
                key={`${trader.source}-${trader.source_trader_id}`}
                href={traderProfilePath(trader.source_trader_id, trader.source)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: tokens.spacing[2],
                  padding: `${tokens.spacing[1.5]} ${tokens.spacing[1]}`,
                  textDecoration: 'none',
                  borderRadius: tokens.radius.sm,
                  transition: `background ${tokens.transition.fast}`,
                }}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
              >
                {/* Rank */}
                <span
                  style={{
                    fontSize: tokens.typography.fontSize.sm,
                    fontWeight: tokens.typography.fontWeight.extrabold,
                    minWidth: 28,
                    textAlign: 'right',
                    color:
                      trader.rank <= 3 ? RANK_COLORS[trader.rank - 1] : tokens.colors.text.tertiary,
                    flexShrink: 0,
                  }}
                >
                  #{trader.rank}
                </span>

                {/* Avatar */}
                {/* Same avatar component as the homepage leaderboard, so the same
                    trader never shows a different picture here. */}
                <TraderAvatar
                  traderId={trader.source_trader_id}
                  displayName={displayName}
                  avatarUrl={trader.avatar_url}
                  avatarMirrorUrl={trader.avatar_url_mirror}
                  rank={trader.rank}
                  size={32}
                />

                {/* Name only (no platform) */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: tokens.typography.fontSize.xs,
                      fontWeight: tokens.typography.fontWeight.semibold,
                      color: tokens.colors.text.primary,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      lineHeight: tokens.typography.lineHeight.tight,
                    }}
                  >
                    {displayName}
                  </div>
                </div>

                {/* Arena Score only — clean and readable */}
                {trader.arena_score != null && (
                  <span
                    style={{
                      fontSize: tokens.typography.fontSize.sm,
                      fontWeight: tokens.typography.fontWeight.bold,
                      color: getScoreColor(trader.arena_score!),
                      lineHeight: tokens.typography.lineHeight.tight,
                      flexShrink: 0,
                      minWidth: 28,
                      textAlign: 'right',
                      ...(trader.arena_score >= 90
                        ? { textShadow: '0 0 8px var(--color-accent-primary-60)' }
                        : {}),
                    }}
                  >
                    {formatScoreWhole(trader.arena_score)}
                  </span>
                )}
              </Link>
            )
          })}
        </div>
      )}
    </SidebarCard>
  )
}
