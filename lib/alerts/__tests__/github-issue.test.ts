import { postGithubIssueAlert } from '../github-issue'

const env = (extra: Record<string, string>): NodeJS.ProcessEnv =>
  ({ ...extra }) as NodeJS.ProcessEnv
const configured = env({
  ALERT_GITHUB_TOKEN: 'secret-token-value',
  ALERT_GITHUB_REPO: 'owner/repo',
})

function response(status: number, body: unknown = {}): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response
}

describe('postGithubIssueAlert failure logging (#900)', () => {
  let errorSpy: jest.SpyInstance
  let fetchMock: jest.Mock
  const originalFetch = global.fetch

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    errorSpy.mockRestore()
    global.fetch = originalFetch
  })

  const logged = (): string => errorSpy.mock.calls.map((call) => call.join(' ')).join('\n')

  it('says which setting is missing, without calling GitHub', async () => {
    await expect(postGithubIssueAlert('t', 'b', env({}))).resolves.toBe(false)
    expect(logged()).toContain('token and repo missing')

    errorSpy.mockClear()
    await expect(
      postGithubIssueAlert('t', 'b', env({ ALERT_GITHUB_TOKEN: 'secret-token-value' }))
    ).resolves.toBe(false)
    expect(logged()).toContain('repo missing')
    expect(logged()).not.toContain('secret-token-value')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('logs the HTTP status when issue creation is refused', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200, { items: [] }))
      .mockResolvedValueOnce(response(401))
    await expect(postGithubIssueAlert('t', 'b', configured)).resolves.toBe(false)
    expect(logged()).toContain('issue creation returned HTTP 401')
    expect(logged()).not.toContain('secret-token-value')
  })

  it('logs the HTTP status when commenting on the open issue is refused', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200, { items: [{ number: 7, title: 't' }] }))
      .mockResolvedValueOnce(response(403))
    await expect(postGithubIssueAlert('t', 'b', configured)).resolves.toBe(false)
    expect(logged()).toContain('comment on #7 returned HTTP 403')
  })

  it('logs a failed search and still creates the issue', async () => {
    fetchMock.mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValueOnce(response(201))
    await expect(postGithubIssueAlert('t', 'b', configured)).resolves.toBe(true)
    expect(logged()).toContain('issue search failed: fetch failed')
  })

  it('logs a refused search and still creates the issue', async () => {
    fetchMock.mockResolvedValueOnce(response(503)).mockResolvedValueOnce(response(201))
    await expect(postGithubIssueAlert('t', 'b', configured)).resolves.toBe(true)
    expect(logged()).toContain('issue search returned HTTP 503')
  })

  it('stays quiet on success', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200, { items: [] }))
      .mockResolvedValueOnce(response(201))
    await expect(postGithubIssueAlert('t', 'b', configured)).resolves.toBe(true)
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
