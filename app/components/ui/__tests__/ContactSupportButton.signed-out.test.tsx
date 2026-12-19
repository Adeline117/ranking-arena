/**
 * #908 group 6: contact entries must work without an account. The support card
 * (/help) and the /about contact block both offer the support mailbox — the
 * same address the footer uses.
 *
 * #910: while the viewer is not known yet the card shows neither variant, so a
 * member never sees the mailbox card flash before the direct-message card.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { SUPPORT_EMAIL } from '@/lib/constants/urls'

type MockAuth = { authChecked: boolean; loading: boolean; userId: string | null }

const PENDING: MockAuth = { authChecked: false, loading: true, userId: null }
const SIGNED_OUT: MockAuth = { authChecked: true, loading: false, userId: null }
const SIGNED_IN: MockAuth = { authChecked: true, loading: false, userId: 'user-a' }

let mockAuth: MockAuth = PENDING
const mockPush = jest.fn()
const mockShowToast = jest.fn()

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}))
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => mockAuth,
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: { from: jest.fn(), auth: { getSession: jest.fn() } },
}))
jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))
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

beforeEach(() => {
  jest.clearAllMocks()
})

describe('support card', () => {
  it('shows neither the mailbox nor the direct-message variant while auth is pending', () => {
    mockAuth = PENDING
    render(<ContactSupportButton variant="card" />)

    const card = screen.getByTestId('contact-support-card-pending')
    // Same card, same title — but no sub-label text and nothing to activate.
    expect(card).toHaveTextContent('Contact support')
    expect(screen.queryByText(SUPPORT_EMAIL)).not.toBeInTheDocument()
    expect(screen.queryByText('Send us a message')).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()

    fireEvent.click(card)
    expect(mockPush).not.toHaveBeenCalled()
    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it('keeps the same box while pending as once the viewer is known', () => {
    mockAuth = PENDING
    const { rerender } = render(<ContactSupportButton variant="card" />)
    const pending = screen.getByTestId('contact-support-card-pending')
    const box = (el: HTMLElement) => ({
      display: el.style.display,
      padding: el.style.padding,
      gap: el.style.gap,
      border: el.style.border,
      borderRadius: el.style.borderRadius,
      width: el.style.width,
    })
    const pendingBox = box(pending)
    // The sub-label line is still there (holding its height), just without text.
    const subLabel = screen.getByText('Contact support').nextElementSibling as HTMLElement
    expect(subLabel).toBeInTheDocument()
    expect(subLabel.textContent).toBe(' ')

    mockAuth = SIGNED_OUT
    rerender(<ContactSupportButton variant="card" />)
    expect(box(screen.getByRole('link'))).toEqual(pendingBox)

    mockAuth = SIGNED_IN
    rerender(<ContactSupportButton variant="card" />)
    expect(box(screen.getByRole('button'))).toEqual(pendingBox)
  })

  it('becomes a mailto link to the support mailbox once the viewer is known to be signed out', () => {
    mockAuth = SIGNED_OUT
    render(<ContactSupportButton variant="card" />)

    const card = screen.getByRole('link', { name: /Contact support/ })
    expect(card).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`)
    expect(card).toHaveTextContent(SUPPORT_EMAIL)
    expect(screen.queryByText('Send us a message')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('is the direct-message card once the viewer is known to be signed in', () => {
    mockAuth = SIGNED_IN
    render(<ContactSupportButton variant="card" />)

    const card = screen.getByRole('button', { name: /Contact support/ })
    expect(card).toHaveTextContent('Send us a message')
    expect(screen.queryByText(SUPPORT_EMAIL)).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

describe('help page settings card', () => {
  const settingsCard = () => screen.getByRole('link', { name: 'helpAccountSettings' })

  it('keeps /settings while auth is pending', () => {
    mockAuth = PENDING
    render(<HelpPageClient />)
    expect(settingsCard()).toHaveAttribute('href', '/settings')
  })

  it('sends a visitor known to be signed out to login first', () => {
    mockAuth = SIGNED_OUT
    render(<HelpPageClient />)
    expect(settingsCard()).toHaveAttribute('href', '/login?returnUrl=/settings')
  })

  it('links a signed-in member straight to /settings', () => {
    mockAuth = SIGNED_IN
    render(<HelpPageClient />)
    expect(settingsCard()).toHaveAttribute('href', '/settings')
  })
})

describe('/about contact', () => {
  it('lists the support mailbox next to the direct-message link', () => {
    render(<AboutPageClient />)

    expect(screen.getByRole('link', { name: SUPPORT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${SUPPORT_EMAIL}`
    )
    expect(screen.getByRole('link', { name: /Send a message/ })).toBeInTheDocument()
  })

  // #1659: the gradient-start purple measured 4.31:1 on the dark card; the
  // brand text color clears AA in both themes.
  it('colors both contact links with the brand text color', () => {
    render(<AboutPageClient />)

    expect(screen.getByRole('link', { name: SUPPORT_EMAIL }).style.color).toBe('var(--color-brand)')
    expect(screen.getByRole('link', { name: /Send a message/ }).style.color).toBe(
      'var(--color-brand)'
    )
  })
})

describe('support link variant', () => {
  it('uses the brand text color', () => {
    mockAuth = SIGNED_IN
    render(<ContactSupportButton variant="link" />)

    expect(screen.getByRole('button', { name: 'Contact support' }).style.color).toBe(
      'var(--color-brand)'
    )
  })
})
