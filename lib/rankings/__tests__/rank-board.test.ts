import {
  applyRankBoardFilter,
  compareAcrossRankBoards,
  DEFAULT_RANK_BOARD,
  DOLLAR_BOARD_FILTER,
  formatPnlOnBoard,
  formatRankOnBoard,
  parseRankBoard,
  rankBoardOfRow,
} from '../rank-board'

function recorder() {
  const calls: Array<[string, ...unknown[]]> = []
  const query = {
    eq(column: string, value: string) {
      calls.push(['eq', column, value])
      return query
    },
    or(filters: string) {
      calls.push(['or', filters])
      return query
    },
  }
  return { query, calls }
}

describe('rank board read helpers (#728)', () => {
  it('defaults to the dollar board for anything but an exact board name', () => {
    expect(DEFAULT_RANK_BOARD).toBe('usd')
    expect(parseRankBoard('usdx')).toBe('usdx')
    for (const value of [undefined, null, '', 'USDX', 'eur', 'usd']) {
      expect(parseRankBoard(value)).toBe('usd')
    }
  })

  it('the dollar board includes rows of a publication that is not split', () => {
    const { query, calls } = recorder()
    applyRankBoardFilter(query, 'usd')
    expect(calls).toEqual([['or', DOLLAR_BOARD_FILTER]])
    expect(DOLLAR_BOARD_FILTER).toBe('rank_board.is.null,rank_board.eq.usd')
  })

  it('the USDx board is only rows stamped usdx', () => {
    const { query, calls } = recorder()
    applyRankBoardFilter(query, 'usdx')
    expect(calls).toEqual([['eq', 'rank_board', 'usdx']])
  })

  it('maps a served row to its board', () => {
    expect(rankBoardOfRow({ rank_board: 'usdx' })).toBe('usdx')
    expect(rankBoardOfRow({ rank_board: 'usd' })).toBe('usd')
    expect(rankBoardOfRow({ rank_board: null })).toBe('usd')
    expect(rankBoardOfRow({})).toBe('usd')
  })

  it('labels a USDx rank so two rank 1s never read as the same claim', () => {
    expect(formatRankOnBoard(1, 'usd')).toBe('#1')
    expect(formatRankOnBoard(1, null)).toBe('#1')
    expect(formatRankOnBoard(1, 'usdx')).toBe('USDx #1')
  })

  it('shows USDx money in USDx, dollar money unchanged', () => {
    expect(formatPnlOnBoard('+$1.2K', 'usd')).toBe('+$1.2K')
    expect(formatPnlOnBoard('+$1.2K', null)).toBe('+$1.2K')
    expect(formatPnlOnBoard('+$1.2K', 'usdx')).toBe('+1.2K USDx')
    expect(formatPnlOnBoard('-$3.00', 'usdx')).toBe('-3.00 USDx')
    expect(formatPnlOnBoard('—', 'usdx')).toBe('—')
  })

  it('never compares across boards: dollar board first, then USDx', () => {
    const items = [
      { id: 'x1', rank_board: 'usdx', rank: 1 },
      { id: 'u2', rank_board: 'usd', rank: 2 },
      { id: 'n1', rank_board: null, rank: 1 },
      { id: 'x2', rank_board: 'usdx', rank: 2 },
    ]
    const sorted = [...items].sort((a, b) =>
      compareAcrossRankBoards(a, b, rankBoardOfRow, (x, y) => x.rank - y.rank)
    )
    expect(sorted.map((item) => item.id)).toEqual(['n1', 'u2', 'x1', 'x2'])
  })
})
