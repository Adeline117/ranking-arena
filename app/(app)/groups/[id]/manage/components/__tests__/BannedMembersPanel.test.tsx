import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import BannedMembersPanel, { type BannedMember } from '../BannedMembersPanel'

const authedFetchMock = jest.fn()
const logErrorMock = jest.fn()
jest.mock('@/lib/api/client', () => ({
  authedFetch: (...args: unknown[]) => authedFetchMock(...args),
}))
jest.mock('@/lib/logger', () => ({
  logger: { error: (...args: unknown[]) => logErrorMock(...args) },
}))
jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}))

const GROUP_ID = '10000000-0000-4000-8000-000000000001'
const spammer: BannedMember = {
  user_id: 'user-spammer',
  handle: 'spammer',
  avatar_url: null,
  reason: 'posting scam links',
  created_at: '2026-12-14T00:00:00Z',
}
const ghost: BannedMember = {
  user_id: 'user-ghost',
  handle: null,
  avatar_url: null,
  reason: null,
  created_at: null,
}

function listResponse(bans: BannedMember[]) {
  return { ok: true, status: 200, data: { bans } }
}

function panel(
  showToast: jest.Mock,
  overrides: Partial<Parameters<typeof BannedMembersPanel>[0]> = {}
) {
  return (
    <BannedMembersPanel
      groupId={GROUP_ID}
      canManage
      accessToken="token"
      userId="owner-1"
      language="en-US"
      showToast={showToast}
      t={(key) => key}
      {...overrides}
    />
  )
}

function renderPanel(overrides: Partial<Parameters<typeof BannedMembersPanel>[0]> = {}) {
  const showToast = jest.fn()
  const view = render(panel(showToast, overrides))
  return { ...view, showToast }
}

describe('BannedMembersPanel', () => {
  beforeEach(() => {
    authedFetchMock.mockReset()
    logErrorMock.mockReset()
  })

  it('lists banned users with their handle and the reason when there is one', async () => {
    authedFetchMock.mockResolvedValueOnce(listResponse([spammer, ghost]))

    renderPanel()

    expect(await screen.findAllByTestId('banned-member')).toHaveLength(2)
    expect(screen.getByText('bannedMembers (2)')).toBeInTheDocument()
    expect(screen.getByText('@spammer')).toBeInTheDocument()
    expect(screen.getByText('banReasonLabel: posting scam links')).toBeInTheDocument()
    expect(screen.getByText('unknownUser')).toBeInTheDocument()
    expect(screen.getAllByText(/banReasonLabel/)).toHaveLength(1)
    expect(authedFetchMock).toHaveBeenCalledWith(
      `/api/groups/${GROUP_ID}/bans`,
      'GET',
      'token',
      undefined,
      expect.any(Number),
      { expectedUserId: 'owner-1' }
    )
  })

  it('renders nothing when nobody is banned', async () => {
    authedFetchMock.mockResolvedValueOnce(listResponse([]))

    const { container } = renderPanel()

    await waitFor(() => expect(authedFetchMock).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
    expect(logErrorMock).not.toHaveBeenCalled()
  })

  it('renders nothing and logs when the list cannot be loaded', async () => {
    authedFetchMock.mockResolvedValueOnce({ ok: false, status: 500, data: { error: 'boom' } })

    const { container } = renderPanel()

    await waitFor(() => expect(logErrorMock).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing and logs when the list request throws', async () => {
    authedFetchMock.mockRejectedValueOnce(new Error('offline'))

    const { container } = renderPanel()

    await waitFor(() => expect(logErrorMock).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
  })

  it('does not load or render for someone who cannot manage the group', () => {
    const { container } = renderPanel({ canManage: false })

    expect(authedFetchMock).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('unbans with DELETE on the ban route and removes the row', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([spammer, ghost]))
      .mockResolvedValueOnce({ ok: true, status: 200, data: { success: true } })
    const { showToast } = renderPanel()
    await screen.findAllByTestId('banned-member')

    fireEvent.click(screen.getAllByRole('button', { name: 'unban' })[0])

    await waitFor(() => expect(screen.getAllByTestId('banned-member')).toHaveLength(1))
    expect(screen.queryByText('@spammer')).not.toBeInTheDocument()
    expect(screen.getByText('unknownUser')).toBeInTheDocument()
    expect(showToast).toHaveBeenCalledWith('memberUnbanned', 'success')
    expect(authedFetchMock).toHaveBeenCalledTimes(2)
    expect(authedFetchMock).toHaveBeenLastCalledWith(
      `/api/groups/${GROUP_ID}/members/user-spammer/ban`,
      'DELETE',
      'token',
      undefined,
      expect.any(Number),
      { expectedUserId: 'owner-1' }
    )
  })

  it('keeps the row and shows the server message when the unban is refused', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([spammer]))
      .mockResolvedValueOnce({ ok: false, status: 403, data: { error: 'Permission denied' } })
    const { showToast } = renderPanel()
    await screen.findAllByTestId('banned-member')

    fireEvent.click(screen.getByRole('button', { name: 'unban' }))

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Permission denied', 'error'))
    expect(screen.getByText('@spammer')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'unban' })).toBeEnabled()
  })

  it('keeps the row and reports a network failure when the unban request throws', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([spammer]))
      .mockRejectedValueOnce(new Error('offline'))
    const { showToast } = renderPanel()
    await screen.findAllByTestId('banned-member')

    fireEvent.click(screen.getByRole('button', { name: 'unban' }))

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('networkErrorRetry', 'error'))
    expect(screen.getByText('@spammer')).toBeInTheDocument()
  })

  it('reloads the list when the reload key changes', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([]))
      .mockResolvedValueOnce(listResponse([spammer]))
    const showToast = jest.fn()
    const view = render(panel(showToast, { reloadKey: 0 }))
    await waitFor(() => expect(authedFetchMock).toHaveBeenCalledTimes(1))
    expect(view.container).toBeEmptyDOMElement()

    view.rerender(panel(showToast, { reloadKey: 1 }))

    expect(await screen.findByText('@spammer')).toBeInTheDocument()
    expect(authedFetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not bring an unbanned row back when an older list read answers after the unban', async () => {
    const newcomer: BannedMember = { ...ghost, user_id: 'user-newcomer', handle: 'newcomer' }
    let answerOldRead: (value: unknown) => void = () => {}
    const oldRead = new Promise<unknown>((resolve) => {
      answerOldRead = resolve
    })
    authedFetchMock
      .mockResolvedValueOnce(listResponse([spammer]))
      // The reload after banning the newcomer: it read the table while the
      // spammer was still banned, and answers only after the unban below.
      .mockReturnValueOnce(oldRead)
      .mockResolvedValueOnce({ ok: true, status: 200, data: { success: true } })
      .mockResolvedValueOnce(listResponse([newcomer]))
    const showToast = jest.fn()
    const view = render(panel(showToast, { reloadKey: 0 }))
    await screen.findByText('@spammer')

    view.rerender(panel(showToast, { reloadKey: 1 }))
    await waitFor(() => expect(authedFetchMock).toHaveBeenCalledTimes(2))

    fireEvent.click(screen.getByRole('button', { name: 'unban' }))
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('memberUnbanned', 'success'))
    expect(screen.queryByText('@spammer')).not.toBeInTheDocument()

    await act(async () => {
      answerOldRead(listResponse([newcomer, spammer]))
      await oldRead
    })

    // The overtaken read is dropped and replaced by one started after the unban.
    expect(await screen.findByText('@newcomer')).toBeInTheDocument()
    expect(screen.queryByText('@spammer')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('banned-member')).toHaveLength(1)
    expect(authedFetchMock).toHaveBeenCalledTimes(4)
    expect(authedFetchMock).toHaveBeenLastCalledWith(
      `/api/groups/${GROUP_ID}/bans`,
      'GET',
      'token',
      undefined,
      expect.any(Number),
      { expectedUserId: 'owner-1' }
    )
    expect(logErrorMock).not.toHaveBeenCalled()
  })
})
