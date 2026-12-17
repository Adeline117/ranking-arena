/**
 * Published-cohort evidence for a user's trader list (follows, watchlist).
 *
 * List membership is user-owned identity data; ranking metrics are a separate
 * published-cohort claim. Rows from `public_ranked_leaderboard` are sanitized
 * for one period and only rows with a positive published rank on a publicly
 * rankable source count as verified. Raw row counts are kept so a caller can
 * tell "not ranked" from "the view returned something malformed" for one
 * account without discarding the rest of the list.
 */

import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'

/** The window list pages enrich with (matches the default rankings period). */
export const PUBLISHED_LIST_COHORT_PERIOD = '90D'

export type PublishedRankedRow = Record<string, unknown> & {
  source: string
  source_trader_id: string
  rank: number
}

export type PublishedTraderCohort = {
  /** Complete, proof-checked rows keyed by `publishedTraderIdentity`. */
  verifiedByIdentity: Map<string, PublishedRankedRow[]>
  /** Same rows grouped by trader id alone (for legacy edges with no source). */
  verifiedByRawId: Map<string, PublishedRankedRow[]>
  /** Raw view rows per identity / trader id, before sanitizing. */
  rawByIdentity: Map<string, number>
  rawByRawId: Map<string, number>
  /** The lookup failed: no account in the list can be verified. */
  unavailable: boolean
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Composite key of a trader account: (source, trader id). */
export function publishedTraderIdentity(source: string, traderId: string): string {
  return `${source}\u0000${traderId}`
}

export function finiteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function hasPositivePublishedRank(row: unknown): row is PublishedRankedRow {
  return (
    isRecord(row) &&
    typeof row.source === 'string' &&
    isPublicRankingSourceAllowed(row.source) &&
    typeof row.source_trader_id === 'string' &&
    row.source_trader_id.length > 0 &&
    typeof row.rank === 'number' &&
    Number.isSafeInteger(row.rank) &&
    row.rank > 0
  )
}

function append<T>(map: Map<string, T[]>, key: string, value: T): void {
  const values = map.get(key)
  if (values) values.push(value)
  else map.set(key, [value])
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1)
}

export function buildPublishedTraderCohort(
  value: unknown,
  unavailable = false
): PublishedTraderCohort {
  const rawRows = Array.isArray(value) ? value : []
  const rawByIdentity = new Map<string, number>()
  const rawByRawId = new Map<string, number>()
  for (const row of rawRows) {
    if (
      !isRecord(row) ||
      typeof row.source !== 'string' ||
      row.source.length === 0 ||
      typeof row.source_trader_id !== 'string' ||
      row.source_trader_id.length === 0
    ) {
      continue
    }
    increment(rawByIdentity, publishedTraderIdentity(row.source, row.source_trader_id))
    increment(rawByRawId, row.source_trader_id)
  }

  const sanitized = sanitizePublicRankingPayload(
    { traders: rawRows, period: PUBLISHED_LIST_COHORT_PERIOD },
    { expectedPeriod: PUBLISHED_LIST_COHORT_PERIOD }
  ) as { traders?: unknown[] }
  const verifiedByIdentity = new Map<string, PublishedRankedRow[]>()
  const verifiedByRawId = new Map<string, PublishedRankedRow[]>()
  const safeRows = Array.isArray(sanitized.traders)
    ? sanitized.traders.filter(hasPositivePublishedRank)
    : []
  for (const row of safeRows) {
    append(verifiedByIdentity, publishedTraderIdentity(row.source, row.source_trader_id), row)
    append(verifiedByRawId, row.source_trader_id, row)
  }

  return { verifiedByIdentity, verifiedByRawId, rawByIdentity, rawByRawId, unavailable }
}
