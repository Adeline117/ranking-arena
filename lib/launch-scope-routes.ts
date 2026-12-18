import { features } from '@/lib/features'

/**
 * Page routes that are outside the first public launch (phase 4A, #1594).
 *
 * Each route segment also calls notFound() in its layout, but the app shell
 * streams (app/(app)/loading.tsx), so by the time a layout decides, the
 * response has already gone out as 200 with a not-found view inside. The proxy
 * runs before any of that, so it is the one place that can answer with a real
 * redirect. A closed route goes to the home page with a temporary redirect, so
 * nothing is cached once the feature is switched back on.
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

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/** True when the page at `pathname` belongs to a feature that is switched off. */
export function isLaunchScopeClosedPage(pathname: string): boolean {
  if (!features.social && matchesPrefix(pathname, SOCIAL_PAGE_PREFIXES)) return true
  if (!features.claim && matchesPrefix(pathname, CLAIM_PAGE_PREFIXES)) return true
  return false
}
