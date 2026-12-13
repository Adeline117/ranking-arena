/**
 * #908 group 3: /groups for a signed-out visitor — the create button leads to
 * login (not to a form they cannot submit), and a group card whose picture is
 * missing or broken shows the group's initial instead of an empty box.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import GroupsFeedPage from '../GroupsFeedPage'

type MockAuth = {
  authChecked: boolean
  loading: boolean
  sessionGeneration: number
  userId: string | null
  viewerKey: 'anon' | 'pending' | `user:${string}`
}

let mockAuth: MockAuth

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => mockAuth,
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) => (({ createGroup: 'Create' }) as Record<string, string>)[key] ?? key,
  }),
}))

jest.mock('@/lib/supabase/client', () => ({
  supabase: {
    from: jest.fn(() => ({
      select: jest.fn(() => ({
        eq: jest.fn().mockResolvedValue({ data: [], error: null }),
        in: jest.fn().mockResolvedValue({ data: [], error: null }),
        is: jest.fn(() => ({
          in: jest.fn(() => ({
            order: jest.fn(() => ({
              limit: jest.fn().mockResolvedValue({ data: [], error: null }),
            })),
          })),
        })),
      })),
    })),
  },
}))

jest.mock('@/app/components/layout/ThreeColumnLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}))

jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/sidebar/RecommendedGroups', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/sidebar/NewsFlash', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/post/PostFeed', () => ({
  __esModule: true,
  default: () => <div>Post feed</div>,
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn() },
}))

const anon: MockAuth = {
  authChecked: true,
  loading: false,
  sessionGeneration: 1,
  userId: null,
  viewerKey: 'anon',
}

describe('GroupsFeedPage create button and group avatars', () => {
  it('sends a signed-out visitor to login, returning to the create form', () => {
    mockAuth = anon
    render(<GroupsFeedPage initialPosts={[]} initialGroups={[]} />)

    expect(screen.getByRole('link', { name: /Create/ })).toHaveAttribute(
      'href',
      '/login?returnUrl=/groups/apply'
    )
  })

  it('links a signed-in member straight to the create form', () => {
    mockAuth = {
      authChecked: true,
      loading: false,
      sessionGeneration: 1,
      userId: 'viewer-a',
      viewerKey: 'user:viewer-a',
    }
    render(<GroupsFeedPage initialPosts={[]} initialGroups={[]} />)

    expect(screen.getByRole('link', { name: /Create/ })).toHaveAttribute('href', '/groups/apply')
  })

  it('shows the group initial when there is no picture or the picture fails to load', () => {
    mockAuth = anon
    render(
      <GroupsFeedPage
        initialPosts={[]}
        initialGroups={[
          { id: 'g1', name: 'Alpha group', member_count: 3, avatar_url: null },
          {
            id: 'g2',
            name: 'Beta group',
            member_count: 5,
            avatar_url: 'https://abc.supabase.co/storage/v1/object/public/avatars/broken.png',
          },
        ]}
      />
    )

    const alpha = screen.getByRole('link', { name: /Alpha group/ })
    expect(alpha.querySelector('img')).not.toBeInTheDocument()
    expect(alpha).toHaveTextContent('A')

    const beta = screen.getByRole('link', { name: /Beta group/ })
    const img = beta.querySelector('img')
    expect(img).toBeInTheDocument()
    fireEvent.error(img as HTMLImageElement)
    expect(beta.querySelector('img')).not.toBeInTheDocument()
    expect(beta).toHaveTextContent(/^B/)
  })
})
