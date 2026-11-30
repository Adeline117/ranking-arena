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
