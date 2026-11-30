/**
 * Meilisearch on the SG VPS is served behind a self-signed certificate
 * (CN=arena-vps, SAN IP:45.76.152.169). Node's global fetch rejects it, so the
 * authenticated index writes (admin key) never reached the server (#716).
 *
 * The fix pins that exact certificate instead of disabling verification:
 * when MEILISEARCH_CA_FILE names a PEM file, requests go through an undici
 * Agent whose trust store is that certificate, with full chain and hostname
 * (IP SAN) checks left on. Without the variable, callers keep the global
 * fetch, so nothing changes for deployments that do not set it.
 */
import { readFileSync } from 'node:fs'

/** The request shape Meilisearch writes need (always JSON text bodies). */
export interface MeilisearchRequestInit {
  method: 'POST' | 'PUT'
  headers: Record<string, string>
  body: string
  signal?: AbortSignal
}

/** The response surface Meilisearch writes read. */
export interface MeilisearchHttpResponse {
  ok: boolean
  status: number
  text(): Promise<string>
  json(): Promise<unknown>
}

export type MeilisearchFetch = (
  url: string,
  init: MeilisearchRequestInit
) => Promise<MeilisearchHttpResponse>

export function pinnedCaFetch(caPem: string): MeilisearchFetch {
  if (!caPem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error('MEILISEARCH_CA_FILE does not contain a PEM certificate')
  }
  // undici is loaded on first use: importing it eagerly needs web streams that
  // some test environments (jsdom) do not provide.
  let client: Promise<{
    fetch: typeof import('undici').fetch
    dispatcher: import('undici').Agent
  }> | null = null
  return async (url, init) => {
    client ??= import('undici').then(({ Agent, fetch }) => ({
      fetch,
      dispatcher: new Agent({ connect: { ca: caPem, rejectUnauthorized: true } }),
    }))
    const { fetch, dispatcher } = await client
    return fetch(url, { ...init, dispatcher })
  }
}

/** The fetch to use for Meilisearch, or undefined to keep the global fetch. */
export function meilisearchFetchFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8')
): MeilisearchFetch | undefined {
  const caFile = env.MEILISEARCH_CA_FILE?.trim()
  if (!caFile) return undefined
  return pinnedCaFetch(readFile(caFile))
}
