import type { VisibleLeaderboardSource } from '@/lib/data/visible-leaderboard-sources'

export type SourceProductVariant =
  | 'bots-futures'
  | 'bots-spot'
  | 'mt5'
  | 'cfd'
  | 'futures'
  | 'spot'
  | 'onchain'
  | 'other'

export function sourceProductVariant(source: VisibleLeaderboardSource): SourceProductVariant {
  if (source.registrySlug.includes('_bots_futures')) return 'bots-futures'
  if (source.registrySlug.includes('_bots_spot')) return 'bots-spot'
  if (source.registrySlug.endsWith('_mt5')) return 'mt5'
  if (source.productType === 'cfd') return 'cfd'
  if (source.productType === 'futures') return 'futures'
  if (source.productType === 'spot') return 'spot'
  if (source.productType === 'onchain') return 'onchain'
  return 'other'
}

/** Localized product label for a source board ("Futures", "CFD", "MT5", …). */
export function sourceProductLabel(
  source: VisibleLeaderboardSource,
  t: (key: string) => string
): string {
  switch (sourceProductVariant(source)) {
    case 'bots-futures':
      return `${t('botsBot')} · ${t('categoryFutures')}`
    case 'bots-spot':
      return `${t('botsBot')} · ${t('categorySpot')}`
    case 'mt5':
      return 'MT5'
    case 'cfd':
      return 'CFD'
    case 'futures':
      return t('categoryFutures')
    case 'spot':
      return t('categorySpot')
    case 'onchain':
      return t('categoryWeb3')
    default:
      return source.productType
  }
}

/** Largest sources first; one clickable item per actual filter source. */
export function orderedVisiblePartners(
  sources: readonly VisibleLeaderboardSource[]
): VisibleLeaderboardSource[] {
  const byFilterSource = new Map<string, VisibleLeaderboardSource>()
  for (const source of sources) {
    if (!source.filterSource || source.traderCount <= 0) continue
    const current = byFilterSource.get(source.filterSource)
    if (!current || source.traderCount > current.traderCount) {
      byFilterSource.set(source.filterSource, source)
    }
  }

  // Ordered by active ranked traders (#955 R-03) when known, else by the
  // published rows; the sealed counts are all present or all absent.
  const size = (source: VisibleLeaderboardSource) => source.activeTraderCount ?? source.traderCount
  return [...byFilterSource.values()].sort(
    (a, b) =>
      size(b) - size(a) ||
      a.exchangeName.localeCompare(b.exchangeName) ||
      a.registrySlug.localeCompare(b.registrySlug)
  )
}

/**
 * "Bybit · Futures · 576 Traders": the count is active ranked traders
 * (published - idle). Unknown: the label carries no number at all.
 */
export function partnerLabelWithCount(
  label: string,
  source: VisibleLeaderboardSource,
  tradersWord: string
): string {
  const count = source.activeTraderCount
  return typeof count === 'number' ? `${label} · ${count.toLocaleString()} ${tradersWord}` : label
}
