/**
 * Launch scope (#1594): notifications are not a social feature. With the
 * social flag off /inbox still opens and lists notifications; only the
 * messages tab (direct + group chat) is hidden.
 */
import { render, screen } from '@testing-library/react'

let mockSearchParams = new URLSearchParams()
const mockRedirect = jest.fn()

jest.mock('next/navigation', () => ({
  redirect: (...args: unknown[]) => mockRedirect(...args),
  useSearchParams: () => mockSearchParams,
}))
jest.mock('@/lib/hooks/useRequireAuth', () => ({
  useRequireAuth: () => ({ isLoading: false, isLoggedIn: true }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/PageSkeleton', () => ({
  NotificationsPageSkeleton: () => <div>Inbox skeleton</div>,
}))
jest.mock('@/app/components/inbox/NotificationsList', () => ({
  __esModule: true,
  default: () => <div>Notifications content</div>,
}))
jest.mock('@/app/components/inbox/ConversationsList', () => ({
  __esModule: true,
  default: () => <div>Conversations content</div>,
}))
jest.mock('@/lib/features', () => ({ features: { social: false } }))

import InboxPageClient from '../InboxPageClient'

describe('InboxPageClient with social features off', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockSearchParams = new URLSearchParams()
  })

  it('shows notifications without redirecting away', () => {
    render(<InboxPageClient />)

    expect(mockRedirect).not.toHaveBeenCalled()
    expect(screen.getByText('Notifications content')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'tabNotifications' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'tabMessages' })).not.toBeInTheDocument()
  })

  it('opens notifications for a ?tab=messages link instead of the chat list', () => {
    mockSearchParams = new URLSearchParams('tab=messages&chat=group')

    render(<InboxPageClient />)

    expect(screen.getByText('Notifications content')).toBeInTheDocument()
    expect(screen.queryByText('Conversations content')).not.toBeInTheDocument()
  })
})
