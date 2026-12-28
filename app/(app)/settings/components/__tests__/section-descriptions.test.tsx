import { render, screen } from '@testing-library/react'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

import { NotificationsSection } from '../NotificationsSection'
import { PrivacySection } from '../PrivacySection'

const noop = () => {}

describe('settings section headers (#1702)', () => {
  it('privacy section does not describe itself as DM permissions only', () => {
    render(
      <PrivacySection
        showFollowers
        setShowFollowers={noop}
        showFollowing
        setShowFollowing={noop}
        showProBadge
        setShowProBadge={noop}
        dmPermission="all"
        setDmPermission={noop}
        blockedUsers={[]}
        loadingBlockedUsers={false}
        unblockingId={null}
        onUnblock={noop}
      />
    )
    expect(screen.getByText('privacySection')).toBeInTheDocument()
    expect(screen.queryByText('dmPermissions')).not.toBeInTheDocument()
  })

  it('notifications section does not repeat its title as the description', () => {
    render(
      <NotificationsSection
        notifyFollow
        setNotifyFollow={noop}
        notifyLike
        setNotifyLike={noop}
        notifyComment
        setNotifyComment={noop}
        notifyMention
        setNotifyMention={noop}
        notifyMessage
        setNotifyMessage={noop}
        notifyTraderEvents
        setNotifyTraderEvents={noop}
        hapticEnabled
        setHapticEnabled={noop}
        emailDigest="none"
        onEmailDigestChange={noop}
      />
    )
    expect(screen.getByText('notificationsSection')).toBeInTheDocument()
    expect(screen.queryByText('notifications')).not.toBeInTheDocument()
  })
})
