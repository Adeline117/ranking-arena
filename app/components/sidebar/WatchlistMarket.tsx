'use client'

import { useState, useEffect, useCallback, type MouseEvent as ReactMouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { STALE_STANDARD } from '@/lib/hooks/cache-presets'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import SidebarCard from './SidebarCard'
import CryptoIcon from '@/app/components/common/CryptoIcon'
import { useDeferredKey } from '@/lib/hooks/useDeferredKey'
import { fetcher } from '@/lib/hooks/fetchers'
import type { SpotCoin } from '@/lib/hooks/useMarketSpot'
import { selectWatchlistQuotes, type WatchlistQuote } from '@/lib/utils/watchlist-quotes'
import { resolveSpotRows } from '@/lib/utils/spot-rows'

const DEFAULT_COINS = ['bitcoin', 'ethereum', 'solana', 'binancecoin', 'ripple']
const STORAGE_KEY = 'arena_watchlist'

type CoinOption = { id: string; symbol: string; name: string }

const FALLBACK_COIN_OPTIONS: CoinOption[] = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
  { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  { id: 'avalanche-2', symbol: 'AVAX', name: 'Avalanche' },
  { id: 'polkadot', symbol: 'DOT', name: 'Polkadot' },
  { id: 'chainlink', symbol: 'LINK', name: 'Chainlink' },
  { id: 'sui', symbol: 'SUI', name: 'Sui' },
  { id: 'toncoin', symbol: 'TON', name: 'Toncoin' },
  { id: 'near', symbol: 'NEAR', name: 'NEAR' },
  { id: 'litecoin', symbol: 'LTC', name: 'Litecoin' },
  { id: 'aptos', symbol: 'APT', name: 'Aptos' },
  { id: 'tron', symbol: 'TRX', name: 'TRON' },
  { id: 'stellar', symbol: 'XLM', name: 'Stellar' },
  { id: 'uniswap', symbol: 'UNI', name: 'Uniswap' },
  { id: 'hedera-hashgraph', symbol: 'HBAR', name: 'Hedera' },
  { id: 'internet-computer', symbol: 'ICP', name: 'Internet Computer' },
  { id: 'render-token', symbol: 'RENDER', name: 'Render' },
  { id: 'kaspa', symbol: 'KAS', name: 'Kaspa' },
  { id: 'ethereum-classic', symbol: 'ETC', name: 'Ethereum Classic' },
  { id: 'aave', symbol: 'AAVE', name: 'Aave' },
  { id: 'filecoin', symbol: 'FIL', name: 'Filecoin' },
  { id: 'cosmos', symbol: 'ATOM', name: 'Cosmos' },
  { id: 'arbitrum', symbol: 'ARB', name: 'Arbitrum' },
  { id: 'optimism', symbol: 'OP', name: 'Optimism' },
  { id: 'injective-protocol', symbol: 'INJ', name: 'Injective' },
  { id: 'the-graph', symbol: 'GRT', name: 'The Graph' },
  { id: 'celestia', symbol: 'TIA', name: 'Celestia' },
  { id: 'sei-network', symbol: 'SEI', name: 'Sei' },
  { id: 'algorand', symbol: 'ALGO', name: 'Algorand' },
  { id: 'fantom', symbol: 'FTM', name: 'Fantom' },
  { id: 'matic-network', symbol: 'POL', name: 'Polygon' },
  { id: 'vechain', symbol: 'VET', name: 'VeChain' },
  { id: 'theta-token', symbol: 'THETA', name: 'Theta' },
  { id: 'lido-dao', symbol: 'LDO', name: 'Lido DAO' },
  { id: 'maker', symbol: 'MKR', name: 'Maker' },
  { id: 'mantle', symbol: 'MNT', name: 'Mantle' },
  { id: 'bonk', symbol: 'BONK', name: 'Bonk' },
  { id: 'pepe', symbol: 'PEPE', name: 'Pepe' },
  { id: 'floki', symbol: 'FLOKI', name: 'Floki' },
  { id: 'worldcoin-wld', symbol: 'WLD', name: 'Worldcoin' },
  { id: 'jupiter-exchange-solana', symbol: 'JUP', name: 'Jupiter' },
  { id: 'starknet', symbol: 'STRK', name: 'Starknet' },
  { id: 'pyth-network', symbol: 'PYTH', name: 'Pyth Network' },
  { id: 'ondo-finance', symbol: 'ONDO', name: 'Ondo' },
  { id: 'pendle', symbol: 'PENDLE', name: 'Pendle' },
  { id: 'wormhole', symbol: 'W', name: 'Wormhole' },
]

function getWatchlist(): string[] {
  if (typeof window === 'undefined') return DEFAULT_COINS
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) {
      const parsed = JSON.parse(stored)
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_COINS
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_COINS
}

function saveWatchlist(ids: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids))
  } catch {
    /* ignore */
  }
}

export default function WatchlistMarket() {
  const { t } = useLanguage()
  const [watchIds, setWatchIds] = useState<string[]>(DEFAULT_COINS)
  const [showPicker, setShowPicker] = useState(false)
  const [search, setSearch] = useState('')
  const coinOptions = FALLBACK_COIN_OPTIONS

  useEffect(() => {
    setWatchIds(getWatchlist())
  }, [])

  // Defer query activation until after LCP — prevents simultaneous sidebar fetches from blocking main thread
  const deferredReady = useDeferredKey(true, 1200)

  // Same endpoint AND same query key as the /market page (useMarketSpotData):
  // one coin must never show two different "current" prices on the site (#873).
  // The widget used to read /api/market, a second provider chain with its own
  // cache, so BTC could read $51,965 here and $55,888 on /market.
  const {
    data: spotCoins,
    isLoading: loading,
    error: swrError,
    refetch: mutateMarket,
  } = useQuery<SpotCoin[]>({
    queryKey: ['market-spot'],
    queryFn: () => fetcher<SpotCoin[]>('/api/market/spot'),
    enabled: !!deferredReady && typeof window !== 'undefined',
    refetchOnWindowFocus: false,
    staleTime: STALE_STANDARD,
    refetchInterval: 60000,
    placeholderData: (prev) => prev,
    retry: 3,
    retryDelay: 5000,
  })

  // Empty spot dataset = the shared source is unavailable → failure state,
  // not a list of dashes. A watched coin the dataset does not carry renders "—".
  // resolveSpotRows is the same step the /market page applies to this dataset.
  const spotRows = resolveSpotRows(Array.isArray(spotCoins) ? spotCoins : undefined)
  const coins: WatchlistQuote[] =
    spotRows && spotRows.length > 0
      ? selectWatchlistQuotes(watchIds, FALLBACK_COIN_OPTIONS, spotRows)
      : []

  const toggleCoin = (coinId: string) => {
    setWatchIds((prev) => {
      const next = prev.includes(coinId) ? prev.filter((id) => id !== coinId) : [...prev, coinId]
      saveWatchlist(next)
      return next
    })
  }

  const filteredOptions = coinOptions.filter(
    (c) =>
      c.symbol.toLowerCase().includes(search.toLowerCase()) ||
      c.name.toLowerCase().includes(search.toLowerCase())
  )

  const handleRowEnter = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.currentTarget.style.background = tokens.colors.bg.tertiary
  }, [])
  const handleRowLeave = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.currentTarget.style.background = 'transparent'
  }, [])

  return (
    <SidebarCard title={t('sidebarWatchlist')}>
      {loading || !deferredReady ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[2] }}>
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="skeleton"
              style={{ height: 40, borderRadius: tokens.radius.md }}
            />
          ))}
        </div>
      ) : swrError ? (
        <div
          style={{
            padding: `${tokens.spacing[3]} 0`,
            textAlign: 'center',
            color: tokens.colors.text.tertiary,
            fontSize: tokens.typography.fontSize.sm,
          }}
        >
          <div>{t('sidebarLoadFailedShort')}</div>
          <button
            onClick={() => mutateMarket()}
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
      ) : coins.length === 0 ? (
        <div
          style={{
            padding: `${tokens.spacing[3]} 0`,
            textAlign: 'center',
            color: tokens.colors.text.tertiary,
            fontSize: tokens.typography.fontSize.sm,
          }}
        >
          <div>{t('sidebarLoadFailedShort')}</div>
          <button
            onClick={() => mutateMarket()}
            style={{
              display: 'block',
              margin: `${tokens.spacing[2]} auto 0`,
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
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
            {coins.map((coin, idx) => (
              <div
                key={coin.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: `${tokens.spacing[2]} ${tokens.spacing[1.5]}`,
                  borderBottom:
                    idx < coins.length - 1 ? `1px solid ${tokens.colors.border.primary}` : 'none',
                  borderRadius: tokens.radius.sm,
                  transition: `background ${tokens.transition.fast}`,
                }}
                onMouseEnter={handleRowEnter}
                onMouseLeave={handleRowLeave}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: tokens.spacing[1.5],
                    fontSize: tokens.typography.fontSize.sm,
                    fontWeight: tokens.typography.fontWeight.semibold,
                    color: tokens.colors.text.primary,
                  }}
                >
                  <CryptoIcon symbol={coin.symbol} size={18} />
                  {coin.symbol}
                </span>
                <div style={{ textAlign: 'right' }}>
                  <div
                    style={{
                      fontSize: tokens.typography.fontSize.sm,
                      fontWeight: tokens.typography.fontWeight.medium,
                      color: tokens.colors.text.primary,
                    }}
                  >
                    {coin.price == null
                      ? '—'
                      : `$${coin.price.toLocaleString('en-US', {
                          maximumFractionDigits: coin.price < 1 ? 4 : 2,
                        })}`}
                  </div>
                  <div
                    style={{
                      fontSize: tokens.typography.fontSize.xs,
                      fontWeight: tokens.typography.fontWeight.semibold,
                      color:
                        coin.change24h == null
                          ? tokens.colors.text.tertiary
                          : coin.change24h >= 0
                            ? tokens.colors.accent.success
                            : tokens.colors.accent.error,
                    }}
                  >
                    {coin.change24h == null
                      ? '—'
                      : `${coin.change24h >= 0 ? '+' : ''}${coin.change24h.toFixed(2)}%`}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Add/Edit button */}
          <button
            onClick={() => setShowPicker(!showPicker)}
            style={{
              width: '100%',
              marginTop: tokens.spacing[2],
              padding: `${tokens.spacing[2]} 0`,
              background: 'transparent',
              border: `1px dashed ${tokens.colors.border.primary}`,
              borderRadius: tokens.radius.md,
              color: tokens.colors.text.secondary,
              fontSize: tokens.typography.fontSize.xs,
              fontWeight: tokens.typography.fontWeight.medium,
              cursor: 'pointer',
              transition: `all ${tokens.transition.fast}`,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = tokens.colors.accent.brand
              e.currentTarget.style.color = tokens.colors.accent.brand
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = tokens.colors.border.primary
              e.currentTarget.style.color = tokens.colors.text.secondary
            }}
          >
            {showPicker ? t('sidebarCollapse') : t('sidebarManageWatchlist')}
          </button>

          {/* Coin picker */}
          {showPicker && (
            <div style={{ marginTop: tokens.spacing[2] }}>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('sidebarSearchCoins')}
                aria-label={t('searchCoin')}
                style={{
                  width: '100%',
                  padding: `${tokens.spacing[1.5]} ${tokens.spacing[2.5]}`,
                  marginBottom: tokens.spacing[2],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.colors.border.primary}`,
                  background: tokens.colors.bg.primary,
                  color: tokens.colors.text.primary,
                  fontSize: tokens.typography.fontSize.xs,
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: tokens.spacing[1.5] }}>
                {filteredOptions.map((opt) => {
                  const selected = watchIds.includes(opt.id)
                  return (
                    <button
                      key={opt.id}
                      onClick={() => toggleCoin(opt.id)}
                      style={{
                        padding: `${tokens.spacing[1]} ${tokens.spacing[2.5]}`,
                        borderRadius: tokens.radius.full,
                        border: selected ? 'none' : `1px solid ${tokens.colors.border.primary}`,
                        background: selected ? tokens.colors.accent.brand : 'transparent',
                        color: selected ? 'var(--color-on-accent)' : tokens.colors.text.secondary,
                        fontSize: tokens.typography.fontSize.xs,
                        fontWeight: tokens.typography.fontWeight.medium,
                        cursor: 'pointer',
                        transition: `all ${tokens.transition.fast}`,
                      }}
                    >
                      {opt.symbol}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}
    </SidebarCard>
  )
}
