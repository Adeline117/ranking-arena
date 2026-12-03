import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'

const mockLoadProfile = jest.fn()
const mockShowToast = jest.fn()
const mockLogout = jest.fn()
let mockProfileLoadFailed = true

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function MockDynamicComponent() {
      return null
    },
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))

jest.mock('@/app/components/ui/Dialog', () => ({
  useDialog: () => ({ showConfirm: jest.fn() }),
}))

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({
    authChecked: true,
    loading: false,
    userId: 'user-a',
    sessionGeneration: 1,
  }),
}))

jest.mock('../hooks/useActiveSection', () => ({
  useActiveSection: () => ({ activeSection: 'profile', scrollToSection: jest.fn() }),
}))

jest.mock('../hooks/useSettingsHandlers', () => ({
  useSettingsHandlers: () => ({
    loading: false,
    userId: 'user-a',
    profileLoadFailed: mockProfileLoadFailed,
    loadProfile: mockLoadProfile,
    handleLogout: mockLogout,
    initialValuesRef: { current: null },
    touchedFields: { handle: false, newPassword: false, confirmPassword: false, newEmail: false },
    markTouched: jest.fn(),
    setShowDeleteAccountModal: jest.fn(),
    hasUnsavedChanges: () => false,
    loadBlockedUsers: jest.fn(),
    loadPasskeys: jest.fn(),
    loadSessions: jest.fn(),
    loadingBlockedUsers: false,
    loadingPasskeys: false,
    loadingSessions: false,
  }),
}))

jest.mock('@/app/components/base', () => ({
  Box: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  Text: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
    <span {...props}>{children}</span>
  ),
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}))

jest.mock('../components', () => ({
  SECTION_IDS: ['profile', 'security', 'wallet', 'notifications', 'privacy', 'account'],
  SECTION_ICONS: {},
  SECTION_KEYS: {
    profile: 'profileSection',
    security: 'securitySection',
    wallet: 'walletSection',
    notifications: 'notificationsSection',
    privacy: 'privacySection',
    account: 'accountSection',
  },
  SectionCard: ({
    id,
    title,
    children,
  }: {
    id: string
    title: string
    children: React.ReactNode
  }) => (
    <section data-testid={`card-${id}`} aria-label={title}>
      {children}
    </section>
  ),
  ProfileSection: () => <div data-testid="profile-section" />,
  SecuritySection: () => <div data-testid="security-section" />,
  NotificationsSection: () => <div data-testid="notifications-section" />,
  PrivacySection: () => <div data-testid="privacy-section" />,
  AccountSection: ({
    onLogout,
    deleteAccountDisabled,
  }: {
    onLogout: () => void
    deleteAccountDisabled?: boolean
  }) => (
    <div data-testid="account-section">
      <button onClick={onLogout}>logout</button>
      <button disabled={deleteAccountDisabled}>deleteAccount</button>
    </div>
  ),
  SubscriptionSection: () => <div data-testid="subscription-section" />,
  DeleteAccountModal: () => null,
  TraderLinksSection: () => <div data-testid="trader-links-section" />,
  ExchangeBindingBanner: () => null,
}))

jest.mock('../components/ApiKeysSection', () => ({
  ApiKeysSection: () => <div data-testid="api-keys-section" />,
}))
jest.mock('@/app/components/alerts/TraderAlertsManager', () => () => null)
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }))

import { SettingsContent } from '../page'

describe('Settings profile initialization failure', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockProfileLoadFailed = true
  })

  it('degrades only the profile card: inline error with an in-place retry', () => {
    render(<SettingsContent />)

    const profileCard = screen.getByTestId('card-profile')
    const alert = within(profileCard).getByRole('alert')
    expect(alert).toHaveTextContent('settingsProfileLoadFailed')
    // Editable defaults must not be offered for a profile that never loaded.
    expect(screen.queryByTestId('profile-section')).not.toBeInTheDocument()

    fireEvent.click(within(alert).getByRole('button', { name: 'retry' }))
    expect(mockLoadProfile).toHaveBeenCalledTimes(1)
  })

  it('keeps the sections that do not depend on the profile row usable', () => {
    render(<SettingsContent />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('settingsTitle')
    expect(screen.getByTestId('card-wallet')).toBeInTheDocument()
    expect(screen.getByTestId('card-linked-accounts')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'manageLinkedAccounts' })).toHaveAttribute(
      'href',
      '/settings/linked-accounts'
    )
    expect(screen.getByTestId('trader-links-section')).toBeInTheDocument()
    expect(screen.getByTestId('api-keys-section')).toBeInTheDocument()
    expect(screen.getByTestId('subscription-section')).toBeInTheDocument()
    expect(screen.getByTestId('account-section')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'logout' }))
    expect(mockLogout).toHaveBeenCalledTimes(1)
  })

  it('hides profile-backed sections and their nav entries instead of showing defaults', () => {
    render(<SettingsContent />)

    expect(screen.queryByTestId('security-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('notifications-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('privacy-section')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'securitySection' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'notificationsSection' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'privacySection' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'profileSection' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: 'accountSection' }).length).toBeGreaterThan(0)
    // Deletion is bound to the loaded profile state, so it is not offered.
    expect(screen.getByRole('button', { name: 'deleteAccount' })).toBeDisabled()
  })

  it('shows no toast while loading fails: nothing was saved', () => {
    render(<SettingsContent />)

    expect(mockShowToast).not.toHaveBeenCalled()
  })

  it('renders every section normally once the profile has loaded', () => {
    mockProfileLoadFailed = false
    render(<SettingsContent />)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('profile-section')).toBeInTheDocument()
    expect(screen.getByTestId('security-section')).toBeInTheDocument()
    expect(screen.getByTestId('notifications-section')).toBeInTheDocument()
    expect(screen.getByTestId('privacy-section')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'deleteAccount' })).toBeEnabled()
  })
})
