/**
 * Stale-source purge (lifecycle T3, migration 20261130113530, issue #726).
 *
 * cleanup_leaderboard_rank_publication deletes only rows of the season's
 * authority sources. A source that left the authority keeps its last rows in
 * public.leaderboard_ranks forever (rank NULL, hidden by the view). Inside the
 * publication transaction, after cleanup and before rerank/seal, the publisher
 * asks public.purge_stale_leaderboard_rank_sources to delete a bounded batch
 * of those rows that are older than 7 days. The function never touches an
 * authority row or a row of the cohort, so what the seal serves is unchanged.
 *
 * The purge is housekeeping and must never refuse a season: it runs under a
 * SAVEPOINT, and any error (not installed, lock timeout, unexpected shape)
 * rolls back only the purge and is reported, not thrown.
 */

import type { RankPublicationSqlExecutor } from './pg-rpc-client'
import type { PublicationWindow } from './source-publication-evidence'

export const STALE_RANK_PURGE_CONTRACT = 'leaderboard-rank-stale-source-purge@1'
const SAVEPOINT = 'arena_stale_rank_purge'

export type StaleRankPurgeResult =
  | { status: 'not_installed' }
  | { status: 'purged'; deletedCount: number; remainingCount: number }
  | { status: 'failed'; error: string }

function nonNegativeInteger(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return Number.isSafeInteger(number) && (number as number) >= 0 ? (number as number) : null
}

function parsePurgeResult(
  value: unknown,
  season: PublicationWindow,
  scoreCohortId: string
): { deletedCount: number; remainingCount: number } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    record.contract !== STALE_RANK_PURGE_CONTRACT ||
    record.season_id !== season ||
    record.score_cohort_id !== scoreCohortId
  ) {
    return null
  }
  const deletedCount = nonNegativeInteger(record.deleted_count)
  const remainingCount = nonNegativeInteger(record.remaining_count)
  if (deletedCount === null || remainingCount === null) return null
  return { deletedCount, remainingCount }
}

export async function purgeStaleRankSources(
  tx: RankPublicationSqlExecutor,
  season: PublicationWindow,
  scoreCohortId: string
): Promise<StaleRankPurgeResult> {
  const probe = await tx.query<{ available: boolean }>(
    `SELECT pg_catalog.to_regprocedure(
       'public.purge_stale_leaderboard_rank_sources(text,uuid)'
     ) IS NOT NULL AS available`
  )
  if (probe.rows[0]?.available !== true) return { status: 'not_installed' }

  await tx.query(`SAVEPOINT ${SAVEPOINT}`)
  let outcome: StaleRankPurgeResult
  try {
    const result = await tx.query<{ result: unknown }>(
      `SELECT public.purge_stale_leaderboard_rank_sources(
         p_season_id => $1, p_score_cohort_id => $2::uuid
       ) AS result`,
      [season, scoreCohortId]
    )
    const parsed = parsePurgeResult(result.rows[0]?.result, season, scoreCohortId)
    outcome = parsed
      ? { status: 'purged', ...parsed }
      : { status: 'failed', error: 'purge returned an unexpected result shape' }
  } catch (error) {
    outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }

  if (outcome.status === 'purged') {
    await tx.query(`RELEASE SAVEPOINT ${SAVEPOINT}`)
  } else {
    // Undo only the purge (its DELETE and locks); the publication continues.
    await tx.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`)
    await tx.query(`RELEASE SAVEPOINT ${SAVEPOINT}`)
  }
  return outcome
}

/** One log line per publication: `[90D] stale-source purge: purged deleted=12 remaining=0`. */
export function staleRankPurgeLine(
  season: PublicationWindow,
  result: StaleRankPurgeResult
): string {
  switch (result.status) {
    case 'not_installed':
      return `[${season}] stale-source purge: not installed (20261130113530), skipped`
    case 'purged':
      return `[${season}] stale-source purge: purged deleted=${result.deletedCount} remaining=${result.remainingCount}`
    case 'failed':
      return `[${season}] stale-source purge: FAILED (rolled back, publication continues): ${result.error}`
  }
}
