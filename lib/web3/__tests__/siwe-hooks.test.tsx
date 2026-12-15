import { act, renderHook, waitFor } from '@testing-library/react'

const WALLET_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'
const SECOND_WALLET_ADDRESS = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'

const mockUseAccount = jest.fn()
const mockSignMessageAsync = jest.fn()
jest.mock('wagmi', () => ({
  useAccount: () => mockUseAccount(),
  useSignMessage: () => ({ signMessageAsync: mockSignMessageAsync }),
}))

const mockOpenConnectModal = jest.fn()
jest.mock('@rainbow-me/rainbowkit', () => ({
  useConnectModal: () => ({ openConnectModal: mockOpenConnectModal }),
}))

jest.mock('siwe', () => ({
  SiweMessage: jest.fn().mockImplementation(() => ({
    prepareMessage: () => 'prepared-siwe-message',
  })),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

const mockGetToken = jest.fn()
const mockSignOut = jest.fn()
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({
    email: null,
    getToken: mockGetToken,
    signOut: mockSignOut,
  }),
}))

const mockEstablishRequiredSiweSession = jest.fn()
const mockRollbackSiweSessionIfCurrent = jest.fn()
jest.mock('@/lib/web3/siwe-session', () => {
  const actual = jest.requireActual('@/lib/web3/siwe-session')
  return {
    ...actual,
    establishRequiredSiweSession: (...args: unknown[]) => mockEstablishRequiredSiweSession(...args),
    rollbackSiweSessionIfCurrent: (...args: unknown[]) => mockRollbackSiweSessionIfCurrent(...args),
  }
})

import { useOneClickSiwe } from '../useOneClickSiwe'
import { useSiweAuth } from '../useSiweAuth'
import { SiweMessage } from 'siwe'
import en from '@/lib/i18n/en'

const validResult = {
  action: 'existing_user' as const,
  userId: 'user-1',
  handle: 'wallet-user',
  walletAddress: WALLET_ADDRESS,
  verificationToken: 'verification-token',
  email: 'wallet@wallet.arena',
}
const completedSession = {
  snapshot: {
    user: { id: 'user-1' },
    session: { access_token: 'completed-access-token' },
  },
  profile: { handle: 'wallet-user', avatar_url: null },
}

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => body,
  }
}

function queueSuccessfulServerVerification(body: unknown = validResult) {
  const fetchMock = global.fetch as jest.Mock
  fetchMock
    .mockResolvedValueOnce(jsonResponse({ nonce: 'nonce' }))
    .mockResolvedValueOnce(jsonResponse(body))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('SIWE hooks fail-closed completion contract', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn() as unknown as typeof fetch
    mockUseAccount.mockReturnValue({
      address: WALLET_ADDRESS,
      chainId: 8453,
      isConnected: true,
      isConnecting: false,
    })
    mockSignMessageAsync.mockResolvedValue('0xsigned')
    mockEstablishRequiredSiweSession.mockResolvedValue(completedSession)
    mockRollbackSiweSessionIfCurrent.mockResolvedValue(false)
  })

  it('does not let one-click SIWE report success when token or email is missing', async () => {
    queueSuccessfulServerVerification({ ...validResult, email: undefined })
    const onSuccess = jest.fn()
    const onError = jest.fn()
    const { result } = renderHook(() => useOneClickSiwe({ onSuccess, onError }))

    let returned: unknown
    await act(async () => {
      returned = await result.current.signIn()
    })

    expect(returned).toBeNull()
    expect(result.current.status).toBe('error')
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
    expect(mockEstablishRequiredSiweSession).not.toHaveBeenCalled()
  })

  it('waits for required session/profile completion before one-click success', async () => {
    queueSuccessfulServerVerification()
    const completion = deferred<unknown>()
    mockEstablishRequiredSiweSession.mockReturnValue(completion.promise)
    const onSuccess = jest.fn()
    const { result } = renderHook(() => useOneClickSiwe({ onSuccess }))

    let signInPromise!: Promise<unknown>
    act(() => {
      signInPromise = result.current.signIn()
    })
    await waitFor(() => expect(mockEstablishRequiredSiweSession).toHaveBeenCalledTimes(1))
    expect(onSuccess).not.toHaveBeenCalled()
    expect(result.current.status).toBe('verifying')

    await act(async () => {
      completion.resolve(completedSession)
      await signInPromise
    })

    expect(onSuccess).toHaveBeenCalledWith(validResult)
    expect(result.current.status).toBe('success')
  })

  it('does not let one-click SIWE report success when session completion fails', async () => {
    queueSuccessfulServerVerification()
    mockEstablishRequiredSiweSession.mockRejectedValue(new Error('profile missing'))
    const onSuccess = jest.fn()
    const { result } = renderHook(() => useOneClickSiwe({ onSuccess }))

    let returned: unknown
    await act(async () => {
      returned = await result.current.signIn()
    })

    expect(returned).toBeNull()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(result.current.status).toBe('error')
  })

  it('does not return a useSiweAuth result when session/profile completion fails', async () => {
    queueSuccessfulServerVerification()
    mockEstablishRequiredSiweSession.mockRejectedValue(new Error('OTP failed'))
    const { result } = renderHook(() => useSiweAuth())

    let returned: unknown
    await act(async () => {
      returned = await result.current.signIn()
    })

    expect(returned).toBeNull()
    expect(result.current.error).toBeTruthy()
  })

  it('returns the verified useSiweAuth result only after required completion', async () => {
    queueSuccessfulServerVerification()
    const { result } = renderHook(() => useSiweAuth())

    let returned: unknown
    await act(async () => {
      returned = await result.current.signIn()
    })

    expect(mockEstablishRequiredSiweSession).toHaveBeenCalledWith(
      validResult,
      expect.objectContaining({
        expectedWalletAddress: WALLET_ADDRESS,
        signal: expect.any(Object),
        isCurrent: expect.any(Function),
      })
    )
    expect(returned).toEqual(validResult)
    expect(result.current.error).toBeNull()
  })

  it('rolls back and suppresses one-click success when unmounted during completion', async () => {
    queueSuccessfulServerVerification()
    const completion = deferred<unknown>()
    mockEstablishRequiredSiweSession.mockReturnValue(completion.promise)
    const onSuccess = jest.fn()
    const onError = jest.fn()
    const { result, unmount } = renderHook(() => useOneClickSiwe({ onSuccess, onError }))

    let signInPromise!: Promise<unknown>
    act(() => {
      signInPromise = result.current.signIn()
    })
    await waitFor(() => expect(mockEstablishRequiredSiweSession).toHaveBeenCalledTimes(1))

    unmount()
    let returned: unknown
    await act(async () => {
      completion.resolve(completedSession)
      returned = await signInPromise
    })

    expect(returned).toBeNull()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(mockRollbackSiweSessionIfCurrent).toHaveBeenCalledWith(
      'user-1',
      'completed-access-token'
    )
  })

  it('invalidates an A sign-in when the wallet switches to B during completion', async () => {
    queueSuccessfulServerVerification()
    const completion = deferred<unknown>()
    mockEstablishRequiredSiweSession.mockReturnValue(completion.promise)
    const { result, rerender } = renderHook(() => useSiweAuth())

    let signInPromise!: Promise<unknown>
    act(() => {
      signInPromise = result.current.signIn()
    })
    await waitFor(() => expect(mockEstablishRequiredSiweSession).toHaveBeenCalledTimes(1))

    mockUseAccount.mockReturnValue({
      address: SECOND_WALLET_ADDRESS,
      chainId: 8453,
      isConnected: true,
      isConnecting: false,
    })
    rerender()

    let returned: unknown
    await act(async () => {
      completion.resolve(completedSession)
      returned = await signInPromise
    })

    expect(returned).toBeNull()
    expect(result.current.error).toBeNull()
    expect(result.current.isLoading).toBe(false)
    expect(mockRollbackSiweSessionIfCurrent).toHaveBeenCalledWith(
      'user-1',
      'completed-access-token'
    )
  })

  it('rejects a link response for a wallet other than the signed wallet', async () => {
    const fetchMock = global.fetch as jest.Mock
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ nonce: 'nonce' }))
      .mockResolvedValueOnce(jsonResponse({ walletAddress: SECOND_WALLET_ADDRESS }))
    mockGetToken.mockResolvedValue('access-token')
    const { result } = renderHook(() => useSiweAuth())

    let returned: unknown
    await act(async () => {
      returned = await result.current.linkWallet()
    })

    expect(returned).toBeNull()
    expect(result.current.error).toBeTruthy()
  })

  it('signs a Base (8453) SIWE message even when the wallet is on another chain', async () => {
    mockUseAccount.mockReturnValue({
      address: WALLET_ADDRESS,
      chainId: 42161,
      isConnected: true,
      isConnecting: false,
    })
    const fetchMock = global.fetch as jest.Mock
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ nonce: 'nonce' }))
      .mockResolvedValueOnce(jsonResponse({ walletAddress: WALLET_ADDRESS }))
    mockGetToken.mockResolvedValue('access-token')
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.linkWallet()
    })

    // The link/verify routes reject any chainId other than 8453.
    expect(SiweMessage).toHaveBeenCalledWith(expect.objectContaining({ chainId: 8453 }))
    expect(SiweMessage).not.toHaveBeenCalledWith(expect.objectContaining({ chainId: 42161 }))
  })

  describe('wallet bound to no account (#955 D-08)', () => {
    const unboundBody = { status: 'wallet_unbound', walletAddress: WALLET_ADDRESS }

    function postedBodies(): Array<Record<string, unknown>> {
      return (global.fetch as jest.Mock).mock.calls
        .filter(([url]) => url === '/api/auth/siwe/verify')
        .map(([, init]) => JSON.parse((init as { body: string }).body))
    }

    it('stops at an unbound choice without creating or establishing a session', async () => {
      queueSuccessfulServerVerification(unboundBody)
      const onSuccess = jest.fn()
      const onError = jest.fn()
      const { result } = renderHook(() => useOneClickSiwe({ onSuccess, onError }))

      let returned: unknown
      await act(async () => {
        returned = await result.current.signIn()
      })

      expect(returned).toBeNull()
      expect(result.current.status).toBe('unbound')
      expect(result.current.isLoading).toBe(false)
      expect(result.current.error).toBeNull()
      expect(onSuccess).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      expect(mockEstablishRequiredSiweSession).not.toHaveBeenCalled()
      expect(postedBodies()).toEqual([{ message: 'prepared-siwe-message', signature: '0xsigned' }])
    })

    it('creates the account only on explicit confirmation with a fresh nonce and signature', async () => {
      queueSuccessfulServerVerification(unboundBody)
      const onSuccess = jest.fn()
      const { result } = renderHook(() => useOneClickSiwe({ onSuccess }))
      await act(async () => {
        await result.current.signIn()
      })
      expect(result.current.status).toBe('unbound')

      const created = { ...validResult, action: 'new_user' as const }
      queueSuccessfulServerVerification(created)
      let returned: unknown
      await act(async () => {
        returned = await result.current.createAccount()
      })

      expect(returned).toEqual(created)
      expect(result.current.status).toBe('success')
      expect(onSuccess).toHaveBeenCalledWith(created)
      const nonceCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url]) => url === '/api/auth/siwe/nonce'
      )
      expect(nonceCalls).toHaveLength(2)
      expect(mockSignMessageAsync).toHaveBeenCalledTimes(2)
      expect(postedBodies()[1]).toEqual({
        message: 'prepared-siwe-message',
        signature: '0xsigned',
        createAccount: true,
      })
      expect(SiweMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ statement: en.siweCreateAccountStatement })
      )
    })

    it('refuses createAccount unless the server reported this wallet as unbound', async () => {
      const { result } = renderHook(() => useOneClickSiwe())

      let returned: unknown
      await act(async () => {
        returned = await result.current.createAccount()
      })

      expect(returned).toBeNull()
      expect(global.fetch).not.toHaveBeenCalled()
      expect(mockSignMessageAsync).not.toHaveBeenCalled()
    })

    it('treats an unbound answer for a different wallet as a failure', async () => {
      queueSuccessfulServerVerification({ ...unboundBody, walletAddress: SECOND_WALLET_ADDRESS })
      const { result } = renderHook(() => useOneClickSiwe())

      await act(async () => {
        await result.current.signIn()
      })

      expect(result.current.status).toBe('error')
    })

    it('never treats a create request that comes back unbound as success', async () => {
      queueSuccessfulServerVerification(unboundBody)
      const onSuccess = jest.fn()
      const { result } = renderHook(() => useOneClickSiwe({ onSuccess }))
      await act(async () => {
        await result.current.signIn()
      })
      queueSuccessfulServerVerification(unboundBody)
      await act(async () => {
        await result.current.createAccount()
      })

      expect(result.current.status).toBe('error')
      expect(onSuccess).not.toHaveBeenCalled()
      expect(mockEstablishRequiredSiweSession).not.toHaveBeenCalled()
    })

    it('reports an unbound wallet from useSiweAuth.signIn instead of a session', async () => {
      queueSuccessfulServerVerification(unboundBody)
      const { result } = renderHook(() => useSiweAuth())

      let returned: unknown
      await act(async () => {
        returned = await result.current.signIn()
      })

      expect(returned).toBeNull()
      expect(result.current.error).toBe(en.siweWalletUnbound)
      expect(mockEstablishRequiredSiweSession).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['wallet_owned_by_wallet_account', 'siweConflictWalletAccount'],
    ['wallet_owned_by_other_account', 'siweConflictOtherAccount'],
    ['account_has_other_wallet', 'siweConflictAccountHasOtherWallet'],
  ])('explains a %s link conflict with next steps', async (code, messageKey) => {
    const fetchMock = global.fetch as jest.Mock
    fetchMock.mockResolvedValueOnce(jsonResponse({ nonce: 'nonce' })).mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: 'This wallet is already linked to another account', code }),
    })
    mockGetToken.mockResolvedValue('access-token')
    const { result } = renderHook(() => useSiweAuth())

    await act(async () => {
      await result.current.linkWallet()
    })

    expect(result.current.error).toBe(en[messageKey as keyof typeof en])
    expect(result.current.errorCode).toBe(code)

    act(() => result.current.clearError())
    expect(result.current.error).toBeNull()
    expect(result.current.errorCode).toBeNull()
  })
})
