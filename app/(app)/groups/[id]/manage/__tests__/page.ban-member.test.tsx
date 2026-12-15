import { webcrypto } from 'node:crypto'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { __resetViewerScopeForTests, synchronizeViewerScope } from '@/lib/auth/viewer-scope'
import GroupManagePage from '../page'

// The real page and the real MemberList are rendered together, so these tests
// cover the whole path from the Ban button to the request the page sends.

const mockAuthedFetch = jest.fn()
const mockFetch = jest.fn()
const mockShowDangerConfirm = jest.fn()
const mockUseAuthSession = jest.fn()
const mockSupabaseFrom = jest.fn()
const showToast = jest.fn()

jest.mock('next/navigation', () => ({
  redirect: jest.fn(),
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
jest.mock('next/image', () => ({ __esModule: true, default: () => null }))
jest.mock('@/lib/features', () => ({ features: { social: true } }))
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => mockUseAuthSession(),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast }) }))
jest.mock('@/app/components/ui/Dialog', () => ({
  useDialog: () => ({ showDangerConfirm: mockShowDangerConfirm }),
}))
jest.mock('@/lib/api/client', () => ({
  authedFetch: (...args: unknown[]) => mockAuthedFetch(...args),
  getCsrfHeaders: () => ({ 'X-CSRF-Token': 'csrf-token' }),
}))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }))
jest.mock('@/lib/supabase/client', () => ({
  supabase: { from: (...args: unknown[]) => mockSupabaseFrom(...args) },
}))
jest.mock('../components/JoinRequestsPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BannedMembersPanel', () => ({
  __esModule: true,
  default: ({ reloadKey }: { reloadKey: number }) => (
    <span data-testid="banned-panel-reload-key">{reloadKey}</span>
  ),
}))
jest.mock('../components/ContentManagement', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/GroupSettings', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/ManageModals', () => ({
  MuteModal: () => null,
  NotifyModal: () => null,
}))

const OWNER_ID = '11111111-1111-4111-8111-111111111111'
const MEMBER_ID = '22222222-2222-4222-8222-222222222222'
const GROUP_ID = '33333333-3333-4333-8333-333333333333'
const BAN_URL = `/api/groups/${GROUP_ID}/members/${MEMBER_ID}/ban`

function token(subject: string): string {
  const payload = btoa(JSON.stringify({ sub: subject }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `header.${payload}.signature`
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as Response
}

function installSupabaseMock() {
  const createdAt = '2026-07-16T00:00:00.000Z'
  const group = {
    id: GROUP_ID,
    name: 'Existing group',
    name_en: null,
    description: null,
    description_en: null,
    avatar_url: null,
    rules_json: null,
    role_names: null,
    member_count: 2,
    is_premium_only: false,
    created_by: OWNER_ID,
    created_at: createdAt,
  }
  const directory = [
    {
      user_id: OWNER_ID,
      role: 'owner',
      joined_at: createdAt,
      muted_until: null,
      mute_reason: null,
    },
    {
      user_id: MEMBER_ID,
      role: 'member',
      joined_at: createdAt,
      muted_until: null,
      mute_reason: null,
    },
  ]
  const profiles = [
    { id: OWNER_ID, handle: 'owner', avatar_url: null },
    { id: MEMBER_ID, handle: 'troublemaker', avatar_url: null },
  ]
  mockSupabaseFrom.mockImplementation((table: string) => {
    const builder: Record<string, jest.Mock | ((resolve: (value: unknown) => void) => void)> = {}
    for (const method of ['select', 'eq', 'in', 'order', 'limit', 'lt']) {
      builder[method] = jest.fn(() => builder)
    }
    builder.single = jest
      .fn()
      .mockResolvedValue({ data: table === 'groups' ? group : null, error: null })
    builder.maybeSingle = jest
      .fn()
      .mockResolvedValue(
        table === 'own_group_memberships'
          ? { data: { role: 'owner' }, error: null }
          : { data: profiles[0], error: null }
      )
    builder.then = (resolve: (value: unknown) => void) =>
      Promise.resolve({
        data:
          table === 'group_member_moderation_directory'
            ? directory
            : table === 'user_profiles'
              ? profiles
              : [],
        error: null,
      }).then(resolve)
    return builder
  })
}

async function renderMembersTab() {
  render(<GroupManagePage params={Promise.resolve({ id: GROUP_ID })} />)
  // Only the member row has a Ban button: the owner cannot ban themselves.
  return screen.findByRole('button', { name: 'ban' })
}

describe('group manage page: ban a member', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto })
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockFetch.mockReset()
    mockShowDangerConfirm.mockReset()
    window.localStorage.clear()
    __resetViewerScopeForTests()
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: mockFetch })
    installSupabaseMock()
    const scope = synchronizeViewerScope(true, OWNER_ID)
    mockUseAuthSession.mockImplementation(() => ({
      accessToken: token(OWNER_ID),
      email: 'owner@example.test',
      sessionGeneration: scope.sessionGeneration,
      userId: OWNER_ID,
      viewerKey: `user:${OWNER_ID}` as const,
    }))
  })

  it('sends nothing until the ban is confirmed, then POSTs to the ban route', async () => {
    const confirmation = deferred<boolean>()
    mockShowDangerConfirm.mockReturnValue(confirmation.promise)
    mockFetch.mockResolvedValue(response({ success: true }))
    const banButton = await renderMembersTab()
    expect(screen.getByText('@troublemaker')).toBeInTheDocument()

    fireEvent.click(banButton)

    await waitFor(() => expect(mockShowDangerConfirm).toHaveBeenCalledTimes(1))
    expect(mockShowDangerConfirm).toHaveBeenCalledWith('banMember', 'confirmBanMember')
    expect(mockFetch).not.toHaveBeenCalled()
    expect(screen.getByTestId('banned-panel-reload-key')).toHaveTextContent('0')

    await act(async () => confirmation.resolve(true))

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(BAN_URL)
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{}')
    expect(init.headers).toEqual({
      Authorization: `Bearer ${token(OWNER_ID)}`,
      'Content-Type': 'application/json',
      'X-CSRF-Token': 'csrf-token',
    })
    await waitFor(() => expect(screen.queryByText('@troublemaker')).not.toBeInTheDocument())
    expect(showToast).toHaveBeenCalledWith('memberBanned', 'success')
    // The banned-members panel is told to reload so the new ban shows up.
    expect(screen.getByTestId('banned-panel-reload-key')).toHaveTextContent('1')
  })

  it('sends nothing and keeps the member when the confirmation is declined', async () => {
    mockShowDangerConfirm.mockResolvedValue(false)
    const banButton = await renderMembersTab()

    fireEvent.click(banButton)

    await waitFor(() => expect(mockShowDangerConfirm).toHaveBeenCalledTimes(1))
    await act(async () => undefined)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(screen.getByText('@troublemaker')).toBeInTheDocument()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('keeps the member and shows the server reason when the ban is refused', async () => {
    mockShowDangerConfirm.mockResolvedValue(true)
    mockFetch.mockResolvedValue(response({ error: 'Admins cannot ban other admins' }, 403))
    const banButton = await renderMembersTab()

    fireEvent.click(banButton)

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Admins cannot ban other admins', 'error')
    )
    expect(screen.getByTestId('banned-panel-reload-key')).toHaveTextContent('0')
    expect(screen.getByText('@troublemaker')).toBeInTheDocument()
  })

  it('falls back to the translated failure when the server gives no reason', async () => {
    mockShowDangerConfirm.mockResolvedValue(true)
    mockFetch.mockResolvedValue({ ok: false, status: 502, headers: new Headers() } as Response)
    const banButton = await renderMembersTab()

    fireEvent.click(banButton)

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('operationFailed', 'error'))
    expect(screen.getByText('@troublemaker')).toBeInTheDocument()
  })

  it('reports a network failure and keeps the member', async () => {
    mockShowDangerConfirm.mockResolvedValue(true)
    mockFetch.mockRejectedValue(new Error('offline'))
    const banButton = await renderMembersTab()

    fireEvent.click(banButton)

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('networkError', 'error'))
    expect(screen.getByText('@troublemaker')).toBeInTheDocument()
  })
})
