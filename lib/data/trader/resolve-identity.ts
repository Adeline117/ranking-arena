/**
 * The ONE trader identity resolver for every public entry point (detail page,
 * compare, badges, share card, /api/traders/[handle], wallet verification).
 *
 * Resolution:
 * 1. The serving resolver (`arena_resolve_trader` over arena.traders), which
 *    knows every live serving trader whether or not it is ranked.
 * 2. The sealed public leaderboard, as a fallback for identities that only
 *    exist there, and as an ambiguity check for the serving match.
 *
 * `trader_sources` and `trader_profiles_v2` are not consulted: nothing writes
 * identities into them any more, so a new trader could never be found there.
 *
 * Safety rules kept from the previous resolver:
 * - A handle/key shared by more than one identity does not resolve. Callers
 *   that know the source pass `platform`; without it the handle alone must
 *   name exactly one account.
 * - Candidate queries are bounded and fetch one sentinel row beyond the bound;
 *   a truncated candidate set can never prove an identity is unique.
 * - Public-leaderboard identities pass `sanitizePublicRankingPayload` and
 *   `isPublicRankingSourceAllowed` before they are exposed.
 * - A query that errored is reported as `error`, never as "not found", so a
 *   caller answers 503 rather than 404ing (and noindexing) a valid trader.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { logger } from '@/lib/logger'
import { isRetiredSource } from '@/lib/constants/retired-sources'
import { publicLookupRows } from '@/lib/rankings/public-cohort'
import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import { LR } from '@/lib/types/schema-mapping'
import { resolveServingTraderOutcome, SERVING_RESOLVE_ERRORED } from '@/lib/data/serving/resolve'
import {
  PUBLIC_PROFILE_RANKING_COLUMNS,
  PUBLIC_PROFILE_RANKING_PERIODS,
} from './public-profile-ranking'

export interface TraderIdentity {
  /** The source as the public ranking names it. */
  platform: string
  traderKey: string
  handle: string | null
  avatarUrl: string | null
}

export type TraderIdentityResolution =
  | { status: 'found'; identity: TraderIdentity }
  | { status: 'not_found' }
  /** The handle names several identities and no platform narrowed it. */
  | { status: 'ambiguous' }
  /** A lookup failed: there is no answer, which is NOT "no such trader". */
  | { status: 'error' }

export const MAX_RESOLVE_IDENTITY_CANDIDATES = 100

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

const identityKey = (identity: Pick<TraderIdentity, 'platform' | 'traderKey'>) =>
  JSON.stringify([identity.platform, identity.traderKey])

/** Normalize a request handle: drop PostgREST `.or()` syntax characters and
 * lowercase an ETH address (the database stores addresses lowercase). */
export function normalizeIdentityHandle(raw: string): string {
  const handle = raw.replace(/[(),"]/g, '')
  return /^0x[a-fA-F0-9]{40}$/.test(handle) ? handle.toLowerCase() : handle
}

/** Distinct public identities whose key or handle equals the request exactly. */
function publicIdentities(
  rows: readonly unknown[],
  handle: string,
  platform: string | undefined
): Map<string, TraderIdentity> {
  // Fixed period order keeps the returned handle/avatar deterministic when the
  // same identity is published in several windows.
  const safeRows: unknown[] = []
  for (const period of ['90D', '30D', '7D'] as const) {
    const rawRows = rows.filter((row) => isRecord(row) && row.season_id === period)
    const sanitized = sanitizePublicRankingPayload(
      { traders: rawRows, period },
      { expectedPeriod: period }
    ) as { traders?: unknown[] }
    safeRows.push(...(sanitized.traders ?? []))
  }

  const identities = new Map<string, TraderIdentity>()
  for (const row of safeRows) {
    if (!isRecord(row)) continue
    const source = row.source
    const traderKey = row.source_trader_id
    if (
      typeof source !== 'string' ||
      source.length === 0 ||
      source !== source.trim() ||
      typeof traderKey !== 'string' ||
      traderKey.length === 0 ||
      traderKey !== traderKey.trim() ||
      (platform !== undefined && source !== platform) ||
      !isPublicRankingSourceAllowed(source)
    ) {
      continue
    }
    const rowHandle = nonEmptyString(row.handle)
    if (traderKey !== handle && rowHandle !== handle) continue
    const identity: TraderIdentity = {
      platform: source,
      traderKey,
      handle: rowHandle,
      avatarUrl: nonEmptyString(row.avatar_url),
    }
    if (!identities.has(identityKey(identity))) identities.set(identityKey(identity), identity)
  }
  return identities
}

/**
 * The public-ranking name of a serving source when it differs from the slug,
 * for resolvers that do not report it. A published row for the same trader id
 * under another source is that alias only if the serving resolver, asked with
 * that name, returns this same account (the mapping lives in
 * arena.sources.meta.legacy_platform; no table is kept here).
 */
async function publicAliasOf(
  supabase: SupabaseClient<Database>,
  slug: string,
  traderKey: string
): Promise<string | null | 'error'> {
  const { data, error } = await publicLookupRows(
    supabase
      .from('public_ranked_leaderboard')
      .select(PUBLIC_PROFILE_RANKING_COLUMNS)
      .eq(LR.source_trader_id, traderKey)
      .in(LR.season_id, PUBLIC_PROFILE_RANKING_PERIODS)
  ).limit(MAX_RESOLVE_IDENTITY_CANDIDATES + 1)
  if (error) {
    logger.error('[resolveTraderIdentity] public alias lookup failed', {
      slug,
      traderKey,
      error: error.message,
    })
    return 'error'
  }
  const rows: readonly unknown[] = data ?? []
  if (rows.length > MAX_RESOLVE_IDENTITY_CANDIDATES) return null
  const candidates = new Set<string>()
  for (const identity of publicIdentities(rows, traderKey, undefined).values()) {
    if (identity.traderKey === traderKey && identity.platform !== slug) {
      candidates.add(identity.platform)
    }
  }
  const confirmed: string[] = []
  for (const candidate of candidates) {
    const outcome = await resolveServingTraderOutcome(supabase, {
      handle: traderKey,
      source: candidate,
    })
    if (outcome === SERVING_RESOLVE_ERRORED) return 'error'
    if (outcome && outcome.source === slug && outcome.exchangeTraderId === traderKey) {
      confirmed.push(candidate)
    }
  }
  return confirmed.length === 1 ? (confirmed[0] ?? null) : null
}

export async function resolveTraderIdentity(
  supabase: SupabaseClient<Database>,
  params: { handle: string; platform?: string }
): Promise<TraderIdentityResolution> {
  const handle = normalizeIdentityHandle(params.handle)
  const platform = params.platform || undefined
  if (!handle) return { status: 'not_found' }

  let publicQuery = publicLookupRows(
    supabase
      .from('public_ranked_leaderboard')
      .select(PUBLIC_PROFILE_RANKING_COLUMNS)
      .or(`${LR.source_trader_id}.eq.${handle},${LR.handle}.eq.${handle}`)
      .in(LR.season_id, PUBLIC_PROFILE_RANKING_PERIODS)
  )
  if (platform) publicQuery = publicQuery.eq(LR.source, platform)

  const [serving, publicResult] = await Promise.all([
    resolveServingTraderOutcome(supabase, { handle, source: platform }),
    publicQuery.limit(MAX_RESOLVE_IDENTITY_CANDIDATES + 1),
  ])

  if (publicResult.error) {
    logger.error('[resolveTraderIdentity] public leaderboard lookup failed', {
      handle,
      platform: platform ?? null,
      error: publicResult.error.message,
    })
    return { status: 'error' }
  }
  // resolveServingTraderOutcome logs its own failure.
  if (serving === SERVING_RESOLVE_ERRORED) return { status: 'error' }

  const publicRows: readonly unknown[] = publicResult.data ?? []
  if (publicRows.length > MAX_RESOLVE_IDENTITY_CANDIDATES) {
    logger.warn('[resolveTraderIdentity] candidate query exceeded safe ambiguity bound', {
      handle,
      platform: platform ?? null,
    })
    return { status: 'ambiguous' }
  }
  const published = publicIdentities(publicRows, handle, platform)

  let servingIdentity: TraderIdentity | null = null
  if (serving) {
    // The public name of the source: the resolver reports it; an explicit
    // platform the resolver accepted is the alias otherwise.
    let publicName =
      serving.publicSource ?? (platform && platform !== serving.source ? platform : null)
    if (publicName === null) {
      // A resolver that predates `publicSource` and was matched by the slug
      // itself: ask whether the public ranking names this account by an alias.
      const alias = await publicAliasOf(supabase, serving.source, serving.exchangeTraderId)
      if (alias === 'error') return { status: 'error' }
      publicName = alias ?? serving.source
    }
    if (!isRetiredSource(publicName) && !isRetiredSource(serving.source)) {
      servingIdentity = {
        platform: publicName,
        traderKey: serving.exchangeTraderId,
        handle: serving.nickname,
        avatarUrl: serving.avatarMirrorUrl ?? serving.avatarOriginUrl,
      }
    }
  }

  if (servingIdentity) {
    const servingKey = identityKey(servingIdentity)
    const others = [...published.keys()].filter((key) => key !== servingKey)
    if (others.length > 0) {
      logger.warn('[resolveTraderIdentity] ambiguous identity (serving vs published)', {
        handle,
        platform: platform ?? null,
      })
      return { status: 'ambiguous' }
    }
    return { status: 'found', identity: servingIdentity }
  }

  if (published.size > 1) {
    logger.warn('[resolveTraderIdentity] ambiguous published identity', {
      handle,
      platform: platform ?? null,
    })
    return { status: 'ambiguous' }
  }
  const only = [...published.values()][0]
  return only ? { status: 'found', identity: only } : { status: 'not_found' }
}
