import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const push = jest.fn()
const replace = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, replace }) }))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('@/app/components/ui/Dialog', () => ({
  useDialog: () => ({ showConfirm: jest.fn().mockResolvedValue(true) }),
}))
jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
jest.mock('@/app/components/ui/ErrorState', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <div role="alert">{title}</div>,
}))
jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({}) }))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }))
jest.mock('@/lib/supabase/client', () => ({ supabase: { auth: {} } }))
jest.mock('@/lib/auth/client-auth-bootstrap', () => ({
  bootstrapClientAuth: jest.fn().mockResolvedValue({
    status: 'authenticated',
    session: { access_token: 'token-a' },
  }),
}))

import PortfolioPage from '../page'

const connection = { id: 'c1', exchange: 'binance', label: null, created_at: '2026-01-01' }

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response
}

describe('legacy portfolio page redirect (#848)', () => {
  const fetchMock = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  it('sends a viewer with an empty legacy inventory to Settings', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [] }))

    render(<PortfolioPage />)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/settings'))
    expect(screen.queryByText('portfolioLegacyTitle')).not.toBeInTheDocument()
  })

  it('does not redirect while the inventory is still loading', async () => {
    let resolveInventory: (response: Response) => void = () => undefined
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveInventory = resolve
      })
    )

    render(<PortfolioPage />)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('status')).toHaveTextContent('loading')
    expect(replace).not.toHaveBeenCalled()

    resolveInventory(jsonResponse({ data: [connection] }))
    expect(await screen.findByText('binance')).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })

  it('does not redirect when the inventory fails to load', async () => {
    fetchMock.mockResolvedValue(jsonResponse(null, false, 503))

    render(<PortfolioPage />)

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(replace).not.toHaveBeenCalled()
  })

  it('redirects after the viewer removes the last legacy connection', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ data: [connection] }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))

    render(<PortfolioPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'portfolioRemove' }))

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/settings'))
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/portfolio?id=c1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })
})
