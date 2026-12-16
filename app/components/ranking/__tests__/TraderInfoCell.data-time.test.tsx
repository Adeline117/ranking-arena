import { render } from '@testing-library/react'
import { TraderInfoCell } from '../TraderInfoCell'
import type { Trader } from '../RankingTableTypes'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

const SOURCE_WATERMARK = '2026-12-15T10:00:00.000Z'
const ROW_DATA_TIME = '2026-12-14T08:00:00.000Z'

const trader: Trader = {
  id: 'row-1',
  handle: 'Row',
  source: 'mexc',
  roi: 12,
  pnl: 300,
  win_rate: 55,
  trades_count: 40,
  followers: 0,
  arena_score: 70,
  rank: 3,
  source_as_of: SOURCE_WATERMARK,
}

const sourceInfo = { exchange: 'MEXC', type: 'Futures', typeColor: '#888' } as never

function rowTime(overrides: Partial<Trader>) {
  const { container } = render(
    <TraderInfoCell
      trader={{ ...trader, ...overrides }}
      rank={3}
      displayName="Row"
      isAddress={false}
      traderHandle="Row"
      sourceInfo={sourceInfo}
      searchQuery=""
      language="en"
      tradingStyleInfo={null}
    />
  )
  return container.querySelector('time')
}

describe('desktop ranking row data time (#1199)', () => {
  it("shows a derived period's own data time (#1373)", () => {
    expect(rowTime({ data_as_of: ROW_DATA_TIME, period_derived: true })).toHaveAttribute(
      'datetime',
      ROW_DATA_TIME
    )
  })

  it('shows the source watermark on a native period even with an older data time (#1373)', () => {
    expect(rowTime({ data_as_of: ROW_DATA_TIME })).toHaveAttribute('datetime', SOURCE_WATERMARK)
    expect(rowTime({ data_as_of: ROW_DATA_TIME, period_derived: false })).toHaveAttribute(
      'datetime',
      SOURCE_WATERMARK
    )
  })

  it('falls back to the source watermark when the row has no data time', () => {
    expect(rowTime({ data_as_of: null })).toHaveAttribute('datetime', SOURCE_WATERMARK)
    expect(rowTime({})).toHaveAttribute('datetime', SOURCE_WATERMARK)
  })

  it('shows no time when neither is known', () => {
    expect(rowTime({ data_as_of: null, source_as_of: null })).toBeNull()
  })
})
