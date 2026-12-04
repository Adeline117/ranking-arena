import { fireEvent, render, screen } from '@testing-library/react'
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
  it('stays icon-only, with the reason as its hover title and accessible name', () => {
    renderCell({ anti_gaming_flags: ['implausible_win_rate'] })

    const badge = screen.getByRole('img', { name: 'antiGamingWinRateTip' })
    expect(badge).toHaveAttribute('title', 'antiGamingWinRateTip')
    // No visible label: a flagged row must be as tall as every other row.
    expect(badge).toHaveTextContent('')
    expect(screen.queryByText('antiGamingWinRateLabel')).not.toBeInTheDocument()
  })

  it('is keyboard reachable and shows the reason while focused', () => {
    renderCell({ anti_gaming_flags: ['implausible_win_rate'] })
    const badge = screen.getByRole('img', { name: 'antiGamingWinRateTip' })

    expect(badge).toHaveAttribute('tabindex', '0')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    fireEvent.focus(badge)
    expect(screen.getByRole('tooltip')).toHaveTextContent('antiGamingWinRateTip')

    fireEvent.blur(badge)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('shows no warning on an unflagged row', () => {
    renderCell()

    expect(screen.queryByRole('img', { name: 'antiGamingWinRateTip' })).not.toBeInTheDocument()
  })
})
