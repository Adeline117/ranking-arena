'use client'

import { useEffect, useState, useMemo, useCallback } from 'react'
import Image from 'next/image'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import type { FlashMap, PriceFlashInfo } from '@/lib/hooks/useRealtimePrices'
import CryptoIcon from '@/app/components/common/CryptoIcon'
import MarketTable, { Column } from './MarketTable'
import { formatTokenPrice } from '@/lib/utils/format'
import type { SpotCoin as SharedSpotCoin } from '@/lib/hooks/useMarketSpot'

interface SpotCoin {
  id: string
  symbol: string
  name: string
  image: string
  price: number
  change24h: number
  high24h: number
  low24h: number
  volume24h: number
  marketCap: number
  rank: number
}

function formatNum(n: number | null, decimals = 2): string {
  if (n == null) return '--'
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(2)}K`
  return `$${n.toFixed(decimals)}`
}

function formatPrice(n: number | null): string {
  if (n == null) return '--'
  // Shared sub-cent formatter keeps significant digits for PEPE/SHIB-class coins.
  return formatTokenPrice(n)
}

function ChangeCell({ value }: { value: number | null }) {
  if (value == null) return <span>--</span>
  const color = value >= 0 ? tokens.colors.accent.success : tokens.colors.accent.error
  const bg = value >= 0 ? 'var(--color-accent-success-10)' : 'var(--color-accent-error-10)'
  return (
    <span
      style={
        {
          color,
          fontWeight: tokens.typography.fontWeight.bold,
          padding: '2px 8px',
          borderRadius: tokens.radius.sm,
          background: bg,
          fontSize: tokens.typography.fontSize.sm,
          fontFamily: 'var(--font-mono, monospace)',
          fontVariantNumeric: 'tabular-nums',
        } as React.CSSProperties
      }
    >
      {value >= 0 ? '+' : ''}
      {value.toFixed(2)}%
    </span>
  )
}

function FlashPrice({ value, flash }: { value: string; flash?: PriceFlashInfo }) {
  const bg =
    flash?.direction === 'up'
      ? 'var(--color-accent-success-20)'
      : flash?.direction === 'down'
        ? 'var(--color-accent-error-20)'
        : 'transparent'
  const color =
    flash?.direction === 'up'
      ? tokens.colors.accent.success
      : flash?.direction === 'down'
        ? tokens.colors.accent.error
        : undefined
  return (
    <span
      style={{
        fontFamily: tokens.typography.fontFamily.mono.join(','),
        transition: 'background-color 0.3s ease, color 0.3s ease',
        backgroundColor: bg,
        color,
        borderRadius: tokens.radius.sm,
        padding: '1px 4px',
        fontWeight: tokens.typography.fontWeight.semibold,
      }}
    >
      {value}
    </span>
  )
}

/**
 * 币种图标:有 CoinGecko 图就用,缺图或加载失败回退到共用 CryptoIcon
 * (本地 SVG → 首字母兜底),不再留一个空灰圈(#823)。
 */
function CoinLogo({ symbol, image }: { symbol: string; image?: string }) {
  const [failed, setFailed] = useState(false)
  if (!image || failed) return <CryptoIcon symbol={symbol} size={22} />
  return (
    <Image
      src={image}
      alt={`${symbol} icon`}
      width={22}
      height={22}
      style={{ borderRadius: '50%', flexShrink: 0 }}
      onError={() => setFailed(true)}
    />
  )
}

const EMPTY_FLASHES: FlashMap = {}

// 手机窄屏只留三列:币种 / 价格 / 涨跌(#875)。序号、成交量、市值、收藏列都不渲染,
// 不靠横向滚动去够屏外的列。
const COMPACT_COLUMNS = new Set(['symbol', 'price', 'change24h'])
// 列宽按最长内容定:价格 "$0.000007200"(12 位等宽字符),涨跌胶囊 "+115.67%"。
// symbol 不设宽度:固定布局下它吃掉剩余空间,过长时省略号。
const COMPACT_COLUMN_WIDTHS: Record<string, string | undefined> = {
  symbol: undefined,
  price: '126px',
  change24h: '100px',
}
// 三列的最小总宽;390px 屏(内容区 366px)下不会出现横向滚动。
const COMPACT_MIN_WIDTH = 330

export default function SpotMarket({
  spotData,
  onTokenClick,
  initialData,
  flashes = EMPTY_FLASHES,
  compact = false,
}: {
  /** 父组件已合并实时价的行;涨跌 Top5 读的是同一批(#823)。 */
  spotData?: SharedSpotCoin[]
  onTokenClick?: (token: SpotCoin) => void
  initialData?: SpotCoin[]
  flashes?: FlashMap
  /** 手机窄屏:只保留 交易对 / 价格 / 涨跌 三列,任何一列都不被裁切(#875)。 */
  compact?: boolean
} = {}) {
  const { t } = useLanguage()
  const [data, setData] = useState<SpotCoin[]>(initialData ?? [])
  const [loading, setLoading] = useState(initialData === undefined && spotData === undefined)
  const [search, setSearch] = useState('')
  const [favorites, setFavorites] = useState<Set<string>>(new Set())
  const [showFavOnly, setShowFavOnly] = useState(false)

  // Use shared spotData from parent when available
  useEffect(() => {
    if (spotData === undefined) return
    setData(spotData as unknown as SpotCoin[])
    setLoading(false)
  }, [spotData])

  useEffect(() => {
    try {
      const saved = localStorage.getItem('market_favorites')
      if (saved) setFavorites(new Set(JSON.parse(saved)))
    } catch {
      /* ignore */
    }
  }, [])

  const toggleFav = useCallback((id: string) => {
    setFavorites((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      localStorage.setItem('market_favorites', JSON.stringify([...next]))
      return next
    })
  }, [])

  const filtered = useMemo(() => {
    let list = data
    if (showFavOnly) list = list.filter((c) => favorites.has(c.id))
    if (search) {
      const q = search.toLowerCase()
      list = list.filter(
        (c) => c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)
      )
    }
    return list
  }, [data, search, showFavOnly, favorites])

  // Memoize columns so MarketTable's memo() actually holds when unrelated state
  // changes. Previously every keystroke / realtime tick created a new columns
  // array + new render closures, forcing the entire memoized table to re-render.
  const allColumns: Column<SpotCoin>[] = useMemo(
    () => [
      {
        key: 'rank',
        label: '#',
        align: 'center',
        width: '48px',
        sortable: true,
        render: (r) => (
          <span
            style={{
              color: tokens.colors.text.tertiary,
              fontWeight: tokens.typography.fontWeight.semibold,
            }}
          >
            {r.rank}
          </span>
        ),
      },
      {
        key: 'symbol',
        label: t('tradingPair'),
        align: 'left',
        width: '20%',
        sortable: true,
        render: (r) => (
          <span
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}
          >
            <CoinLogo symbol={r.symbol} image={r.image} />
            <span
              style={{
                fontWeight: tokens.typography.fontWeight.bold,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {r.symbol}
            </span>
            {!compact && (
              <span
                style={{
                  fontSize: tokens.typography.fontSize.xs,
                  color: tokens.colors.text.tertiary,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {r.name}
              </span>
            )}
          </span>
        ),
        getValue: (r) => r.symbol,
      },
      {
        key: 'price',
        label: t('lastPrice'),
        width: '16%',
        sortable: true,
        render: (r) => (
          <FlashPrice value={formatPrice(r.price)} flash={flashes[r.symbol.toUpperCase()]} />
        ),
      },
      {
        key: 'change24h',
        label: t('change24h'),
        width: '13%',
        sortable: true,
        render: (r) => <ChangeCell value={r.change24h} />,
      },
      {
        key: 'volume24h',
        label: t('volume24h'),
        width: '16%',
        sortable: true,
        render: (r) => (
          <span
            style={{
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: tokens.typography.fontSize.sm,
            }}
          >
            {formatNum(r.volume24h)}
          </span>
        ),
      },
      {
        key: 'marketCap',
        label: t('marketCapShort'),
        width: '14%',
        sortable: true,
        render: (r) => (
          <span
            style={{
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: tokens.typography.fontSize.sm,
            }}
          >
            {formatNum(r.marketCap)}
          </span>
        ),
      },
      {
        key: 'fav',
        label: '',
        width: '6%',
        align: 'center',
        render: (r) => {
          const isFav = favorites.has(r.id)
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                toggleFav(r.id)
              }}
              aria-pressed={isFav}
              aria-label={t('favorite')}
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                color: isFav ? tokens.colors.accent.warning : tokens.colors.text.tertiary,
                fontSize: tokens.typography.fontSize.lg,
                padding: 4,
                minWidth: 44,
                minHeight: 44,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: tokens.radius.md,
                transition: `all ${tokens.transition.fast}`,
              }}
              title={t('favorite')}
            >
              {isFav ? '\u2605' : '\u2606'}
            </button>
          )
        },
      },
    ],
    [t, flashes, favorites, toggleFav, compact]
  )

  // 手机窄屏只留三列并按内容定宽,保证价格与涨跌列完整可见(#875)。
  const columns = useMemo(
    () =>
      compact
        ? allColumns
            .filter((c) => COMPACT_COLUMNS.has(c.key))
            .map((c) => ({ ...c, width: COMPACT_COLUMN_WIDTHS[c.key] }))
        : allColumns,
    [allColumns, compact]
  )

  return (
    <div>
      <div
        style={{
          marginBottom: tokens.spacing[4],
          display: 'flex',
          alignItems: 'center',
          gap: tokens.spacing[3],
        }}
      >
        <div style={{ position: 'relative', flex: 1, maxWidth: 360 }}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke={tokens.colors.text.tertiary}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              position: 'absolute',
              left: 14,
              top: '50%',
              transform: 'translateY(-50%)',
              pointerEvents: 'none',
            }}
          >
            <circle cx="11" cy="11" r="8" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchCoin')}
            aria-label={t('searchCoin')}
            style={{
              padding: `${tokens.spacing[3]} ${tokens.spacing[4]} ${tokens.spacing[3]} 40px`,
              background: tokens.glass.bg.medium,
              border: tokens.glass.border.light,
              borderRadius: tokens.radius.lg,
              color: tokens.colors.text.primary,
              fontSize: tokens.typography.fontSize.sm,
              width: '100%',
              outline: 'none',
              transition: `all ${tokens.transition.fast}`,
              minHeight: 44,
              backdropFilter: tokens.glass.blur.sm,
            }}
          />
        </div>
        {/* 手机三列表没有收藏列:只有已存在收藏时才保留这个筛选开关(#875)。 */}
        {(!compact || favorites.size > 0) && (
          <button
            type="button"
            onClick={() => setShowFavOnly((v) => !v)}
            aria-pressed={showFavOnly}
            style={{
              padding: `${tokens.spacing[3]} ${tokens.spacing[5]}`,
              background: showFavOnly ? tokens.colors.accent.warning : tokens.glass.bg.medium,
              color: showFavOnly ? 'var(--color-text-primary)' : tokens.colors.text.secondary,
              border: showFavOnly ? 'none' : tokens.glass.border.light,
              borderRadius: tokens.radius.lg,
              cursor: 'pointer',
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: tokens.typography.fontWeight.semibold,
              whiteSpace: 'nowrap',
              transition: `all ${tokens.transition.fast}`,
              minHeight: 44,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              backdropFilter: tokens.glass.blur.sm,
            }}
          >
            <span aria-hidden="true" style={{ fontSize: tokens.typography.fontSize.md }}>
              {showFavOnly ? '\u2605' : '\u2606'}
            </span>
            {t('favorite')}
            {favorites.size > 0 && (
              <span
                style={{
                  padding: '1px 6px',
                  borderRadius: tokens.radius.full,
                  background: showFavOnly
                    ? 'var(--color-overlay-light)'
                    : tokens.colors.bg.tertiary,
                  fontSize: tokens.typography.fontSize.xs,
                  fontWeight: tokens.typography.fontWeight.bold,
                }}
              >
                {favorites.size}
              </span>
            )}
          </button>
        )}
      </div>
      <MarketTable
        columns={columns}
        data={filtered}
        loading={loading}
        defaultSortKey="rank"
        defaultSortDir="asc"
        rowKey={(r) => r.id}
        onRowClick={onTokenClick}
        minWidth={compact ? COMPACT_MIN_WIDTH : 720}
        dense={compact}
      />
    </div>
  )
}
