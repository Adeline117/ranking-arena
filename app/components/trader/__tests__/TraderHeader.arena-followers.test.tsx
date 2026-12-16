import React from 'react'
import { render, screen } from '@testing-library/react'

jest.mock('next/dynamic', () => () => () => null)
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: null } }) } },
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('../TraderHeaderBadges', () => ({ TraderHeaderBadges: () => null }))
jest.mock('../TraderHeaderAvatar', () => ({ TraderHeaderAvatar: () => null }))
jest.mock('../TraderHeaderActions', () => ({ TraderHeaderActions: () => null }))

import TraderHeader from '../TraderHeader'

const props = { handle: 'whale', traderId: 'whale', source: 'bybit' }

// T5: on the serving route the published Arena follower count reaches the
// header only after the client loads serving data, i.e. after first render.
describe('TraderHeader Arena follower count', () => {
  it('shows a count that arrives after the header mounted', () => {
    const view = render(<TraderHeader {...props} />)
    expect(screen.queryByText(/arenaFollowers/)).not.toBeInTheDocument()

    view.rerender(<TraderHeader {...props} followers={42} />)

    expect(screen.getByText(/42 arenaFollowers/)).toBeInTheDocument()
  })

  it('uses the singular label for exactly one follower (#1351)', () => {
    const view = render(<TraderHeader {...props} followers={1} />)
    expect(screen.getByText(/1 arenaFollowerSingular/)).toBeInTheDocument()

    view.rerender(<TraderHeader {...props} followers={2} />)
    expect(screen.getByText(/2 arenaFollowers/)).toBeInTheDocument()
  })

  it('shows nothing for a zero count', () => {
    render(<TraderHeader {...props} followers={0} />)
    expect(screen.queryByText(/arenaFollowers/)).not.toBeInTheDocument()
  })
})
