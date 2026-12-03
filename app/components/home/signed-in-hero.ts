/**
 * #847: the homepage hero is a sign-up pitch ("Sign up free"), so a signed-in
 * visitor does not see it.
 *
 * The hero is part of the static/ISR server shell, which cannot know who is
 * looking (no cookies() there — that would make `/` dynamic). The decision is
 * therefore made in the browser and expressed as one attribute on <html> that
 * a CSS rule in globals.css keys on:
 *
 * 1. SIGNED_IN_HERO_BOOTSTRAP_SCRIPT runs inline right before the hero in the
 *    server HTML. It only reads the locally stored session (a hint, no network)
 *    so a signed-in visitor never sees the hero paint and then collapse.
 * 2. applySignedInHero() is called by the interactive homepage once the real
 *    auth check has finished, and corrects the hint either way.
 *
 * A signed-out visitor has no stored session: nothing is set, the hero stays
 * exactly as the server rendered it, and nothing shifts.
 */

/** Matches `storageKey` in lib/supabase/client.ts (AUTH_STORAGE_KEY). */
const AUTH_STORAGE_KEY = 'arena-auth'

export const SIGNED_IN_ATTRIBUTE = 'data-signed-in'

export const SIGNED_IN_HERO_BOOTSTRAP_SCRIPT = `try{var s=JSON.parse(localStorage.getItem(${JSON.stringify(
  AUTH_STORAGE_KEY
)})||'null');if(s&&typeof s.access_token==='string'&&s.access_token)document.documentElement.setAttribute(${JSON.stringify(
  SIGNED_IN_ATTRIBUTE
)},'')}catch(e){}`

/** Reflect the resolved auth state; call only after the auth check completed. */
export function applySignedInHero(isLoggedIn: boolean): void {
  if (typeof document === 'undefined') return
  if (isLoggedIn) document.documentElement.setAttribute(SIGNED_IN_ATTRIBUTE, '')
  else document.documentElement.removeAttribute(SIGNED_IN_ATTRIBUTE)
}
