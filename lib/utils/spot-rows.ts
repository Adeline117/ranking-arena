/**
 * The single definition of "the current spot rows" (#873).
 *
 * Every surface that shows a coin's current price and 24h change — the /market
 * movers and coin table, and the watchlist widget in the home / hot right
 * column — passes the /api/market/spot snapshot through this one function and
 * renders its output. Two surfaces given the same snapshot therefore show the
 * same numbers.
 *
 * It deliberately takes NO live-quote input. /market used to overlay a
 * real-time push feed (a second data chain) on top of the snapshot; the widget
 * has no such feed, so the same coin read differently in the two places. Giving
 * the widget the feed would open one long-lived stream (a 2-second server push
 * backed by a Redis read) for every homepage visitor, so both surfaces use the
 * snapshot instead. If a live overlay is ever reintroduced it must be added
 * HERE, from a subscription both surfaces share — never in one caller.
 */
export function resolveSpotRows<T>(snapshot: readonly T[] | null | undefined): T[] | undefined {
  return snapshot ? [...snapshot] : undefined
}
