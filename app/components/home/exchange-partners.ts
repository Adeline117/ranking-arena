import { parsePublicActiveRankingSource } from '@/lib/constants/exchanges'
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
 * Exchange options of the advanced filter (ledger R-06, #1252): the sources
 * the public leaderboard publishes for the page's timeframe, in the order of
 * the home source strip. The option value is the source's filter key, the same
 * key the strip links with.
 *
 * Two boards of one exchange (futures and spot, say) are told apart by their
 * product label. A value the reader has already selected stays listed even
 * when its source is not published right now, so it can still be switched
 * off; `fallbackLabel` names it.
 *
 * A published source the list request cannot filter by is left out (see below).
 */
export function advancedFilterExchangeOptions(
  sources: readonly VisibleLeaderboardSource[],
  selected: readonly string[],
  t: (key: string) => string,
  fallbackLabel: (value: string) => string,
  acceptedByListFilter: (filterSource: string) => boolean = (filterSource) =>
    parsePublicActiveRankingSource(filterSource) !== null
): { value: string; label: string }[] {
  // Only sources the list request can actually filter by. `/api/traders`
  // accepts a registered public source key and nothing else, and the request
  // builder drops any other value: offering such a source would leave a chip
  // selected over an unfiltered list.
  const visible = orderedVisiblePartners(sources).filter((source) =>
    acceptedByListFilter(source.filterSource)
  )
  const boardsPerExchange = new Map<string, number>()
  for (const source of visible) {
    boardsPerExchange.set(
      source.exchangeName,
      (boardsPerExchange.get(source.exchangeName) ?? 0) + 1
    )
  }
  const options = visible.map((source) => ({
    value: source.filterSource,
    label:
      (boardsPerExchange.get(source.exchangeName) ?? 0) > 1
        ? `${source.exchangeName} · ${sourceProductLabel(source, t)}`
        : source.exchangeName,
  }))
  const listed = new Set(options.map((option) => option.value))
  for (const value of selected) {
    if (!value || listed.has(value)) continue
    listed.add(value)
    options.push({ value, label: fallbackLabel(value) })
  }
  return options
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
