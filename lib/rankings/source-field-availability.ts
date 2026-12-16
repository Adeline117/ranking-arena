/**
 * Per public platform: ranking fields the source itself never provides
 * (docs/SOURCE_FIELD_MATRIX.md, issue #953).
 *
 * Why this exists: a blank cell in the ranking table has two very different
 * meanings. Either Arena has not captured/published a value the exchange
 * shows (a gap to fix), or the exchange does not expose that value at all (a
 * wall). The UI can only tell the user "not provided by this exchange" when
 * the second case is established by evidence, so that list lives here, next
 * to the matrix that cites the evidence.
 *
 * Rules for editing:
 *  - Keys are PUBLIC platform names (what /api/rankings returns as
 *    `platform`: `gateio`, `bybit`, `blofin`, ...), not arena.sources slugs.
 *  - List a field only when the recorded fixtures of every endpoint the
 *    adapter reads carry no value for it, or carry only a value that is not
 *    the window's (a lifetime figure). The evidence for each entry is in the
 *    matrix; never list a field from memory of what an exchange offers.
 *  - A field that is provided but not yet captured or published is a gap,
 *    not a wall: it must NOT be listed (the cell stays blank until fixed).
 *  - A platform that is absent from the map is "not assessed", not "provides
 *    everything": isFieldNotProvidedBySource returns false for it.
 */

export const SOURCE_AVAILABILITY_FIELDS = [
  'win_rate',
  'max_drawdown',
  'sharpe_ratio',
  'sortino_ratio',
  'trades_count',
  'copiers',
] as const

export type SourceAvailabilityField = (typeof SOURCE_AVAILABILITY_FIELDS)[number]

export const SOURCE_FIELDS_NOT_PROVIDED: Readonly<
  Record<string, readonly SourceAvailabilityField[]>
> = Object.freeze({
  // sharpRatio is one lifetime value (identical on detail, performance 7D and
  // performance 90D); no Sortino on any endpoint.
  binance_futures: ['sharpe_ratio', 'sortino_ratio'],
  // Spot performance has no order counts, and its winRate is the same
  // win-day ratio for every window (lifetime), like its sharpRatio.
  binance_spot: ['win_rate', 'sharpe_ratio', 'sortino_ratio', 'trades_count'],
  // On-chain wallet board, not copy trading: transaction counts only.
  binance_web3: ['max_drawdown', 'sharpe_ratio', 'sortino_ratio', 'copiers'],
  bitget_cfd: ['sharpe_ratio', 'sortino_ratio'],
  bitget_futures: ['sharpe_ratio', 'sortino_ratio'],
  bitget_spot: ['sharpe_ratio', 'sortino_ratio'],
  bitunix: ['sharpe_ratio', 'sortino_ratio'],
  btcc: ['sharpe_ratio', 'sortino_ratio'],
  // leader-income has per-window win and loss counts but no per-window trade
  // count (cumTradeCount is lifetime and differs from win + loss).
  bybit: ['trades_count'],
  gateio: ['sortino_ratio'],
  // On-chain perps, not copy trading. GMX reports no risk ratios; Arena
  // publishes none for it either (the available history is on a different
  // PnL basis than the ranked value).
  gmx: ['max_drawdown', 'sharpe_ratio', 'sortino_ratio', 'copiers'],
  // On-chain perps (Gains Network). The public leaderboard carries only trade
  // counts, average win/loss and total PnL: no drawdown, risk ratios or copiers.
  // Its trade count exists upstream but is not yet published (a gap, so it is
  // not listed here).
  gtrade: ['max_drawdown', 'sharpe_ratio', 'sortino_ratio', 'copiers'],
  htx_futures: ['sharpe_ratio', 'sortino_ratio'],
  htx_spot: ['sharpe_ratio', 'sortino_ratio'],
  // Board and profile responses carry no drawdown, Sharpe or trade count;
  // win/loss are reported in days.
  okx_futures: ['max_drawdown', 'sharpe_ratio', 'sortino_ratio', 'trades_count'],
  okx_spot: ['max_drawdown', 'sharpe_ratio', 'sortino_ratio', 'trades_count'],
  phemex: ['sharpe_ratio', 'sortino_ratio'],
  // tradeCount / leaderOrderCount are lifetime counts (identical for 7/30/90).
  toobit_futures: ['sortino_ratio', 'trades_count'],
  xt: ['sharpe_ratio', 'sortino_ratio'],
})

/**
 * True only when the matrix establishes that `platform` never provides
 * `field`. False for a gap, for an unassessed platform and for an unknown
 * field, so a caller can never label a fixable blank as "not provided".
 */
export function isFieldNotProvidedBySource(platform: string, field: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(SOURCE_FIELDS_NOT_PROVIDED, platform)) return false
  return (SOURCE_FIELDS_NOT_PROVIDED[platform] as readonly string[]).includes(field)
}
