/**
 * Segmented read of one season's score-input publish bundle (#727,
 * migration 20261130113729).
 *
 * Why: the one-call bundle (arena_score_inputs_publish_bundle_columnar_json)
 * costs about 1.7 ms per row in production and has a 30 s deadline, so a season
 * of about 17 thousand rows would time out. Here the bundle is read as several
 * calls, each bounded by SOURCE_PUBLICATION_SEGMENT_ROW_BUDGET expected rows:
 * whole platforms in the bundle's own order, and a platform larger than the
 * budget in rank windows.
 *
 * Consistency: every call runs on the SAME transaction, which must be
 * REPEATABLE READ READ ONLY. In that isolation level every statement reads the
 * transaction's one snapshot, so the segments together are the one-statement
 * bundle of that snapshot (the database function also refuses a partial read
 * in any other isolation level). Completeness is checked three ways:
 *   - the plan lists every active serving alias (a superset);
 *   - a remainder read with every planned platform excluded, using the
 *     bundle's own predicates, must be empty;
 *   - the strict publication-evidence parse still requires each fresh alias's
 *     score rows to equal its rank-limited board entries.
 * The merged bundle keeps the one-call order of score rows (platform, rank,
 * trader), because the plan comes in that order and windows ascend.
 */

import type { Period } from '@/lib/utils/arena-score'
import { decodeColumnarScoreBundle } from './columnar-score-bundle'
import { createPgRpcClient, type RankPublicationSqlExecutor } from './pg-rpc-client'
import {
  type AbortableRpcQuery,
  callPublicationRpc,
  failSourcePublicationRead as fail,
  requirePositiveSafeInteger,
  requireRpcData,
  runRpcWithTimeout,
  SOURCE_PUBLICATION_PER_ALIAS_LIMIT,
  SOURCE_PUBLICATION_RPC_TIMEOUT_MS,
  SourcePublicationBundleReaderError,
} from './read-source-publication-bundle'
import { DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS } from './source-publication-evidence'

export const SOURCE_PUBLICATION_SEGMENT_PLAN_RPC =
  'arena_score_inputs_publish_bundle_segment_plan_json'
export const SOURCE_PUBLICATION_SEGMENT_RPC =
  'arena_score_inputs_publish_bundle_segment_columnar_json'
/**
 * Expected score rows per call. At the 2026-11-30 production cost (about
 * 1.7 ms per row, cold cache) that is about 5 s, a sixth of the deadline.
 */
export const SOURCE_PUBLICATION_SEGMENT_ROW_BUDGET = 3_000
/**
 * Server-side cancel for each segment statement, below the client deadline
 * (SOURCE_PUBLICATION_RPC_TIMEOUT_MS) so a slow segment ends as a database
 * error, not an abandoned query.
 */
export const SOURCE_PUBLICATION_SEGMENT_STATEMENT_TIMEOUT = '25s'
/** The whole segmented read (every call) must finish within this. */
export const SOURCE_PUBLICATION_SEGMENTED_READ_DEADLINE_MS = 180_000

/** One planned call: whole platforms, or one rank window of one platform. */
export interface PublicationBundleSegment {
  platforms: string[]
  /** Exclusive lower rank bound; null = from the top (this window carries the boards). */
  rankAfter: number | null
  /** Inclusive upper rank bound; null = to the limit, including rows without a rank. */
  rankUpto: number | null
  perPlatformLimit: number
  expectedRows: number
}

export interface PublicationBundleSegmentPlanPlatform {
  platform: string
  /** actual_count of each of its sources' latest passed board (sizing only). */
  boardCounts: number[]
}

export interface PublicationBundleSegmentPlan {
  window: Period
  snapshotNow: Date
  platforms: PublicationBundleSegmentPlanPlatform[]
}

export interface SegmentedPublicationBundleRead {
  /** Object-form bundle { scoreRows, physicalBoards } of the snapshot. */
  bundle: { scoreRows: unknown[]; physicalBoards: unknown[] }
  /** The snapshot transaction's now(): the score rows' freshness cutoff base. */
  snapshotNow: Date
  segments: PublicationBundleSegment[]
  /** Database round trips including the plan and the remainder read. */
  calls: number
  /** Wall time of each round trip, in call order: plan, segments, remainder. */
  callMs: number[]
  queryMs: number
}

export interface ReadSegmentedPublicationBundleOptions {
  /** Rank limit of one platform (the per-alias limit). */
  perAliasLimitFor?: (platform: string) => number
  maxAgeHours?: number
  rowBudget?: number
  timeoutMs?: number
  deadlineMs?: number
  /**
   * Called once, before the error propagates, when the read fails: the wall
   * time of every round trip made so far, the failed one last.
   */
  onFailedRead?: (callMs: number[]) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parsePlan(data: unknown, window: Period): PublicationBundleSegmentPlan {
  if (!isRecord(data)) fail('rpc_error', `[${window}] segment plan is not an object`)
  if (data.window !== window) {
    fail('rpc_error', `[${window}] segment plan is for ${String(data.window)}`)
  }
  // The snapshot is the guarantee: refuse to read segments anywhere else.
  if (data.transactionIsolation !== 'repeatable read' || data.transactionReadOnly !== 'on') {
    fail(
      'snapshot_required',
      `[${window}] a segmented bundle read needs one REPEATABLE READ READ ONLY transaction (isolation=${String(
        data.transactionIsolation
      )}, read_only=${String(data.transactionReadOnly)})`
    )
  }
  const snapshotNow =
    typeof data.snapshotNow === 'string' ? new Date(data.snapshotNow) : new Date(Number.NaN)
  if (!Number.isFinite(snapshotNow.getTime())) {
    fail('rpc_error', `[${window}] segment plan has no snapshot time`)
  }
  if (!Array.isArray(data.platforms)) fail('rpc_error', `[${window}] segment plan has no platforms`)
  const seen = new Set<string>()
  const platforms = data.platforms.map((entry): PublicationBundleSegmentPlanPlatform => {
    if (
      !isRecord(entry) ||
      typeof entry.platform !== 'string' ||
      entry.platform === '' ||
      !Array.isArray(entry.boardCounts) ||
      entry.boardCounts.some((count) => !Number.isSafeInteger(count) || (count as number) < 0)
    ) {
      fail('rpc_error', `[${window}] segment plan has a malformed platform entry`)
    }
    if (seen.has(entry.platform)) {
      fail('rpc_error', `[${window}] segment plan lists ${entry.platform} twice`)
    }
    seen.add(entry.platform)
    return { platform: entry.platform, boardCounts: entry.boardCounts as number[] }
  })
  return { window, snapshotNow, platforms }
}

/**
 * Cut the plan into calls of at most `rowBudget` expected rows, keeping the
 * plan's platform order (the bundle's score-row order). Consecutive platforms
 * with the same rank limit share a call; a platform above the budget is read
 * in ascending rank windows, the last one open-ended.
 */
export function planPublicationBundleSegments(
  platforms: readonly PublicationBundleSegmentPlanPlatform[],
  perAliasLimitFor: (platform: string) => number,
  rowBudget: number
): PublicationBundleSegment[] {
  requirePositiveSafeInteger(rowBudget, 'rowBudget')
  const segments: PublicationBundleSegment[] = []
  // The open batch is always the last segment, while `batchOpen` is true.
  let batchOpen = false

  for (const { platform, boardCounts } of platforms) {
    const limit = requirePositiveSafeInteger(perAliasLimitFor(platform), `limit of ${platform}`)
    const expectedRows = boardCounts.reduce((sum, count) => sum + Math.min(count, limit), 0)
    if (expectedRows > rowBudget) {
      batchOpen = false
      // Ranks per window so that every board of the platform together stays
      // within the budget (each board has at most one row per rank).
      const width = Math.max(1, Math.floor(rowBudget / Math.max(1, boardCounts.length)))
      const largestBoard = Math.min(limit, Math.max(...boardCounts))
      for (let after = 0; ; after += width) {
        const last = after + width >= largestBoard
        segments.push({
          platforms: [platform],
          rankAfter: after === 0 ? null : after,
          rankUpto: last ? null : after + width,
          perPlatformLimit: limit,
          expectedRows: Math.min(expectedRows, width * boardCounts.length),
        })
        if (last) break
      }
      continue
    }
    const open = batchOpen ? segments[segments.length - 1] : null
    if (open && open.perPlatformLimit === limit && open.expectedRows + expectedRows <= rowBudget) {
      open.platforms.push(platform)
      open.expectedRows += expectedRows
    } else {
      segments.push({
        platforms: [platform],
        rankAfter: null,
        rankUpto: null,
        perPlatformLimit: limit,
        expectedRows,
      })
      batchOpen = true
    }
  }
  return segments
}

/**
 * A text[] parameter for the pg executor, which sends objects and arrays as
 * JSON text (createPgRpcClient): spell it as a PostgreSQL array literal.
 */
export function pgTextArrayLiteral(values: readonly string[] | null): string | null {
  if (values === null) return null
  return `{${values.map((value) => `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`).join(',')}}`
}

function requireArray(value: unknown, label: string, window: Period): unknown[] {
  if (!Array.isArray(value)) fail('rpc_error', `[${window}] ${label} is not an array`)
  return value
}

/**
 * Read one season's bundle in segments on `tx`, which must be a REPEATABLE READ
 * READ ONLY transaction owned by the caller. Returns the merged object-form
 * bundle and the snapshot time; parsing is the caller's (the unchanged strict
 * parse of the one-call read).
 */
export async function readSegmentedPublicationBundle(
  tx: RankPublicationSqlExecutor,
  window: Period,
  options: ReadSegmentedPublicationBundleOptions = {}
): Promise<SegmentedPublicationBundleRead> {
  const perAliasLimitFor = options.perAliasLimitFor ?? (() => SOURCE_PUBLICATION_PER_ALIAS_LIMIT)
  const maxAgeHours = requirePositiveSafeInteger(
    options.maxAgeHours ?? DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
    'maxAgeHours'
  )
  const rowBudget = requirePositiveSafeInteger(
    options.rowBudget ?? SOURCE_PUBLICATION_SEGMENT_ROW_BUDGET,
    'rowBudget'
  )
  const timeoutMs = requirePositiveSafeInteger(
    options.timeoutMs ?? SOURCE_PUBLICATION_RPC_TIMEOUT_MS,
    'timeoutMs'
  )
  const deadlineMs = requirePositiveSafeInteger(
    options.deadlineMs ?? SOURCE_PUBLICATION_SEGMENTED_READ_DEADLINE_MS,
    'deadlineMs'
  )
  const rpc = createPgRpcClient(tx)
  const startedAt = Date.now()
  let calls = 0
  const callMs: number[] = []

  const call = async (rpcName: string, args: Record<string, unknown>): Promise<unknown> => {
    const remaining = deadlineMs - (Date.now() - startedAt)
    if (remaining <= 0) {
      fail('rpc_timeout', `[${window}] segmented bundle read exceeded ${deadlineMs}ms`)
    }
    calls += 1
    let query: AbortableRpcQuery
    try {
      query = callPublicationRpc(rpc, window, rpcName, args)
    } catch (error) {
      if (error instanceof SourcePublicationBundleReaderError) throw error
      fail(
        'rpc_error',
        `[${window}] ${rpcName} call failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    const callStartedAt = Date.now()
    try {
      const response = await runRpcWithTimeout(
        query,
        Math.min(timeoutMs, remaining),
        window,
        rpcName
      )
      return requireRpcData(response, window, rpcName)
    } finally {
      callMs.push(Date.now() - callStartedAt)
    }
  }

  try {
    const plan = parsePlan(
      await call(SOURCE_PUBLICATION_SEGMENT_PLAN_RPC, { p_window: window }),
      window
    )
    const segments = planPublicationBundleSegments(plan.platforms, perAliasLimitFor, rowBudget)

    const scoreRows: unknown[] = []
    const physicalBoards: unknown[] = []
    const readSegment = async (segment: {
      platforms: string[] | null
      excluded: string[] | null
      rankAfter: number | null
      rankUpto: number | null
      perPlatformLimit: number
    }) => {
      const decoded = decodeColumnarScoreBundle(
        await call(SOURCE_PUBLICATION_SEGMENT_RPC, {
          p_window: window,
          p_per_platform_limit: segment.perPlatformLimit,
          p_max_age_hours: maxAgeHours,
          p_platforms: pgTextArrayLiteral(segment.platforms),
          p_excluded_platforms: pgTextArrayLiteral(segment.excluded),
          p_rank_after: segment.rankAfter,
          p_rank_upto: segment.rankUpto,
        })
      )
      if (!isRecord(decoded)) fail('rpc_error', `[${window}] segment is not a bundle`)
      return {
        rows: requireArray(decoded.scoreRows, 'segment scoreRows', window),
        boards: requireArray(decoded.physicalBoards, 'segment physicalBoards', window),
      }
    }

    for (const segment of segments) {
      const { rows, boards } = await readSegment({ ...segment, excluded: null })
      const inSegment = new Set(segment.platforms)
      // A row or board of another platform would be read twice or out of order.
      for (const row of rows) {
        if (!isRecord(row) || typeof row.platform !== 'string' || !inSegment.has(row.platform)) {
          fail('segment_incomplete', `[${window}] a segment returned a row outside its platforms`)
        }
      }
      for (const board of boards) {
        if (
          !isRecord(board) ||
          typeof board.filter_source !== 'string' ||
          !inSegment.has(board.filter_source)
        ) {
          fail('segment_incomplete', `[${window}] a segment returned a board outside its platforms`)
        }
      }
      if (segment.rankAfter !== null && boards.length > 0) {
        fail('segment_incomplete', `[${window}] a later rank window returned physical boards`)
      }
      scoreRows.push(...rows)
      physicalBoards.push(...boards)
    }

    // Anything the bundle's own predicates would read that the plan did not
    // name: must be nothing. (The limit is irrelevant: nothing may come back.)
    const remainder = await readSegment({
      platforms: null,
      excluded: plan.platforms.map((entry) => entry.platform),
      rankAfter: null,
      rankUpto: null,
      perPlatformLimit: SOURCE_PUBLICATION_PER_ALIAS_LIMIT,
    })
    if (remainder.rows.length > 0 || remainder.boards.length > 0) {
      fail(
        'segment_incomplete',
        `[${window}] the segment plan missed ${remainder.rows.length} score row(s) and ${remainder.boards.length} board(s)`
      )
    }

    return {
      bundle: { scoreRows, physicalBoards },
      snapshotNow: plan.snapshotNow,
      segments,
      calls,
      callMs,
      queryMs: Date.now() - startedAt,
    }
  } catch (error) {
    options.onFailedRead?.([...callMs])
    throw error
  }
}
