import { render, screen } from '@testing-library/react'
import type { ServerProfile } from '../types'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }))
jest.mock('next/image', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/features', () => ({ features: { social: true } }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/ui/ProBadge', () => ({
  __esModule: true,
  default: () => null,
  ProBadgeOverlay: () => null,
}))

import UserProfileHeader from '../UserProfileHeader'

const ownProfile: ServerProfile = {
  id: 'me',
  handle: 'me',
  cover_url: 'https://example.com/dark-cover.jpg',
  show_followers: true,
  show_following: true,
  followers: 0,
  following: 0,
  followingTraders: 0,
  isRegistered: true,
  proBadgeTier: null,
}

describe('UserProfileHeader edit button', () => {
  it('has a solid background so it stays readable over a cover image (#1705)', () => {
    render(
      <UserProfileHeader
        profile={ownProfile}
        handle="me"
        isOwnProfile
        currentUserId="me"
        mounted
        followersCount={0}
        followingCount={0}
        onFollowersCountChange={jest.fn()}
        onFollowingClick={jest.fn()}
        onFollowersClick={jest.fn()}
      />
    )
    const button = screen.getByRole('button', { name: 'editProfile' })
    expect(button.style.background).toBe('var(--color-bg-secondary)')
  })
})
