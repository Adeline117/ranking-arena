import React from 'react'
import { render, screen } from '@testing-library/react'

jest.mock('next/dynamic', () => () => () => null)
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: null } }) } },
}))
const LABELS: Record<string, string> = {
  rankedOnArena: 'Ranked #{rank} on Arena {period}',
  days7: '7D',
  days30: '30D',
  days90: '90D',
}
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => LABELS[key] ?? key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('../TraderHeaderBadges', () => ({ TraderHeaderBadges: () => null }))
jest.mock('../TraderHeaderAvatar', () => ({ TraderHeaderAvatar: () => null }))
jest.mock('../TraderHeaderActions', () => ({ TraderHeaderActions: () => null }))

import TraderHeader from '../TraderHeader'

const props = { handle: 'k', traderId: 'k', source: 'kucoin' }

// #1409: `rank` is the place on Arena's cross-exchange board, not within the
// exchange; it read "Ranked 3,677 on KuCoin" with 106 KuCoin traders.
describe('TraderHeader rank line', () => {
  it('names the Arena board and the headline window, not the exchange', () => {
    render(<TraderHeader {...props} rank={3677} headlineWindow="30d" />)
    expect(screen.getByText(/Ranked #3,677 on Arena 30D/)).toBeInTheDocument()
    expect(screen.queryByText(/on KuCoin/)).not.toBeInTheDocument()
  })

  it('defaults to the 90D board', () => {
    render(<TraderHeader {...props} rank={12} />)
    expect(screen.getByText(/Ranked #12 on Arena 90D/)).toBeInTheDocument()
  })

  it('names the USDx board, whose ranks restart at 1', () => {
    render(<TraderHeader {...props} rank={5} rankBoard="usdx" />)
    expect(screen.getByText(/Ranked #5 on Arena 90D USDx/)).toBeInTheDocument()
  })
})
