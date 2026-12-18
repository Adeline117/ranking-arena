import { features } from '@/lib/features'

/**
 * Page routes that are outside the first public launch (phase 4A, #1594).
 *
 * Each route segment also calls notFound() in its layout, but the app shell
 * streams (app/(app)/loading.tsx), so by the time a layout decides, the
 * response has already gone out as 200 with a not-found view inside. The proxy
 * runs before any of that, so it is the one place that can answer with a real
 * status. A closed social route goes to the home page with a temporary
 * redirect, so nothing is cached once the feature is switched back on; a
 * closed claim route answers 404.
 */
const SOCIAL_PAGE_PREFIXES = [
  '/hot',
  '/groups',
  '/post',
  '/hashtag',
  '/channels',
  '/favorites',
  '/messages',
  '/my-posts',
] as const

const CLAIM_PAGE_PREFIXES = ['/claim', '/trader/authorize', '/settings/linked-accounts'] as const

/**
 * The proxy sees the path as the client wrote it, so `/cl%61im` has to be
 * read as `/claim`. A path that does not decode is matched as written.
 */
function decodedPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  const path = decodedPath(pathname)
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Path that matches no route. Rewriting a request to it makes Next answer with
 * its not-found page and a real 404 status, decided at routing time rather
 * than after the shell has started streaming.
 */
export const LAUNCH_SCOPE_NOT_FOUND_PATH = '/__launch-scope-closed'

export type LaunchScopeClosedAction = 'redirect-home' | 'not-found'

/**
 * What the proxy does with the page at `pathname`, or null when the page is
 * open. Social pages go to the home page (temporary redirect); claim pages
 * answer 404.
 */
export function launchScopeClosedAction(pathname: string): LaunchScopeClosedAction | null {
  if (!features.social && matchesPrefix(pathname, SOCIAL_PAGE_PREFIXES)) return 'redirect-home'
  if (!features.claim && matchesPrefix(pathname, CLAIM_PAGE_PREFIXES)) return 'not-found'
  return null
}

/** True when the page at `pathname` belongs to a feature that is switched off. */
export function isLaunchScopeClosedPage(pathname: string): boolean {
  return launchScopeClosedAction(pathname) !== null
}
