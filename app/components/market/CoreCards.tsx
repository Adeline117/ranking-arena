'use client'

import { useEffect, useState, useMemo, memo } from 'react'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import CryptoIcon from '@/app/components/common/CryptoIcon'
import ErrorState from '@/app/components/ui/ErrorState'
import Link from 'next/link'
import { formatTokenPrice } from '@/lib/utils/format'
import { selectTopMovers, type MoverRow } from '@/lib/utils/market-movers'
import type { SpotCoin } from '@/lib/hooks/useMarketSpot'

interface CoinRow {
  symbol: string
  price: string
  changePct: string
  direction: 'up' | 'down'
  // Optional coingecko icon URL (from spot data). Preferred over CryptoIcon's
  // CoinCap CDN fallback, which browsers block via ORB (repeated console errors).
  image?: string
}

function CardWrapper({
  title,
  linkText,
  linkHref,
  accentColor,
  children,
}: {
  title: string
  linkText?: string
  linkHref?: string
  accentColor?: string
  children: React.ReactNode
}) {
  return (
    <div
      style={{
        flex: '1 1 0',
        minWidth: 0,
        minHeight: 220,
        padding: 0,
        background: tokens.glass.bg.medium,
        backdropFilter: tokens.glass.blur.lg,
        borderRadius: tokens.radius.xl,
        border: tokens.glass.border.light,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        transition: `all ${tokens.transition.base}`,
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 2,
          background: accentColor || tokens.gradient.purple,
          opacity: 0.6,
        }}
      />
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: `${tokens.spacing[4]} ${tokens.spacing[5]} ${tokens.spacing[3]}`,
        }}
      >
        <span
          style={{
            fontSize: tokens.typography.fontSize.base,
            fontWeight: tokens.typography.fontWeight.bold,
            color: tokens.colors.text.primary,
            letterSpacing: '0.3px',
          }}
        >
          {title}
        </span>
        {linkText && linkHref && (
          <Link
            href={linkHref}
            style={{
              fontSize: tokens.typography.fontSize.xs,
              color: tokens.colors.accent.primary,
              textDecoration: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
              borderRadius: tokens.radius.sm,
              transition: `all ${tokens.transition.fast}`,
            }}
          >
            {linkText}
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 18l6-6-6-6" />
            </svg>
          </Link>
        )}
      </div>
      <div
        style={{
          flex: 1,
          overflow: 'hidden',
          padding: `0 ${tokens.spacing[5]} ${tokens.spacing[4]}`,
        }}
      >
        {children}
      </div>
    </div>
  )
}

function CoinItem({
  symbol,
  price,
  changePct,
  isGainer,
  index,
  image,
}: {
  symbol: string
  price: string
  changePct: string
  isGainer: boolean
  index: number
  image?: string
}) {
  const sym = symbol
  // Prefer the coingecko icon URL (from spot data) — CryptoIcon's CoinCap CDN
  // fallback is ORB-blocked by browsers and spams the console on failure.
  const [imageFailed, setImageFailed] = useState(false)
  const color = isGainer ? tokens.colors.accent.success : tokens.colors.accent.error
  const bgGradient = isGainer
    ? 'linear-gradient(90deg, var(--color-accent-success-05) 0%, transparent 100%)'
    : 'linear-gradient(90deg, var(--color-accent-error-04) 0%, transparent 100%)'
  const formattedPrice = (() => {
    const num = parseFloat(price.replace(/[$,]/g, ''))
    if (isNaN(num)) return price
    return formatTokenPrice(num)
  })()
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
        borderRadius: tokens.radius.md,
        background: index % 2 === 0 ? bgGradient : 'transparent',
        transition: `background ${tokens.transition.fast}`,
        minHeight: 40,
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span
          style={{
            width: 20,
            height: 20,
            borderRadius: tokens.radius.sm,
            background: tokens.colors.bg.tertiary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            // eslint-disable-next-line no-restricted-syntax -- off-scale by design
            fontSize: 10,
            fontWeight: tokens.typography.fontWeight.bold,
            color: tokens.colors.text.tertiary,
            flexShrink: 0,
          }}
        >
          {index + 1}
        </span>
        {image && !imageFailed ? (
          <img
            src={image}
            alt={sym}
            width={20}
            height={20}
            loading="lazy"
            onError={() => setImageFailed(true)}
            style={{ borderRadius: '50%', flexShrink: 0 }}
          />
        ) : (
          <CryptoIcon symbol={sym} size={20} />
        )}
        <span
          style={{
            fontWeight: tokens.typography.fontWeight.semibold,
            color: tokens.colors.text.primary,
            fontSize: tokens.typography.fontSize.sm,
          }}
        >
          {sym}
        </span>
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
        <span
          style={
            {
              color: tokens.colors.text.secondary,
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: tokens.typography.fontSize.sm,
              fontVariantNumeric: 'tabular-nums',
              minWidth: 80,
              textAlign: 'right',
            } as React.CSSProperties
          }
        >
          {formattedPrice}
        </span>
        <span
          style={
            {
              color,
              fontWeight: tokens.typography.fontWeight.bold,
              fontSize: tokens.typography.fontSize.sm,
              minWidth: 72,
              textAlign: 'right',
              padding: `3px ${tokens.spacing[2]}`,
              borderRadius: tokens.radius.sm,
              background: isGainer
                ? 'var(--color-accent-success-10)'
                : 'var(--color-accent-error-10)',
              fontFamily: 'var(--font-mono, monospace)',
              fontVariantNumeric: 'tabular-nums',
              lineHeight: 1.4,
            } as React.CSSProperties
          }
        >
          {changePct}
        </span>
      </span>
    </div>
  )
}

const JUST_NOW_SECONDS = 10
const JUST_NOW = 'just-now'

function useTimeSince(timestamp: number | null, t: (key: string) => string): string {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!timestamp) return
    const id = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setNow(Date.now())
    }, 30_000)
    return () => clearInterval(id)
  }, [timestamp])
  if (!timestamp) return ''
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  // i18n:zh 界面曾拼英文 "0s ago" 在 zh label 后。用本地化模板 {n}s/m ago。
  // 刚检查过(不足 10 秒)时由调用方显示整句「刚刚」,不显示「0秒前」(#875)。
  if (seconds < JUST_NOW_SECONDS) return JUST_NOW
  if (seconds < 60) return t('timeSecondsAgo').replace('{n}', String(seconds))
  return t('timeMinutesAgo').replace('{n}', String(Math.floor(seconds / 60)))
}

const UpdatedAgoLabel = memo(function UpdatedAgoLabel({
  timestamp,
  label,
  t,
}: {
  timestamp: number | null
  label: string
  t: (key: string) => string
}) {
  const ago = useTimeSince(timestamp, t)
  if (!ago) return null
  return (
    <div
      style={{
        textAlign: 'right',
        // eslint-disable-next-line no-restricted-syntax -- off-scale by design
        fontSize: 11,
        color: 'var(--color-text-tertiary)',
        marginBottom: 6,
      }}
      suppressHydrationWarning
    >
      {ago === JUST_NOW ? t('marketPriceFeedCheckedJustNow') : `${label} ${ago}`}
    </div>
  )
})

function toCoinRow(s: MoverRow<SpotCoin>): CoinRow {
  return {
    symbol: s.symbol.toUpperCase(),
    // Keep full precision; CoinItem formats via formatTokenPrice exactly like the table.
    price: String(s.price),
    changePct: `${s.change24h >= 0 ? '+' : ''}${s.change24h.toFixed(2)}%`,
    direction: s.change24h >= 0 ? 'up' : 'down',
    image: s.image || undefined,
  }
}

export default function CoreCards({
  rows,
  updatedAt,
  pending = false,
  failed = false,
  onRetry,
}: {
  /** 与币种大表同一批行(已合并实时价),Top5 只从这里选(#823)。 */
  rows?: SpotCoin[]
  updatedAt?: number | null
  pending?: boolean
  failed?: boolean
  onRetry?: () => void
}) {
  const { t } = useLanguage()
  const lastFetchedAt = updatedAt || null
  const hasRows = !!rows?.length
  const marketLoading = pending && !hasRows
  const marketError = failed && !hasRows
  const refetchMarket = () => onRetry?.()

  const { gainers, losers } = useMemo(() => {
    const top = selectTopMovers(rows, 5)
    return { gainers: top.gainers.map(toCoinRow), losers: top.losers.map(toCoinRow) }
  }, [rows])

  return (
    <div>
      <UpdatedAgoLabel timestamp={lastFetchedAt} label={t('marketPriceFeedChecked')} t={t} />
      <div
        className="core-cards-grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: tokens.spacing[4],
          overflowX: 'hidden',
        }}
      >
        <CardWrapper title={t('gainersTop5')} accentColor={tokens.gradient.success}>
          {gainers.length === 0 ? (
            marketLoading ? (
              <div style={{ height: 160 }} className="skeleton" />
            ) : marketError ? (
              <ErrorState
                title={t('marketDataError')}
                description={t('loadFailedRetryShort')}
                retry={() => void refetchMarket()}
                variant="compact"
              />
            ) : (
              <div
                style={{
                  height: 160,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: tokens.colors.text.tertiary,
                  fontSize: tokens.typography.fontSize.sm,
                }}
              >
                {t('noGainers')}
              </div>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {gainers.map((row, i) => (
                <CoinItem
                  key={row.symbol}
                  symbol={row.symbol}
                  price={row.price}
                  changePct={row.changePct}
                  isGainer={true}
                  index={i}
                  image={row.image}
                />
              ))}
            </div>
          )}
        </CardWrapper>
        <CardWrapper title={t('losersTop5')} accentColor={tokens.gradient.error}>
          {losers.length === 0 ? (
            marketLoading ? (
              <div style={{ height: 160 }} className="skeleton" />
            ) : marketError ? (
              <ErrorState
                title={t('marketDataError')}
                description={t('loadFailedRetryShort')}
                retry={() => void refetchMarket()}
                variant="compact"
              />
            ) : (
              <div
                style={{
                  height: 160,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: tokens.colors.text.tertiary,
                  fontSize: tokens.typography.fontSize.sm,
                }}
              >
                {t('noLosers')}
              </div>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {losers.map((row, i) => (
                <CoinItem
                  key={row.symbol}
                  symbol={row.symbol}
                  price={row.price}
                  changePct={row.changePct}
                  isGainer={false}
                  index={i}
                  image={row.image}
                />
              ))}
            </div>
          )}
        </CardWrapper>
      </div>
    </div>
  )
}
