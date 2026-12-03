'use client'

import { createContext, useContext } from 'react'
import { DEFAULT_RANK_BOARD, type RankBoard } from '@/lib/rankings/rank-board'

/**
 * The rank board the ranking table is showing (#728). Row cells read it to
 * label money in the board's unit (USDx on the USDx board). Default: the
 * dollar board, i.e. what every table showed before rank boards existed.
 */
export const RankBoardContext = createContext<RankBoard>(DEFAULT_RANK_BOARD)

export function useRankBoard(): RankBoard {
  return useContext(RankBoardContext)
}
