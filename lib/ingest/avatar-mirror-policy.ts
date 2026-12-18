/**
 * Avatar mirror policy (#951): which exchange avatar URLs the ingest worker may
 * download, which ones it must leave alone, and what counts as a storable
 * image. Pure functions, no I/O — the worker processor
 * (worker/src/ingest/processors/avatar-mirror.ts) supplies the network and
 * database side.
 */

import { sniffImage, type SniffedImageKind } from '@/lib/utils/image-magic-bytes'

/**
 * Exact hosts the mirror may download from. Every entry is a static/CDN host
 * observed as the avatar host in a checked-in adapter fixture
 * (lib/ingest/adapters/**). Matching is by exact hostname: no suffix or
 * substring match, so `public.bnbstatic.com.evil.test` and other subdomains
 * are rejected. Add a host here only together with fixture evidence or a
 * host the job itself reported in `skippedHosts` for published traders.
 */
export const AVATAR_MIRROR_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  // Binance
  'public.bnbstatic.com',
  'bin.bnbstatic.com',
  'public.nftstatic.com',
  'public.tylhh.net',
  // Seen on the live boards (first production run, 2026-12-05, #951): older
  // Binance avatar storage and its preset portraits.
  'public-1306379396.file.myqcloud.com',
  'static.bscdnweb.com',
  // MEXC
  'public.mocortech.com',
  // Bybit
  's1.bycsi.com',
  // Bitget
  'qrc.bgstatic.com',
  'img.bgstatic.com',
  // OKX
  'static.okx.com',
  // Gate
  'gavatar.staticimgs.com',
  'img.gatenft.io',
  // KuCoin
  'assets.staticimg.com',
  // HTX
  'download.hbfile.net',
  // CoinEx
  'file.coinexstatic.com',
  // Bitunix
  'img.bitunix.com',
  // Blofin
  's2.blofin.com',
  // LBank
  'www.lbank.com',
  // Phemex: the parser resolves relative prod/avatar/ paths onto this CDN
  // (#1551; ai-trader-list.json fixture, page network log 2026-12-17).
  'static.phemex.com',
  // Others observed in fixtures
  'a.static-global.com',
  'static-app.bb-os.com',
  'image.tbstatic.com',
  'img2.btuserlog.com',
  'public.p2primeglobal.com',
  'api-img.snidefender.com',
  'd1x7dwosqaosdj.cloudfront.net',
  'dm1mubcttd115.cloudfront.net',
])

/** https only, default port, no credentials, exact allowlisted host. */
export function isAllowedAvatarMirrorUrl(url: URL): boolean {
  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (url.port !== '' && url.port !== '443') return false
  return AVATAR_MIRROR_ALLOWED_HOSTS.has(url.hostname.toLowerCase())
}

/**
 * Exchange-wide default avatars: one picture shared by every trader who never
 * uploaded one. Mirroring them would replace the per-trader initial-letter
 * fallback with thousands of identical images, so they are never mirrored.
 */
const DEFAULT_AVATAR_MARKERS = [
  'avatar-default',
  'default-avatar',
  'default_avatar',
  'square-default-avatar',
  '/avatar_default/',
  // Bybit default portraits
  'deadpool/image-',
  // Bitunix default portraits (their spelling)
  'masert_avatar_',
  // Blofin default portraits (default1.png ... under /user/img/)
  '/user/img/default',
] as const

export function isExchangeDefaultAvatarUrl(rawUrl: string): boolean {
  const lowered = rawUrl.toLowerCase()
  return DEFAULT_AVATAR_MARKERS.some((marker) => lowered.includes(marker))
}

export type AvatarOriginVerdict =
  | { eligible: true; url: URL }
  | { eligible: false; reason: 'invalid_url' | 'default_avatar' | 'host_not_allowlisted' }

/** Decide, without any network access, whether an origin URL may be mirrored. */
export function classifyAvatarOrigin(rawUrl: string | null | undefined): AvatarOriginVerdict {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return { eligible: false, reason: 'invalid_url' }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { eligible: false, reason: 'invalid_url' }
  }
  if (isExchangeDefaultAvatarUrl(trimmed)) return { eligible: false, reason: 'default_avatar' }
  if (!isAllowedAvatarMirrorUrl(url)) return { eligible: false, reason: 'host_not_allowlisted' }
  return { eligible: true, url }
}

/** Largest avatar the mirror stores. Exchange avatars are well under this. */
export const AVATAR_MIRROR_MAX_BYTES = 2 * 1024 * 1024

/** Raster formats only: SVG can carry script and is never stored. */
const STORABLE_KINDS: ReadonlySet<SniffedImageKind> = new Set([
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
])

export type AvatarContentVerdict =
  | { ok: true; mime: string; extension: string }
  | {
      ok: false
      reason: 'not_image_content_type' | 'empty' | 'too_large' | 'not_a_raster_image'
    }

/**
 * Validate a downloaded body. The declared Content-Type must be image/*, the
 * size must be within the cap, and the magic bytes must be a known raster
 * format. The stored type and extension come from the bytes, never from the
 * origin's header or URL.
 */
/**
 * Generic binary types some image CDNs send for every file (static.phemex.com
 * serves PNG avatars as application/octet-stream, #951). They say nothing
 * either way, so the magic bytes decide; the stored type always comes from the
 * bytes. Any other non-image declaration (text/html, empty, ...) is refused.
 */
const GENERIC_BINARY_CONTENT_TYPES = new Set(['application/octet-stream', 'binary/octet-stream'])

/** true when the declared type may carry an avatar; the bytes are checked separately. */
export function isAcceptableAvatarContentType(
  declaredContentType: string | null | undefined
): boolean {
  const declared = (declaredContentType ?? '').split(';')[0].trim().toLowerCase()
  return declared.startsWith('image/') || GENERIC_BINARY_CONTENT_TYPES.has(declared)
}

export function validateAvatarContent(
  declaredContentType: string | null | undefined,
  bytes: Uint8Array
): AvatarContentVerdict {
  if (!isAcceptableAvatarContentType(declaredContentType)) {
    return { ok: false, reason: 'not_image_content_type' }
  }
  if (bytes.byteLength === 0) return { ok: false, reason: 'empty' }
  if (bytes.byteLength > AVATAR_MIRROR_MAX_BYTES) return { ok: false, reason: 'too_large' }
  const sniffed = sniffImage(bytes)
  if (!STORABLE_KINDS.has(sniffed.kind)) return { ok: false, reason: 'not_a_raster_image' }
  return { ok: true, mime: sniffed.mime, extension: sniffed.extension }
}

export interface AvatarMirrorCandidate {
  id: number
  source_slug: string
  exchange_trader_id: string
  avatar_url_origin: string
  best_rank: number
}

export interface AvatarMirrorSelection<T extends AvatarMirrorCandidate> {
  batch: Array<{ row: T; url: URL }>
  skippedDefault: number
  skippedInvalidUrl: number
  /** Hosts seen on the boards that are not allowlisted, with how many traders use them. */
  skippedHosts: Record<string, number>
  /** Eligible traders left for a later run. */
  deferred: number
}

/**
 * Pick at most `batchSize` traders to mirror from board candidates, best rank
 * first. Default avatars and non-allowlisted hosts are passed over without
 * using up the batch, so they can never starve real avatars further down.
 */
export function selectAvatarMirrorBatch<T extends AvatarMirrorCandidate>(
  candidates: readonly T[],
  batchSize: number
): AvatarMirrorSelection<T> {
  const ordered = [...candidates].sort((a, b) => a.best_rank - b.best_rank || a.id - b.id)
  const selection: AvatarMirrorSelection<T> = {
    batch: [],
    skippedDefault: 0,
    skippedInvalidUrl: 0,
    skippedHosts: {},
    deferred: 0,
  }
  const seen = new Set<number>()
  for (const row of ordered) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const verdict = classifyAvatarOrigin(row.avatar_url_origin)
    if (!verdict.eligible) {
      if (verdict.reason === 'default_avatar') selection.skippedDefault += 1
      else if (verdict.reason === 'invalid_url') selection.skippedInvalidUrl += 1
      else {
        const host = new URL(row.avatar_url_origin.trim()).hostname.toLowerCase()
        selection.skippedHosts[host] = (selection.skippedHosts[host] ?? 0) + 1
      }
      continue
    }
    if (selection.batch.length < batchSize) selection.batch.push({ row, url: verdict.url })
    else selection.deferred += 1
  }
  return selection
}
