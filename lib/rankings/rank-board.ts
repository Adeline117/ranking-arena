/**
 * Rank boards on the public read path (#728, owner decision D4).
 *
 * `public_ranked_leaderboard.rank_board` (migration 20261130114329):
 *   - NULL   the season's serving publication is not split: rank is
 *            season-global across every denomination (the state before and
 *            right after the migration, and after a rollback of the split).
 *   - 'usd'  USDT / USDC / USD sources, rank numbered within this board.
 *   - 'usdx' USDx sources (bybit_mt5, gate_cfd), rank numbered within it.
 *
 * Every list that orders or pages by `rank` or compares `arena_score` must
 * read ONE board: two boards each have a rank 1, and their scores are
 * percentiles of different cohorts. The dollar board is the default and, for
 * a publication that is not split, is every row, i.e. exactly the list served
 * before rank boards existed.
 */

export const RANK_BOARDS = ['usd', 'usdx'] as const
export type RankBoard = (typeof RANK_BOARDS)[number]
export const DEFAULT_RANK_BOARD: RankBoard = 'usd'

/** Denomination shown for a board's money values. */
export const RANK_BOARD_CURRENCY: Record<RankBoard, 'USD' | 'USDx'> = {
  usd: 'USD',
  usdx: 'USDx',
}

export function isRankBoard(value: unknown): value is RankBoard {
  return value === 'usd' || value === 'usdx'
}

/** URL / query value -> board; anything but an exact board name is the default. */
export function parseRankBoard(value: unknown): RankBoard {
  return isRankBoard(value) ? value : DEFAULT_RANK_BOARD
}

/** PostgREST `or` expression selecting the dollar board, split or not. */
export const DOLLAR_BOARD_FILTER = 'rank_board.is.null,rank_board.eq.usd'

interface RankBoardFilterable<Q> {
  eq(column: string, value: string): Q
  or(filters: string): Q
}

/**
 * Restrict a public_ranked_leaderboard query to one board. Requires the
 * `rank_board` column (20261130114329): deploy only after that migration.
 */
export function applyRankBoardFilter<Q extends RankBoardFilterable<Q>>(
  query: Q,
  board: RankBoard
): Q {
  return board === 'usdx' ? query.eq('rank_board', 'usdx') : query.or(DOLLAR_BOARD_FILTER)
}

/** The board a served row belongs to (NULL = not split = the dollar board). */
export function rankBoardOfRow(row: { rank_board?: unknown }): RankBoard {
  return row.rank_board === 'usdx' ? 'usdx' : DEFAULT_RANK_BOARD
}

/**
 * A rank as shown next to one trader: "#N" on the dollar board (and for a
 * publication that is not split), "USDx #N" on the USDx board, so two rank-1
 * traders of different boards never read as the same claim.
 */
export function formatRankOnBoard(rank: number, board: RankBoard | null | undefined): string {
  return board === 'usdx' ? `USDx #${rank}` : `#${rank}`
}

/**
 * PnL text for a board: the existing `formatPnL` ("+$1.2K") on the dollar
 * board; the same number with the USDx unit and no "$" on the USDx board
 * ("+1.2K USDx"). `formatPnL` is passed in to keep this module free of UI
 * formatting imports.
 */
export function formatPnlOnBoard(formatted: string, board: RankBoard | null | undefined): string {
  if (board !== 'usdx' || !formatted.includes('$')) return formatted
  return `${formatted.replace('$', '')} USDx`
}

/**
 * Order for lists that mix boards (watchlist, following): the dollar board
 * first, then the USDx board; `within` decides inside a board. Ranks, scores
 * and PnL are never compared across boards.
 */
export function compareAcrossRankBoards<T>(
  left: T,
  right: T,
  boardOf: (item: T) => RankBoard,
  within: (left: T, right: T) => number
): number {
  const leftBoard = boardOf(left)
  const rightBoard = boardOf(right)
  if (leftBoard !== rightBoard) return leftBoard === DEFAULT_RANK_BOARD ? -1 : 1
  return within(left, right)
}
