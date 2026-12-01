import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import {
  DEFAULT_RANK_BOARD,
  partitionByRankBoard,
  RANK_BOARD_MIN_ACTIVE_ROWS,
  RANK_BOARDS_NOT_INSTALLED,
  rankBoardOf,
  rankBoardsBelowMinimum,
  readRankBoardState,
  type RankBoardState,
} from '../rank-boards'

function executor(
  installed: boolean,
  rows: Array<{ split_enabled: boolean; filter_source: string; rank_board: string | null }>
): { tx: RankPublicationSqlExecutor; statements: string[] } {
  const statements: string[] = []
  return {
    statements,
    tx: {
      async query(text) {
        statements.push(text)
        if (text.includes("to_regprocedure('public.arena_rank_board_state(text)')")) {
          return { rows: [{ installed }] as never[], rowCount: 1 }
        }
        if (text.includes('FROM public.arena_rank_board_state($1)')) {
          return { rows: rows as never[], rowCount: rows.length }
        }
        throw new Error(`unexpected query: ${text}`)
      },
    },
  }
}

const SPLIT: RankBoardState = {
  installed: true,
  splitEnabled: true,
  boards: new Map([
    ['binance_futures', 'usd'],
    ['gmx', 'usd'],
    ['bybit_mt5', 'usdx'],
    ['gate_cfd', 'usdx'],
  ]),
}
const OFF: RankBoardState = { installed: true, splitEnabled: false, boards: new Map() }

describe('readRankBoardState', () => {
  it('reports not installed without calling the state function', async () => {
    const { tx, statements } = executor(false, [])
    await expect(readRankBoardState(tx, '90D')).resolves.toBe(RANK_BOARDS_NOT_INSTALLED)
    expect(statements).toHaveLength(1)
  })

  it('reads the split off as one board', async () => {
    const { tx } = executor(true, [
      { split_enabled: false, filter_source: 'binance_futures', rank_board: null },
      { split_enabled: false, filter_source: 'bybit_mt5', rank_board: null },
    ])
    const state = await readRankBoardState(tx, '90D')
    expect(state).toEqual({ installed: true, splitEnabled: false, boards: new Map() })
    expect(rankBoardOf(state, 'bybit_mt5')).toBe(DEFAULT_RANK_BOARD)
  })

  it('reads the board of every expected source when the split is on', async () => {
    const { tx } = executor(true, [
      { split_enabled: true, filter_source: 'binance_futures', rank_board: 'usd' },
      { split_enabled: true, filter_source: 'bybit_mt5', rank_board: 'usdx' },
    ])
    const state = await readRankBoardState(tx, '7D')
    expect(state.splitEnabled).toBe(true)
    expect(rankBoardOf(state, 'binance_futures')).toBe('usd')
    expect(rankBoardOf(state, 'bybit_mt5')).toBe('usdx')
  })

  it('refuses a missing board while the split is on', async () => {
    const { tx } = executor(true, [
      { split_enabled: true, filter_source: 'bybit_mt5', rank_board: null },
    ])
    await expect(readRankBoardState(tx, '90D')).rejects.toThrow('rank board of bybit_mt5')
  })
})

describe('rankBoardOf', () => {
  it('refuses a source without a board while the split is on (no silent third board)', () => {
    expect(() => rankBoardOf(SPLIT, 'unknown_source')).toThrow('has no rank board')
  })
})

describe('partitionByRankBoard', () => {
  const rows = [
    { source: 'bybit_mt5', id: 1 },
    { source: 'binance_futures', id: 2 },
    { source: 'gate_cfd', id: 3 },
    { source: 'gmx', id: 4 },
  ]

  it('is one group with the rows in input order while the split is off', () => {
    expect(partitionByRankBoard(OFF, rows)).toEqual([{ board: 'usd', rows }])
    expect(partitionByRankBoard(RANK_BOARDS_NOT_INSTALLED, rows)).toEqual([{ board: 'usd', rows }])
  })

  it('groups by board, dollar board first, input order kept inside a board', () => {
    expect(partitionByRankBoard(SPLIT, rows)).toEqual([
      { board: 'usd', rows: [rows[1], rows[3]] },
      { board: 'usdx', rows: [rows[0], rows[2]] },
    ])
  })

  it('has no empty group', () => {
    expect(partitionByRankBoard(SPLIT, [rows[1]])).toEqual([{ board: 'usd', rows: [rows[1]] }])
    expect(partitionByRankBoard(SPLIT, [])).toEqual([])
  })
})

describe('rankBoardsBelowMinimum', () => {
  const active = (source: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ source, roi: 10 + i, pnl: 100 }))
  const idle = (source: string, n: number) =>
    Array.from({ length: n }, () => ({ source, roi: 0, pnl: 0 }))

  it('never reports anything while the split is off', () => {
    expect(rankBoardsBelowMinimum(OFF, [], ['bybit_mt5'])).toEqual([])
  })

  it('counts rows with performance only; idle windows and missing metrics do not count', () => {
    const rows = [
      ...active('bybit_mt5', 120),
      ...idle('bybit_mt5', 500),
      { source: 'gate_cfd', roi: null, pnl: 5 },
      ...active('gate_cfd', 79),
    ]
    expect(
      rankBoardsBelowMinimum(SPLIT, rows, ['binance_futures', 'bybit_mt5', 'gate_cfd'])
    ).toEqual([{ board: 'usdx', activeRows: 199, sources: ['bybit_mt5', 'gate_cfd'] }])
    expect(
      rankBoardsBelowMinimum(SPLIT, [...rows, ...active('gate_cfd', 1)], ['bybit_mt5', 'gate_cfd'])
    ).toEqual([])
    expect(RANK_BOARD_MIN_ACTIVE_ROWS).toBe(200)
  })

  it('only counts candidate sources (a stale source is not a candidate)', () => {
    expect(
      rankBoardsBelowMinimum(
        SPLIT,
        [...active('bybit_mt5', 300), ...active('gate_cfd', 50)],
        ['gate_cfd']
      )
    ).toEqual([{ board: 'usdx', activeRows: 50, sources: ['gate_cfd'] }])
  })

  it('never reports the dollar board', () => {
    expect(rankBoardsBelowMinimum(SPLIT, active('gmx', 3), ['gmx', 'binance_futures'])).toEqual([])
  })

  it('honours an explicit minimum (small fixtures)', () => {
    expect(rankBoardsBelowMinimum(SPLIT, active('gate_cfd', 2), ['gate_cfd'], 2)).toEqual([])
    expect(rankBoardsBelowMinimum(SPLIT, active('gate_cfd', 2), ['gate_cfd'], 3)).toEqual([
      { board: 'usdx', activeRows: 2, sources: ['gate_cfd'] },
    ])
  })
})
