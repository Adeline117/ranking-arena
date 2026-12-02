/**
 * Rank boards (#728, owner decision D4): USDx-denominated sources are ranked
 * and scored apart from the dollar (USDT / USDC / USD) sources.
 *
 * The database owns the split. `public.arena_rank_board_state(season)`
 * (20261130114329) reports whether the split is on and the board of every
 * source the season expects, from the same function the rerank uses to stamp
 * `leaderboard_ranks.rank_board` and number rank per (season, board). This
 * module only decides how the publisher scores: one Arena Score cohort per
 * board, so a percentile is never taken across denominations.
 *
 * With the migration absent or the split off there is exactly one cohort and
 * the scorer receives exactly the rows it received before this module existed.
 */
import type { RankPublicationSqlExecutor } from './pg-rpc-client'
import { isIdleWindowRow } from './score-traders'
import type { TraderRow } from './trader-row'

/** The board every source belongs to while the split is off. */
export const DEFAULT_RANK_BOARD = 'usd'

/**
 * A non-default board whose rows with performance (not an idle window) number
 * fewer than this is not published this round: its sources are isolated with
 * RANK_BOARD_BELOW_MINIMUM_REASON instead of being merged into the dollar
 * board. 11-26 ruling of the launch lead, from a subsample test on the 11-25
 * export (rank correlation >= 0.98 at 200 rows); not a theoretical bound.
 */
export const RANK_BOARD_MIN_ACTIVE_ROWS = 200
export const RANK_BOARD_BELOW_MINIMUM_REASON = 'rank_board_below_minimum'

export interface RankBoardState {
  /** 20261130114329 is installed (arena_rank_board_state exists). */
  installed: boolean
  /** The database split is on (20261130114330 applied). */
  splitEnabled: boolean
  /** filter_source -> board, for the season's expected sources (split on only). */
  boards: ReadonlyMap<string, string>
}

export const RANK_BOARDS_NOT_INSTALLED: RankBoardState = Object.freeze({
  installed: false,
  splitEnabled: false,
  boards: new Map<string, string>(),
})

/**
 * Read the split and the boards inside the publication transaction. A
 * misconfigured registry makes the database function raise; that error
 * propagates and the publication rolls back, exactly as the rerank would.
 */
export async function readRankBoardState(
  tx: RankPublicationSqlExecutor,
  season: string
): Promise<RankBoardState> {
  const probe = await tx.query<{ installed: boolean }>(
    `SELECT pg_catalog.to_regprocedure('public.arena_rank_board_state(text)') IS NOT NULL
         AS installed`
  )
  if (probe.rows[0]?.installed !== true) return RANK_BOARDS_NOT_INSTALLED
  const state = await tx.query<{
    split_enabled: boolean
    filter_source: string
    rank_board: string | null
  }>(
    `SELECT state.split_enabled, state.filter_source, state.rank_board
       FROM public.arena_rank_board_state($1) AS state`,
    [season]
  )
  const splitEnabled = state.rows.some((row) => row.split_enabled === true)
  const boards = new Map<string, string>()
  if (splitEnabled) {
    for (const row of state.rows) {
      if (typeof row.rank_board !== 'string' || row.rank_board.length === 0) {
        throw new Error(`rank board of ${row.filter_source} is missing while the split is on`)
      }
      boards.set(row.filter_source, row.rank_board)
    }
  }
  return { installed: true, splitEnabled, boards }
}

/** The board of a source; DEFAULT_RANK_BOARD while the split is off. */
export function rankBoardOf(state: RankBoardState, source: string): string {
  if (!state.splitEnabled) return DEFAULT_RANK_BOARD
  const board = state.boards.get(source)
  if (board === undefined) {
    throw new Error(`source ${source} has no rank board while the split is on`)
  }
  return board
}

/**
 * Group rows by board, boards in a fixed order (default board first, then by
 * name), rows in their input order. One group while the split is off.
 */
export function partitionByRankBoard<Row extends { source: string }>(
  state: RankBoardState,
  rows: readonly Row[]
): Array<{ board: string; rows: Row[] }> {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const board = rankBoardOf(state, row.source)
    const group = groups.get(board)
    if (group) group.push(row)
    else groups.set(board, [row])
  }
  return [...groups.entries()]
    .sort(([left], [right]) =>
      left === DEFAULT_RANK_BOARD ? -1 : right === DEFAULT_RANK_BOARD ? 1 : left < right ? -1 : 1
    )
    .map(([board, groupRows]) => ({ board, rows: groupRows }))
}

/** A row that has performance to rank: ROI and PnL present, not an idle window. */
function isActiveRow(row: Pick<TraderRow, 'roi' | 'pnl'>): boolean {
  return (
    typeof row.roi === 'number' &&
    Number.isFinite(row.roi) &&
    typeof row.pnl === 'number' &&
    Number.isFinite(row.pnl) &&
    !isIdleWindowRow({ roi: row.roi, pnl: row.pnl })
  )
}

/**
 * Non-default boards with fewer active rows than `minimum` among `rows`
 * (the fresh candidates of the season), with their sources. The default
 * board is never reported here: whether it publishes is decided by the
 * existing season rules (isolation ratio, core sources, row bounds).
 */
export function rankBoardsBelowMinimum(
  state: RankBoardState,
  rows: readonly Pick<TraderRow, 'source' | 'roi' | 'pnl'>[],
  sources: readonly string[],
  minimum: number = RANK_BOARD_MIN_ACTIVE_ROWS
): Array<{ board: string; activeRows: number; sources: string[] }> {
  if (!state.splitEnabled) return []
  const active = new Map<string, number>()
  const sourcesByBoard = new Map<string, string[]>()
  for (const source of sources) {
    const board = rankBoardOf(state, source)
    if (board === DEFAULT_RANK_BOARD) continue
    active.set(board, active.get(board) ?? 0)
    sourcesByBoard.set(board, [...(sourcesByBoard.get(board) ?? []), source])
  }
  const candidateSources = new Set(sources)
  for (const row of rows) {
    if (!candidateSources.has(row.source) || !isActiveRow(row)) continue
    const board = rankBoardOf(state, row.source)
    if (active.has(board)) active.set(board, (active.get(board) ?? 0) + 1)
  }
  return [...active.entries()]
    .filter(([, count]) => count < minimum)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([board, activeRows]) => ({
      board,
      activeRows,
      sources: [...(sourcesByBoard.get(board) ?? [])].sort(),
    }))
}
