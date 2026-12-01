import {
  applyRankBoardFilter,
  DEFAULT_RANK_BOARD,
  DOLLAR_BOARD_FILTER,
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
})
