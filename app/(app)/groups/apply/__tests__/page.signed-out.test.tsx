/**
 * #908 group 6: a signed-out visitor on /groups/apply sees the same login card
 * as /saved and /watchlist (title + reason + one login link that returns here).
 */
import { render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  redirect: jest.fn(),
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/lib/features', () => ({ features: { social: true } }))
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({
    accessToken: null,
    email: null,
    sessionGeneration: 1,
    userId: null,
    viewerKey: 'anon',
  }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) =>
      (
        ({
          loginRequired: 'Login required',
          groupApplyLoginRequired: 'Log in to apply to create a group',
          login: 'Log in',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('@/lib/hooks/useUnsavedChangesGuard', () => ({ useUnsavedChangesGuard: jest.fn() }))
jest.mock('@/lib/api/client', () => ({ authedFetch: jest.fn() }))
jest.mock('@/lib/auth/token-refresh', () => ({
  tokenRefreshCoordinator: { getValidToken: jest.fn() },
}))
jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn() },
}))
jest.mock('../components/AvatarUploadSection', () => ({ AvatarUploadSection: () => null }))
jest.mock('../components/RoleNameSettings', () => ({ RoleNameSettings: () => null }))

import ApplyGroupPage from '../page'

describe('/groups/apply signed out', () => {
  it('shows the shared login card with a link that returns to the form', () => {
    render(<ApplyGroupPage />)

    expect(screen.getByText('Login required')).toBeInTheDocument()
    expect(screen.getByText('Log in to apply to create a group')).toBeInTheDocument()
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveTextContent('Log in')
    expect(links[0]).toHaveAttribute('href', '/login?returnUrl=/groups/apply')
    // No form controls for someone who cannot submit.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})
