/**
 * #908 group 6: contact entries must work without an account. The support card
 * (/help) and the /about contact block both offer the support mailbox — the
 * same address the footer uses.
 */
import { render, screen, waitFor } from '@testing-library/react'
import { SUPPORT_EMAIL } from '@/lib/constants/urls'

const mockGetUser = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: () => mockGetUser(), getSession: jest.fn() } },
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) =>
      (
        ({
          contactSupport: 'Contact support',
          sendMessageToContactUs: 'Send us a message',
          aboutContactLink: 'Send a message',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))
// The help page's <style jsx> compiles to this module, which jest cannot resolve.
jest.mock('styled-jsx/style', () => ({ __esModule: true, default: () => null }), {
  virtual: true,
})
jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({}) }))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }))
jest.mock('@/app/components/layout/Footer', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/hooks/useProductFacts', () => ({
  useProductFacts: () => ({ rankedTraderCount: null, sourceBoardCount: null }),
}))

import ContactSupportButton from '../ContactSupportButton'
import AboutPageClient from '@/app/(app)/(legal)/about/AboutPageClient'
import HelpPageClient from '@/app/(app)/help/HelpPageClient'

describe('contact entries for a signed-out visitor', () => {
  it('turns the support card into a mailto link to the support mailbox', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } })
    render(<ContactSupportButton variant="card" />)
    await waitFor(() => expect(mockGetUser).toHaveBeenCalled())

    const card = screen.getByRole('link', { name: /Contact support/ })
    expect(card).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
    expect(card).toHaveTextContent(SUPPORT_EMAIL)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('keeps the direct-message card for a signed-in member', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-a' } } })
    render(<ContactSupportButton variant="card" />)

    const card = await screen.findByRole('button', { name: /Contact support/ })
    expect(card).toHaveTextContent('Send us a message')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('sends a signed-out visitor to login before /settings from the help page', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } })
    render(<HelpPageClient />)
    await waitFor(() => expect(mockGetUser).toHaveBeenCalled())

    expect(screen.getByRole('link', { name: 'helpAccountSettings' })).toHaveAttribute(
      'href',
      '/login?returnUrl=/settings'
    )
  })

  it('links a signed-in member straight to /settings from the help page', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-a', email: 'a@example.test' } } })
    render(<HelpPageClient />)

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'helpAccountSettings' })).toHaveAttribute(
        'href',
        '/settings'
      )
    )
  })

  it('lists the support mailbox next to the direct-message link on /about', () => {
    render(<AboutPageClient />)

    expect(screen.getByRole('link', { name: SUPPORT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${SUPPORT_EMAIL}`
    )
    expect(screen.getByRole('link', { name: /Send a message/ })).toBeInTheDocument()
  })
})
