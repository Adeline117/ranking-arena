/**
 * Display helpers for trader search results.
 *
 * The search API is language-neutral and composes a trader subtitle such as
 * "Binance · #261 · +104.8% · Score 82". The "Score" token is the only word in
 * it, so the client swaps it for the viewer's locale label.
 */
const SCORE_TOKEN = /(^|· )Score (?=\d)/

export function localizeTraderSubtitle(subtitle: string, scoreLabel: string): string {
  return subtitle.replace(SCORE_TOKEN, (_match, lead: string) => `${lead}${scoreLabel} `)
}

/** URL slug of the /exchange/[slug] landing page for a platform key. */
export function exchangeLandingHref(platform: string): string {
  return `/exchange/${encodeURIComponent(platform.replace(/_/g, '-'))}`
}

/** Length of the account-id tail shown to tell same-name traders apart. */
const ID_TAIL_LENGTH = 6

function normalizedHandle(title: string): string {
  return title.replace(/^@/, '').replace(/\s+/g, '').toLowerCase()
}

/**
 * Same-name traders (e.g. two distinct "@Btc星辰" accounts on one board) are
 * otherwise hard to tell apart in a result list. The subtitle already leads
 * with the source label; for every handle that appears more than once, also
 * append the tail of the source account id ("ID …208320").
 */
export function disambiguateSameNameTraders<
  T extends { id: string; title: string; subtitle?: string },
>(results: readonly T[]): T[] {
  const counts = new Map<string, number>()
  for (const result of results) {
    const key = normalizedHandle(result.title)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return results.map((result) => {
    if ((counts.get(normalizedHandle(result.title)) ?? 0) < 2) return result
    const traderKey = result.id.slice(result.id.indexOf(':') + 1)
    if (!traderKey) return result
    const tail =
      traderKey.length > ID_TAIL_LENGTH ? `…${traderKey.slice(-ID_TAIL_LENGTH)}` : traderKey
    const idPart = `ID ${tail}`
    return {
      ...result,
      subtitle: result.subtitle ? `${result.subtitle} · ${idPart}` : idPart,
    }
  })
}
