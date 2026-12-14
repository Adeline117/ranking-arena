import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import JoinRequestsPanel, { type PendingJoinRequest } from '../JoinRequestsPanel'

const authedFetchMock = jest.fn()
jest.mock('@/lib/api/client', () => ({
  authedFetch: (...args: unknown[]) => authedFetchMock(...args),
}))

jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}))

const GROUP_ID = '10000000-0000-4000-8000-000000000001'
const alice: PendingJoinRequest = {
  id: 'request-1',
  user_id: 'user-alice',
  answer_text: 'I trade perps',
  created_at: '2026-12-10T00:00:00Z',
  applicant: { handle: 'alice', avatar_url: null },
}
const bob: PendingJoinRequest = {
  id: 'request-2',
  user_id: 'user-bob',
  answer_text: null,
  created_at: '2026-12-11T00:00:00Z',
  applicant: null,
}

function listResponse(requests: PendingJoinRequest[]) {
  return { ok: true, status: 200, data: { success: true, requests } }
}

function renderPanel(overrides: Partial<Parameters<typeof JoinRequestsPanel>[0]> = {}) {
  const showToast = jest.fn()
  const view = render(
    <JoinRequestsPanel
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
  return { ...view, showToast }
}

describe('JoinRequestsPanel', () => {
  beforeEach(() => {
    authedFetchMock.mockReset()
  })

  it('lists pending requests with the applicant and their answer', async () => {
    authedFetchMock.mockResolvedValueOnce(listResponse([alice, bob]))

    renderPanel()

    expect(await screen.findAllByTestId('join-request')).toHaveLength(2)
    expect(screen.getByText('@alice')).toBeInTheDocument()
    expect(screen.getByText('I trade perps')).toBeInTheDocument()
    expect(screen.getByText('unknownUser')).toBeInTheDocument()
    expect(authedFetchMock).toHaveBeenCalledWith(
      `/api/groups/${GROUP_ID}/join-requests?status=pending`,
      'GET',
      'token',
      undefined,
      expect.any(Number),
      { expectedUserId: 'owner-1' }
    )
  })

  it('renders nothing when there are no pending requests', async () => {
    authedFetchMock.mockResolvedValueOnce(listResponse([]))

    const { container } = renderPanel()

    await waitFor(() => expect(authedFetchMock).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
  })

  it('does not load or render for someone who cannot manage the group', () => {
    const { container } = renderPanel({ canManage: false })

    expect(authedFetchMock).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('approves a request: it leaves the list', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([alice, bob]))
      .mockResolvedValueOnce({ ok: true, status: 200, data: { success: true } })
    const { showToast } = renderPanel()
    await screen.findAllByTestId('join-request')

    fireEvent.click(screen.getAllByText('approve')[0])

    await waitFor(() => expect(screen.getAllByTestId('join-request')).toHaveLength(1))
    expect(screen.queryByText('@alice')).not.toBeInTheDocument()
    expect(showToast).toHaveBeenCalledWith('joinRequestApproved', 'success')
    expect(authedFetchMock).toHaveBeenLastCalledWith(
      `/api/groups/${GROUP_ID}/join-requests/request-1/review`,
      'POST',
      'token',
      { decision: 'approve' },
      expect.any(Number),
      { expectedUserId: 'owner-1' }
    )
  })

  it('asks for the next batch once the loaded one is used up', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([alice]))
      .mockResolvedValueOnce({ ok: true, status: 200, data: { success: true } })
      .mockResolvedValueOnce(listResponse([bob]))
    renderPanel()
    await screen.findAllByTestId('join-request')

    fireEvent.click(screen.getByText('approve'))

    expect(await screen.findByText('unknownUser')).toBeInTheDocument()
    expect(authedFetchMock).toHaveBeenCalledTimes(3)
  })

  it('rejects a request', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([alice]))
      .mockResolvedValueOnce({ ok: true, status: 200, data: { success: true } })
      .mockResolvedValueOnce(listResponse([]))
    const { showToast, container } = renderPanel()
    await screen.findAllByTestId('join-request')

    fireEvent.click(screen.getByText('reject'))

    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(showToast).toHaveBeenCalledWith('joinRequestRejected', 'success')
  })

  it('keeps the request and shows the server message when the review fails', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([alice]))
      .mockResolvedValueOnce({ ok: false, status: 403, data: { error: 'Permission denied' } })
    const { showToast } = renderPanel()
    await screen.findAllByTestId('join-request')

    fireEvent.click(screen.getByText('approve'))

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Permission denied', 'error'))
    expect(screen.getByText('@alice')).toBeInTheDocument()
  })

  it('reloads the list when the request was already decided by someone else', async () => {
    authedFetchMock
      .mockResolvedValueOnce(listResponse([alice]))
      .mockResolvedValueOnce({ ok: false, status: 409, data: { error: 'Already decided' } })
      .mockResolvedValueOnce(listResponse([]))
    const { container } = renderPanel()
    await screen.findAllByTestId('join-request')

    fireEvent.click(screen.getByText('approve'))

    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(authedFetchMock).toHaveBeenCalledTimes(3)
  })

  it('offers a retry when the list cannot be loaded', async () => {
    authedFetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, data: null })
      .mockResolvedValueOnce(listResponse([alice]))
    renderPanel()

    fireEvent.click(await screen.findByText('retry'))

    expect(await screen.findByText('@alice')).toBeInTheDocument()
  })
})
