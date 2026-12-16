/**
 * The single rule for a trader profile's canonical path:
 * `/trader/{exchange-local id}?platform={source}`.
 *
 * Shared by the page's canonical tag, its JSON-LD/breadcrumbs, the server
 * summary's links and the sitemap, so every surface hands crawlers the same URL
 * for one trader.
 *
 * The id, never the display handle. (source, id) is the trader's identity — it
 * is unique and does not change. A handle is neither: two traders on one
 * exchange can share a display name, and a name can be edited, so a canonical
 * built from it could point at a different trader or at nothing. The id form is
 * also what every ranking table and card already links to, so internal links,
 * canonical and sitemap now agree instead of each ranked trader being linked at
 * one URL and declared canonical at another.
 *
 * `?platform=` is part of the identity: the same id exists on several sources
 * and the bare form would merge different traders.
 */
export function traderCanonicalPath(trader: { sourceTraderId: string; source: string }): string {
  return traderProfilePath(trader.sourceTraderId, trader.source)
}

/**
 * Link to a trader profile — the only place that spells `/trader/...` (eslint
 * rejects hand-written `/trader/${...}` templates). Both parts are encoded.
 * Pass the source whenever the caller has it; without it the page resolves the
 * bare key alone, which can match a different exchange's account.
 */
export function traderProfilePath(id: string, source?: string | null): string {
  // eslint-disable-next-line no-restricted-syntax -- the one sanctioned spelling
  const path = `/trader/${encodeURIComponent(id)}`
  return source ? `${path}?platform=${encodeURIComponent(source)}` : path
}
