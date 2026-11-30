/**
 * Staging validation (spec §5.2): zod schema + per-source required fields.
 * A row failing validation is quarantined (arena.staging_rejects), never
 * silently NULLed. Pure module — no I/O.
 */

import type { ParsedHeadlineMetricSources, ParsedLeaderboardRow, ParsedStats } from '../core/types'
import { parsedLeaderboardRowSchema, parsedStatsSchema } from '../core/schemas'

export interface RejectedRow {
  reason: string
  payload: unknown
}

export interface ValidationResult<T> {
  valid: T[]
  rejects: RejectedRow[]
}

/**
 * One stats metric a kept block lost to the range bound below: the source
 * reported a value outside [0, 100] and the stored value is NULL. Returned so
 * the caller can count and record it instead of dropping it unseen.
 */
export interface NulledStatMetric {
  timeframe: ParsedStats['timeframe']
  /** Score-input metric name (arena.profile_attestable_metrics vocabulary). */
  metric: 'mdd' | 'win_rate'
  /** The value the source reported. */
  value: number
}

export interface StatsValidationResult extends ValidationResult<ParsedStats> {
  nulledMetrics: NulledStatMetric[]
}

/**
 * Normalize physically-impossible metric values so source garbage never persists
 * in the serving layer (arena.trader_stats / leaderboard_entries). This is NOT
 * the "silent NULL" the header warns against — whole rows are still kept and the
 * immutable raw payload stays in arena.raw_objects for re-parse. We only bound
 * individual metrics to their canonical ranges so every downstream reader gets
 * clean data without re-defending. Roots out e.g. a KuCoin broken
 * thirtyDayPnlRatio (2.19e9 %) or an exchange-reported MDD of 140665%.
 *   roi      -> clamp to [-10000, 10000]  (matches arena.score_inputs)
 *   mdd      -> NULL when outside [0, 100] (definitional max drawdown)
 *   win_rate -> NULL when outside [0, 100] (definitional)
 */
function clampRoi(v: number | null | undefined): number | null {
  return v == null ? null : Math.max(-10000, Math.min(10000, v))
}
function boundPct(v: number | null | undefined): number | null {
  return v == null || v < 0 || v > 100 ? null : v
}

function exactHeadlineMetricSources(
  row: ParsedLeaderboardRow,
  roi: number | null,
  winRate: number | null,
  mdd: number | null
): ParsedHeadlineMetricSources | undefined {
  if (!row.headlineMetricSources) return undefined
  const sources = { ...row.headlineMetricSources }
  if (roi !== row.headlineRoi) delete sources.roi
  if (winRate !== row.headlineWinRate) delete sources.win_rate
  if (mdd !== (row.headlineMdd ?? null)) delete sources.mdd
  return Object.keys(sources).length > 0 ? sources : undefined
}

/**
 * Called once for every kept row of a source that ranks one row per identity
 * (an exhaustion declaration with identity_merge): `merged` are the other
 * valid rows of the same exchangeTraderId, which the dedupe drops. Returns the
 * row to keep (e.g. with the merge recorded in headlineExtras). The choice of
 * row is not the callback's: the dedupe always keeps the best (lowest) rank.
 */
export type LeaderboardIdentityMergeAnnotation = (
  kept: ParsedLeaderboardRow,
  merged: readonly ParsedLeaderboardRow[]
) => ParsedLeaderboardRow

/**
 * Validate + dedupe leaderboard rows.
 * requiredFields: sources.meta.required_fields — fields that must be
 * non-null for THIS source (e.g. Binance profiles must yield ROI+PnL).
 */
export function validateLeaderboardRows(
  rows: ParsedLeaderboardRow[],
  requiredFields: Array<keyof ParsedLeaderboardRow> = [],
  options: { annotateIdentityMerge?: LeaderboardIdentityMergeAnnotation } = {}
): ValidationResult<ParsedLeaderboardRow> {
  const valid: ParsedLeaderboardRow[] = []
  const rejects: RejectedRow[] = []
  const seen = new Map<string, ParsedLeaderboardRow>()
  const dropped = new Map<string, ParsedLeaderboardRow[]>()

  for (const row of rows) {
    const parsed = parsedLeaderboardRowSchema.safeParse(row)
    if (!parsed.success) {
      rejects.push({ reason: `zod:${parsed.error.issues[0]?.message}`, payload: row })
      continue
    }
    const missing = requiredFields.find((f) => row[f] === null || row[f] === undefined)
    if (missing) {
      rejects.push({ reason: `missing_required_field:${String(missing)}`, payload: row })
      continue
    }
    // Dedupe within one crawl: keep the better (lower) rank.
    const existing = seen.get(row.exchangeTraderId)
    if (!existing || row.rank < existing.rank) {
      seen.set(row.exchangeTraderId, row)
      if (existing) pushDropped(dropped, existing)
    } else {
      pushDropped(dropped, row)
    }
  }

  for (const seenRow of seen.values()) {
    const row = options.annotateIdentityMerge
      ? options.annotateIdentityMerge(seenRow, dropped.get(seenRow.exchangeTraderId) ?? [])
      : seenRow
    const headlineRoi = clampRoi(row.headlineRoi)
    const headlineWinRate = boundPct(row.headlineWinRate)
    const headlineMdd = boundPct(row.headlineMdd)
    valid.push({
      ...row,
      headlineRoi,
      headlineWinRate,
      headlineMdd,
      headlineMetricSources: exactHeadlineMetricSources(
        row,
        headlineRoi,
        headlineWinRate,
        headlineMdd
      ),
    })
  }
  valid.sort((a, b) => a.rank - b.rank)
  return { valid, rejects }
}

function pushDropped(dropped: Map<string, ParsedLeaderboardRow[]>, row: ParsedLeaderboardRow) {
  const list = dropped.get(row.exchangeTraderId)
  if (list) list.push(row)
  else dropped.set(row.exchangeTraderId, [row])
}

/** Validate per-timeframe stats blocks (Tier B/C profile crawls). */
export function validateStats(
  stats: ParsedStats[],
  requiredFields: Array<keyof ParsedStats> = []
): StatsValidationResult {
  const valid: ParsedStats[] = []
  const rejects: RejectedRow[] = []
  const nulledMetrics: NulledStatMetric[] = []

  for (const block of stats) {
    const parsed = parsedStatsSchema.safeParse(block)
    if (!parsed.success) {
      rejects.push({ reason: `zod:${parsed.error.issues[0]?.message}`, payload: block })
      continue
    }
    const missing = requiredFields.find((f) => block[f] === null || block[f] === undefined)
    if (missing) {
      rejects.push({ reason: `missing_required_field:${String(missing)}`, payload: block })
      continue
    }
    // Invariant: winning positions can never exceed total positions. When a
    // source returns garbage that violates it (seen on mexc_futures), we can't
    // tell which count is wrong — null the offending winPositions rather than
    // fabricate, so the impossible value never reaches serving.
    const winPositions =
      block.winPositions !== null &&
      block.totalPositions !== null &&
      block.winPositions > block.totalPositions
        ? null
        : block.winPositions
    const mdd = boundPct(block.mdd)
    const winRate = boundPct(block.winRate)
    if (block.mdd != null && mdd === null) {
      nulledMetrics.push({ timeframe: block.timeframe, metric: 'mdd', value: block.mdd })
    }
    if (block.winRate != null && winRate === null) {
      nulledMetrics.push({ timeframe: block.timeframe, metric: 'win_rate', value: block.winRate })
    }
    valid.push({
      ...block,
      roi: clampRoi(block.roi),
      mdd,
      winRate,
      winPositions,
    })
  }
  return { valid, rejects, nulledMetrics }
}

/**
 * Cross-check (spec §5.3): headline board ROI must match profile ROI for
 * the same timeframe within tolerance — catches stale caches and
 * wrong-timeframe clicks. Returns null when either side is missing.
 */
/**
 * Board and profile ROI describe the same window only when they were read at
 * nearly the same moment. A live window's ROI includes unrealized PnL and
 * moves between reads, and the board the cohort comes from may be up to 72
 * hours older than the profile capture (blofin: board 2.14% vs profile 1.84%
 * in production, read hours apart). Beyond this gap the two are not compared.
 */
export const ROI_CROSS_CHECK_MAX_GAP_MS = 30 * 60 * 1000

/** True when two capture times are close enough to compare their ROI. */
export function roiCrossCheckComparable(
  boardScrapedAt: string | null | undefined,
  profileScrapedAt: string,
  maxGapMs = ROI_CROSS_CHECK_MAX_GAP_MS
): boolean {
  if (!boardScrapedAt) return false
  const board = Date.parse(boardScrapedAt)
  const profile = Date.parse(profileScrapedAt)
  if (!Number.isFinite(board) || !Number.isFinite(profile)) return false
  return Math.abs(profile - board) <= maxGapMs
}

export function roiCrossCheckOk(
  headlineRoi: number | null,
  profileRoi: number | null,
  tolerancePct = 5
): boolean | null {
  if (headlineRoi === null || profileRoi === null) return null
  const scale = Math.max(Math.abs(headlineRoi), Math.abs(profileRoi), 1)
  return (Math.abs(headlineRoi - profileRoi) / scale) * 100 <= tolerancePct
}
