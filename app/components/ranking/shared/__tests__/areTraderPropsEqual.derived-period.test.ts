import { areTraderPropsEqual } from '../TraderDisplay'
import type { Trader } from '../../RankingTableTypes'

const trader = { id: 't-1', source: 'btcc', roi: 10, arena_score: 50, followers: 0 } as Trader

describe('areTraderPropsEqual — derived-period marker (#1344)', () => {
  it('re-renders a row when only its derived-period flag changes', () => {
    const props = (t: Trader) => ({ trader: t, rank: 1, language: 'en' })
    expect(
      areTraderPropsEqual(
        props({ ...trader, period_derived: false }),
        props({ ...trader, period_derived: true })
      )
    ).toBe(false)
    expect(
      areTraderPropsEqual(
        props({ ...trader, period_derived: true }),
        props({ ...trader, period_derived: true })
      )
    ).toBe(true)
  })
})
