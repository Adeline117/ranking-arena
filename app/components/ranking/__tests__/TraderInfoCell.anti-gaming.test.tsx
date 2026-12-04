import { render, screen } from '@testing-library/react'
import { TraderInfoCell } from '../TraderInfoCell'
import type { Trader } from '../RankingTableTypes'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

const trader: Trader = {
  id: 'flagged-1',
  handle: 'Flagged',
  source: 'binance_futures',
  roi: 71.3,
  pnl: 3300,
  win_rate: 98.2,
  trades_count: 240,
  followers: 0,
  arena_score: 100,
  rank: 1,
}

const sourceInfo = { exchange: 'Binance', type: 'Futures', typeColor: '#888' } as never

function renderCell(overrides: Partial<Trader> = {}) {
  return render(
    <TraderInfoCell
      trader={{ ...trader, ...overrides }}
      rank={1}
      displayName="Flagged"
      isAddress={false}
      traderHandle="Flagged"
      sourceInfo={sourceInfo}
      searchQuery=""
      language="en"
      tradingStyleInfo={null}
    />
  )
}

describe('ranking row anti-gaming warning (#907)', () => {
  it('shows the warning with a visible label and the full reason as its name', () => {
    renderCell({ anti_gaming_flags: ['implausible_win_rate'] })

    const badge = screen.getByRole('img', { name: 'antiGamingWinRateTip' })
    expect(badge).toHaveTextContent('antiGamingWinRateLabel')
    expect(badge).toHaveAttribute('title', 'antiGamingWinRateTip')
  })

  it('shows no warning on an unflagged row', () => {
    renderCell()

    expect(screen.queryByText('antiGamingWinRateLabel')).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'antiGamingWinRateTip' })).not.toBeInTheDocument()
  })
})
