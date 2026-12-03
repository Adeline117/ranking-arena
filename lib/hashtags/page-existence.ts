/**
 * /hashtag/[tag] existence contract shared by the proxy and the page (#846).
 *
 * Every (app) page renders under a loading.tsx Suspense boundary, so the
 * response is committed with HTTP 200 before the page component can call
 * notFound(). The only place that can still set a real 404 status is the
 * proxy, which runs before rendering starts. It probes the topic for document
 * requests and hands its verdict to the page in a request header so the page
 * does not repeat the probe.
 *
 * This module has no server-only imports: the proxy loads it eagerly and the
 * database probe lazily.
 */

import type { NextRequest } from 'next/server'

export type PublicHashtagProbe = 'exists' | 'missing' | 'unknown'

/** Request header carrying the proxy's verdict to the page. Never client-trusted. */
export const HASHTAG_PROBE_HEADER = 'x-arena-hashtag-probe'

/** How many of the newest tagged posts to inspect for a publicly readable one. */
export const HASHTAG_EXISTENCE_PROBE_LIMIT = 50

/** Upper bound for the proxy-side probe; past it the request passes through. */
export const HASHTAG_PROXY_PROBE_TIMEOUT_MS = 2500

const HASHTAG_PAGE_PATH = /^\/hashtag\/([^/]+)\/?$/

// A malformed % sequence makes decodeURIComponent throw URIError (→ 500).
export function decodeHashtagParam(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** The decoded tag when `pathname` is the topic page, otherwise null. */
export function hashtagPageTag(pathname: string): string | null {
  const match = HASHTAG_PAGE_PATH.exec(pathname)
  return match ? decodeHashtagParam(match[1]) : null
}

export function isPublicHashtagProbe(value: unknown): value is PublicHashtagProbe {
  return value === 'exists' || value === 'missing' || value === 'unknown'
}

export type HashtagPageGate =
  /** The topic has no publicly readable post: answer with a real 404. */
  | { notFound: true }
  /** Continue to the page with these (sanitized) request headers. */
  | { notFound: false; requestHeaders: Headers }

type ProbeFn = (tag: string) => Promise<PublicHashtagProbe>

async function probeWithDataLayer(tag: string): Promise<PublicHashtagProbe> {
  const [{ probePublicHashtag }, { getSupabaseAdmin }] = await Promise.all([
    import('@/lib/data/hashtags'),
    import('@/lib/supabase/server'),
  ])
  return probePublicHashtag(getSupabaseAdmin(), tag, { limit: HASHTAG_EXISTENCE_PROBE_LIMIT })
}

/**
 * Proxy-side gate for the topic page. Returns null for every other path.
 *
 * - Always strips an inbound verdict header, so a client cannot vouch for a
 *   topic itself.
 * - Probes only document requests. Client-side (RSC) navigations and
 *   prefetches pass through; the page probes for those and renders the
 *   not-found view in place.
 * - Bounded and fail-open: a slow or failing probe yields 'unknown' and the
 *   request continues, never a 404 for a topic that may exist.
 */
export async function gateHashtagPage(
  request: Pick<NextRequest, 'method' | 'headers'> & { nextUrl: { pathname: string } },
  probe: ProbeFn = probeWithDataLayer,
  timeoutMs: number = HASHTAG_PROXY_PROBE_TIMEOUT_MS
): Promise<HashtagPageGate | null> {
  const tag = hashtagPageTag(request.nextUrl.pathname)
  if (tag === null) return null

  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(HASHTAG_PROBE_HEADER)

  const isDocumentRequest =
    (request.method === 'GET' || request.method === 'HEAD') &&
    !request.headers.has('rsc') &&
    !request.headers.has('next-router-prefetch')
  if (!isDocumentRequest) return { notFound: false, requestHeaders }

  let timer: ReturnType<typeof setTimeout> | undefined
  let verdict: PublicHashtagProbe
  try {
    verdict = await Promise.race([
      probe(tag),
      new Promise<PublicHashtagProbe>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), timeoutMs)
      }),
    ])
  } catch (error) {
    console.warn('[proxy] hashtag existence probe failed; passing through', error)
    verdict = 'unknown'
  } finally {
    if (timer) clearTimeout(timer)
  }

  if (verdict === 'missing') return { notFound: true }
  requestHeaders.set(HASHTAG_PROBE_HEADER, verdict)
  return { notFound: false, requestHeaders }
}
