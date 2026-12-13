'use client'

import { useEffect, useState, useMemo, useCallback } from 'react'
import Image from 'next/image'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import CryptoIcon from '@/app/components/common/CryptoIcon'
import MarketTable, { Column } from './MarketTable'
import { NULL_DISPLAY, formatTokenPrice } from '@/lib/utils/format'
import { formatCompactTokenPrice } from '@/lib/utils/compact-token-price'
import type { SpotCoin as SharedSpotCoin } from '@/lib/hooks/useMarketSpot'
import { useImageLoadState } from '@/lib/hooks/useImageLoadState'
import { getSymbolLabel } from '@/lib/utils/crypto-icons'

type PriceFlashInfo = {
  direction: 'up' | 'down'
  timestamp: number
}
type FlashMap = Record<string, PriceFlashInfo>

const COIN_LOGO_SIZE = 22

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

/**
 * 成交量/市值:上游对没有成交数据的币种返回 0,显示「—」而不是「$0.00」(#875)。
 */
function formatNum(n: number | null, decimals = 2): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return NULL_DISPLAY
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(2)}K`
  return `$${n.toFixed(decimals)}`
}

function formatPrice(n: number | null): string {
  if (n == null) return NULL_DISPLAY
  // Shared sub-cent formatter keeps significant digits for PEPE/SHIB-class coins.
  return formatTokenPrice(n)
}

function ChangeCell({ value }: { value: number | null }) {
  if (value == null || !Number.isFinite(value)) return <span>{NULL_DISPLAY}</span>
  // 四舍五入到两位后为 0 的涨跌(-0.004%)是持平:不带符号、不着红绿(#875)。
  const rounded = Number(value.toFixed(2))
  const flat = rounded === 0
  const color = flat
    ? tokens.colors.text.secondary
    : rounded > 0
      ? tokens.colors.accent.success
      : tokens.colors.accent.error
  const bg = flat
    ? tokens.colors.bg.tertiary
    : rounded > 0
      ? 'var(--color-accent-success-10)'
      : 'var(--color-accent-error-10)'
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
      {rounded > 0 ? '+' : ''}
      {flat ? '0.00' : value.toFixed(2)}%
    </span>
  )
}

function FlashPrice({
  value,
  flash,
  compact = false,
}: {
  value: string
  flash?: PriceFlashInfo
  /** 手机窄屏:闪烁底色的左右内边距收到 2px,把宽度让给数字(#875)。 */
  compact?: boolean
}) {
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
        padding: compact ? '1px 2px' : '1px 4px',
        fontWeight: tokens.typography.fontWeight.semibold,
      }}
    >
      {value}
    </span>
  )
}

/**
 * 币种图标:有 CoinGecko 图就用,缺图或加载失败回退到共用 CryptoIcon
 * (本地 SVG → 首字母兜底)(#823)。图片尚未加载完(屏幕下方的懒加载行)时,
 * 底下先垫同一种首字母占位,不留空白(#875)。
 */
function CoinLogo({ symbol, image }: { symbol: string; image?: string }) {
  const { state, imgProps } = useImageLoadState()
  if (!image || state === 'failed') return <CryptoIcon symbol={symbol} size={COIN_LOGO_SIZE} />
  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: COIN_LOGO_SIZE,
        height: COIN_LOGO_SIZE,
        flexShrink: 0,
        borderRadius: '50%',
        background: state === 'loaded' ? 'transparent' : 'var(--color-bg-tertiary)',
        color: 'var(--color-text-tertiary)',
        // eslint-disable-next-line no-restricted-syntax -- off-scale by design
        fontSize: 8,
        fontWeight: tokens.typography.fontWeight.semibold,
        fontFamily: 'ui-monospace, monospace',
        userSelect: 'none',
      }}
    >
      {state !== 'loaded' && (
        <span aria-hidden="true" data-testid="coin-logo-placeholder">
          {getSymbolLabel(symbol)}
        </span>
      )}
      <Image
        {...imgProps}
        src={image}
        alt={`${symbol} icon`}
        width={COIN_LOGO_SIZE}
        height={COIN_LOGO_SIZE}
        style={{ position: 'absolute', inset: 0, borderRadius: '50%' }}
      />
    </span>
  )
}

const EMPTY_FLASHES: FlashMap = {}

// 手机窄屏只留三列:币种 / 价格 / 涨跌(#875)。序号、成交量、市值、收藏列都不渲染,
// 不靠横向滚动去够屏外的列;收藏星标改放在币种单元格里。
const COMPACT_COLUMNS = new Set(['symbol', 'price', 'change24h'])
// 列宽预算(#875)。表格字号 13px,等宽字体每字符 0.6em = 7.8px;单元格左右内边距各 8px。
//   涨跌 104px:内容区 88px。胶囊 = 字符 + 左右各 8px:
//     "-12.52%"(7 字符)70.6px,余 17.4px;"+115.67%"(8 字符)78.4px,余 9.6px。
//   价格 116px:内容区 100px。闪烁底色左右各 2px:
//     "$3,641.73"(9 字符)74.2px;最长 12 字符("$0.000007200")97.6px,余 2.4px。
//     formatCompactTokenPrice 保证任何价格都不超过 12 字符:更小的价格降有效数字
//     ("$0.0000007200" → "$0.000000720"),不靠单元格裁切。
//   币种:剩余宽度,过长省略号。列宽扣掉内边距 16px、星标(净占 26px)后:
//     390px 及以上带图标(22px + 两个 6px 间距):390px 屏列宽 144px,代码可用 68px;
//     389px 及以下不显示图标(globals.css 的 .market-coin-logo,#897),只剩一个
//     6px 间距:360px 屏列宽 114px,代码可用 66px(此前带图标只有 38px,
//     四个字母就被省略)。13px 粗体大写字母按每字符 0.8em = 10.4px 估,5 个字母
//     52px,两档都放得下。
const COMPACT_COLUMN_WIDTHS: Record<string, string | undefined> = {
  symbol: undefined,
  price: '116px',
  change24h: '104px',
}
// 手机端币种单元格内收藏星标的点击区(px)。
const COMPACT_FAV_TAP_SIZE = 32
// 三列的最小总宽;360px 屏(内容区 336px)及以上不会出现横向滚动。
const COMPACT_MIN_WIDTH = 320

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
  /** 手机窄屏:只保留 交易对 / 价格 / 涨跌 三列,收藏星标在交易对单元格内(#875)。 */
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
          // flex + minWidth:0:名称在单元格宽度内收缩并显示省略号;此前 inline-flex
          // 子项不收缩,长名称被单元格硬切(#875)。
          <span
            style={{ display: 'flex', alignItems: 'center', gap: compact ? 6 : 8, minWidth: 0 }}
          >
            {/* 手机三列表没有单独的收藏列,星标放在币种单元格最左侧(#875)。 */}
            {compact && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleFav(r.id)
                }}
                aria-pressed={favorites.has(r.id)}
                aria-label={`${t('favorite')} ${r.symbol}`}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: favorites.has(r.id)
                    ? tokens.colors.accent.warning
                    : tokens.colors.text.tertiary,
                  fontSize: tokens.typography.fontSize.md,
                  padding: 0,
                  // 点击区 32px;左移 6px 借用单元格内边距,不挤占名称宽度。
                  width: COMPACT_FAV_TAP_SIZE,
                  height: COMPACT_FAV_TAP_SIZE,
                  minWidth: COMPACT_FAV_TAP_SIZE,
                  marginLeft: -6,
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: tokens.radius.md,
                }}
              >
                {favorites.has(r.id) ? '\u2605' : '\u2606'}
              </button>
            )}
            {compact ? (
              // 窄于 390px 的手机不显示图标,把宽度让给代码(#897);桌面端不包这一层。
              <span className="market-coin-logo">
                <CoinLogo symbol={r.symbol} image={r.image} />
              </span>
            ) : (
              <CoinLogo symbol={r.symbol} image={r.image} />
            )}
            <span
              style={{
                fontWeight: tokens.typography.fontWeight.bold,
                // 桌面端代码不收缩,省略号留给名称;手机端只有代码,允许收缩。
                flexShrink: compact ? 1 : 0,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {r.symbol}
            </span>
            {!compact && (
              <span
                title={r.name}
                style={{
                  fontSize: tokens.typography.fontSize.xs,
                  color: tokens.colors.text.tertiary,
                  minWidth: 0,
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
          <FlashPrice
            // 手机端价格列定宽:超长价格降精度,不被单元格切掉(#875)。
            value={compact ? formatCompactTokenPrice(r.price) : formatPrice(r.price)}
            flash={flashes[r.symbol.toUpperCase()]}
            compact={compact}
          />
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
            data-testid="spot-search-icon"
            style={{
              position: 'absolute',
              left: 14,
              top: '50%',
              transform: 'translateY(-50%)',
              pointerEvents: 'none',
              // The input's backdrop-filter makes it a stacking context that is
              // painted after this icon, which left a blurred blank square here.
              zIndex: 1,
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
                background: showFavOnly ? 'var(--color-overlay-light)' : tokens.colors.bg.tertiary,
                fontSize: tokens.typography.fontSize.xs,
                fontWeight: tokens.typography.fontWeight.bold,
              }}
            >
              {favorites.size}
            </span>
          )}
        </button>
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
