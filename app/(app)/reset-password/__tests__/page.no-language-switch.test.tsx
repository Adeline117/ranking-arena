/**
 * #908 group 9: the nav bar already carries the language switcher, so the
 * reset-password card does not repeat one; and /about never leaves a single
 * feature card alone on the last row.
 */
import { render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({ data: { session: null } }),
      getUser: jest.fn().mockResolvedValue({ data: { user: null } }),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
  },
}))
jest.mock('@/lib/auth/token-refresh', () => ({
  tokenRefreshCoordinator: { getValidToken: jest.fn() },
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'zh', setLanguage: jest.fn(), t: (key: string) => key }),
}))
jest.mock('@/app/components/layout/Footer', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/hooks/useProductFacts', () => ({
  useProductFacts: () => ({ rankedTraderCount: null, sourceBoardCount: null }),
}))

import ResetPasswordPage from '../page'
import AboutPageClient from '@/app/(app)/(legal)/about/AboutPageClient'

describe('reset-password card', () => {
  it('has no language switch of its own', async () => {
    render(<ResetPasswordPage />)

    // The form itself is there…
    expect(await screen.findByRole('textbox')).toBeInTheDocument()
    // …without the 中文 / EN pair.
    expect(screen.queryByRole('button', { name: 'chinese' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'EN' })).not.toBeInTheDocument()
  })
})

describe('/about core features', () => {
  it('lets the odd last card take the whole row instead of sitting alone', () => {
    render(<AboutPageClient />)

    const cards = screen.getAllByTestId('about-feature-card')
    expect(cards.length % 2).toBe(1)
    const last = cards[cards.length - 1]
    expect(last.style.gridColumn).toBe('1 / -1')
    cards.slice(0, -1).forEach((card) => expect(card.style.gridColumn).toBe(''))
  })
})
