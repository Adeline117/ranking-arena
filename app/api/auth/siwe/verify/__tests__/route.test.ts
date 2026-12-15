jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

const mockCheckRateLimit = jest.fn()
jest.mock('@/lib/utils/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  RateLimitPresets: { auth: { name: 'auth-test-policy' } },
}))

const VALID_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'
const WALLET_EMAIL = `${VALID_ADDRESS}@wallet.arena`
const STORED_NONCE = 'stored-nonce-value'

const mockDeleteCookie = jest.fn()
const mockGetCookie = jest.fn()
jest.mock('next/headers', () => ({
  cookies: jest.fn(async () => ({ get: mockGetCookie, delete: mockDeleteCookie })),
}))

jest.mock('viem', () => ({
  isAddress: jest.fn((address: string) => /^0x[0-9a-fA-F]{40}$/.test(address)),
}))

const mockVerify = jest.fn()
jest.mock('siwe', () => ({
  SiweMessage: jest.fn().mockImplementation(() => ({ verify: mockVerify })),
}))

const mockFrom = jest.fn()
const mockSelect = jest.fn()
const mockEq = jest.fn()
const mockIs = jest.fn()
const mockUpdate = jest.fn()
const mockMaybeSingle = jest.fn()
const query = {
  select: mockSelect,
  eq: mockEq,
  is: mockIs,
  update: mockUpdate,
  maybeSingle: mockMaybeSingle,
}
const mockGenerateLink = jest.fn()
const mockCreateUser = jest.fn()
const mockGetUserById = jest.fn()
const mockGetSupabaseAdmin = jest.fn()
const mockRpc = jest.fn()

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))

jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))

import { POST } from '../route'

function makeRequest(
  body: unknown,
  options: { host?: string | null; origin?: string | null; rejectJson?: boolean } = {}
) {
  const host = options.host === undefined ? 'localhost:3000' : options.host
  const origin = options.origin === undefined ? 'http://localhost:3000' : options.origin
  return {
    json: options.rejectJson
      ? async () => {
          throw new Error('malformed json')
        }
      : async () => body,
    headers: {
      get: (key: string) => {
        if (key.toLowerCase() === 'host') return host
        if (key.toLowerCase() === 'origin') return origin
        return null
      },
    },
  } as unknown as import('next/server').NextRequest
}

function validFields(overrides: Record<string, unknown> = {}) {
  return {
    address: VALID_ADDRESS,
    domain: 'localhost:3000',
    uri: 'http://localhost:3000',
    chainId: 8453,
    nonce: STORED_NONCE,
    issuedAt: new Date().toISOString(),
    ...overrides,
  }
}

const existingProfile = {
  id: 'user-1',
  handle: 'alice',
  email: 'alice@test.com',
  wallet_address: VALID_ADDRESS,
}

describe('POST /api/auth/siwe/verify', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCheckRateLimit.mockResolvedValue(null)
    mockGetCookie.mockReturnValue({ value: STORED_NONCE })
    mockVerify.mockResolvedValue({ success: true, error: null, data: validFields() })

    mockRpc.mockResolvedValue({ data: true, error: null })
    mockFrom.mockReturnValue(query)
    mockSelect.mockReturnValue(query)
    mockEq.mockReturnValue(query)
    mockIs.mockReturnValue(query)
    mockUpdate.mockReturnValue(query)
    mockMaybeSingle.mockResolvedValue({ data: existingProfile, error: null })
    mockGenerateLink.mockResolvedValue({
      data: { properties: { hashed_token: 'verification-token' } },
      error: null,
    })
    mockCreateUser.mockResolvedValue({ data: { user: null }, error: new Error('unexpected') })
    mockGetUserById.mockResolvedValue({
      data: { user: { id: 'user-1', email: 'alice@test.com' } },
      error: null,
    })
    mockGetSupabaseAdmin.mockReturnValue({
      from: mockFrom,
      rpc: mockRpc,
      auth: {
        admin: {
          generateLink: mockGenerateLink,
          createUser: mockCreateUser,
          getUserById: mockGetUserById,
        },
      },
    })
  })

  it.each([
    [{ signature: '0xabc' }, 'missing message'],
    [{ message: 'hello' }, 'missing signature'],
    [{ message: 123, signature: '0xabc' }, 'non-string message'],
    [{ message: 'hello', signature: '0xabc', userId: 'attacker' }, 'unknown field'],
  ])('rejects an invalid request body (%s: %s)', async (body) => {
    const response = await POST(makeRequest(body))

    expect(response.status).toBe(400)
    expect(mockVerify).not.toHaveBeenCalled()
    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and an expired nonce', async () => {
    expect((await POST(makeRequest(null, { rejectJson: true }))).status).toBe(400)

    mockGetCookie.mockReturnValue(undefined)
    expect((await POST(makeRequest({ message: 'hello', signature: '0xabc' }))).status).toBe(400)
    expect(mockVerify).not.toHaveBeenCalled()
  })

  it('rejects invalid signatures, origin/domain/chain mismatches, and invalid addresses', async () => {
    mockVerify.mockResolvedValueOnce({ success: false, error: 'bad signature', data: null })
    expect((await POST(makeRequest({ message: 'hello', signature: '0xbad' }))).status).toBe(401)

    mockVerify.mockResolvedValueOnce({
      success: true,
      error: null,
      data: validFields({ chainId: 1 }),
    })
    expect((await POST(makeRequest({ message: 'hello', signature: '0xabc' }))).status).toBe(400)

    mockVerify.mockResolvedValueOnce({
      success: true,
      error: null,
      data: validFields({ domain: 'evil.example' }),
    })
    expect((await POST(makeRequest({ message: 'hello', signature: '0xabc' }))).status).toBe(400)

    mockVerify.mockResolvedValueOnce({
      success: true,
      error: null,
      data: validFields({ address: 'not-an-address' }),
    })
    expect((await POST(makeRequest({ message: 'hello', signature: '0xabc' }))).status).toBe(400)
  })

  it('requires both Host and Origin headers', async () => {
    expect(
      (
        await POST(
          makeRequest(
            { message: 'hello', signature: '0xabc' },
            { host: null, origin: 'http://localhost:3000' }
          )
        )
      ).status
    ).toBe(400)
    expect(
      (
        await POST(
          makeRequest(
            { message: 'hello', signature: '0xabc' },
            { host: 'localhost:3000', origin: null }
          )
        )
      ).status
    ).toBe(400)
  })

  it('returns token, email, and exact identity only after all existing-user lookups succeed', async () => {
    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      action: 'existing_user',
      userId: 'user-1',
      handle: 'alice',
      walletAddress: VALID_ADDRESS,
      email: 'alice@test.com',
      verificationToken: 'verification-token',
    })
    expect(mockDeleteCookie).toHaveBeenCalledWith('siwe-nonce')
    expect(mockGetUserById).toHaveBeenCalledWith('user-1')
    expect(mockGenerateLink).toHaveBeenCalledWith({
      type: 'magiclink',
      email: 'alice@test.com',
    })
  })

  it('fails closed when the wallet lookup errors', async () => {
    mockMaybeSingle.mockResolvedValueOnce({
      data: null,
      error: { code: 'XX001', message: 'lookup failed' },
    })

    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(503)
    expect(mockCreateUser).not.toHaveBeenCalled()
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it.each([
    [{ data: { user: null }, error: null }, 'missing auth user'],
    [
      { data: { user: { id: 'other-user', email: 'alice@test.com' } }, error: null },
      'wrong auth user',
    ],
    [{ data: { user: { id: 'user-1', email: null } }, error: null }, 'missing auth email'],
    [{ data: { user: null }, error: { code: 'auth_down' } }, 'auth lookup error'],
  ])('fails closed when the exact auth identity is unavailable (%s: %s)', async (authResult) => {
    mockGetUserById.mockResolvedValue(authResult)

    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(503)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it.each([
    [{ data: null, error: { code: 'link_failed' } }, 'generateLink error'],
    [{ data: { properties: {} }, error: null }, 'missing token'],
  ])('fails closed when a usable verification token is not issued (%s: %s)', async (linkResult) => {
    mockGenerateLink.mockResolvedValue(linkResult)

    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(503)
  })

  it('does not create an account for an unbound wallet without explicit confirmation', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null }) // wallet_address lookup
      .mockResolvedValueOnce({ data: null, error: null }) // wallet-account email lookup

    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'wallet_unbound',
      walletAddress: VALID_ADDRESS,
    })
    // The verified nonce is still single-use: the confirmation must re-sign.
    expect(mockDeleteCookie).toHaveBeenCalledWith('siwe-nonce')
    expect(mockCreateUser).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockGenerateLink).not.toHaveBeenCalled()
    expect(mockEq).toHaveBeenCalledWith('wallet_address', VALID_ADDRESS)
    expect(mockEq).toHaveBeenCalledWith('email', WALLET_EMAIL)
  })

  it('fails closed when the wallet-account lookup errors for an unbound wallet', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: 'XX003', message: 'lookup failed' } })

    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(503)
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it.each([
    [{ message: 'hello', signature: '0xabc', createAccount: false }, 'false'],
    [{ message: 'hello', signature: '0xabc', createAccount: 'true' }, 'string'],
    [{ message: 'hello', signature: '0xabc', createAccount: 1 }, 'number'],
  ])('accepts only a literal true confirmation (%s: %s)', async (body) => {
    const response = await POST(makeRequest(body))

    expect(response.status).toBe(400)
    expect(mockVerify).not.toHaveBeenCalled()
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it('cannot replay the probe signature as a create confirmation once the nonce is consumed', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    const probe = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))
    expect(await probe.json()).toMatchObject({ status: 'wallet_unbound' })
    expect(mockDeleteCookie).toHaveBeenCalledWith('siwe-nonce')

    // Cookie is gone after consumption: the same message+signature is refused
    // before signature verification or any account mutation.
    mockGetCookie.mockReturnValue(undefined)
    const replay = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )
    expect(replay.status).toBe(400)

    // A newly issued nonce does not match the old signed message either.
    mockGetCookie.mockReturnValue({ value: 'fresh-nonce' })
    mockVerify.mockResolvedValueOnce({ success: false, error: 'nonce mismatch', data: null })
    const staleSignature = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )
    expect(staleSignature.status).toBe(401)
    expect(mockVerify).toHaveBeenLastCalledWith({ signature: '0xabc', nonce: 'fresh-nonce' })
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it('still enforces domain, origin and chain on a create confirmation', async () => {
    mockVerify.mockResolvedValueOnce({
      success: true,
      error: null,
      data: validFields({ uri: 'https://evil.example' }),
    })
    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(400)
    expect(mockDeleteCookie).not.toHaveBeenCalled()
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it('logs a bound wallet in without the confirmation flag and never creates a user', async () => {
    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ action: 'existing_user', userId: 'user-1' })
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it('uses only the trigger-provisioned row for a confirmed new wallet user', async () => {
    const provisionedProfile = {
      id: 'new-user',
      handle: '0x123456_unique',
      email: WALLET_EMAIL,
      wallet_address: null,
    }
    const boundProfile = { ...provisionedProfile, wallet_address: VALID_ADDRESS }
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: provisionedProfile, error: null })
      .mockResolvedValueOnce({ data: boundProfile, error: null })
    mockCreateUser.mockResolvedValue({
      data: { user: { id: 'new-user', email: WALLET_EMAIL } },
      error: null,
    })
    mockGetUserById.mockResolvedValue({
      data: { user: { id: 'new-user', email: WALLET_EMAIL } },
      error: null,
    })

    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      action: 'new_user',
      userId: 'new-user',
      handle: '0x123456_unique',
      email: WALLET_EMAIL,
      verificationToken: 'verification-token',
    })
    expect(mockDeleteCookie).toHaveBeenCalledWith('siwe-nonce')
    expect(mockCreateUser).toHaveBeenCalledTimes(1)
    expect(mockCreateUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: WALLET_EMAIL,
        email_confirm: true,
        app_metadata: { siwe_wallet: VALID_ADDRESS },
      })
    )
    expect(mockUpdate).toHaveBeenCalledWith({ wallet_address: VALID_ADDRESS })
    expect(mockIs).toHaveBeenCalledWith('wallet_address', null)
    expect(query).not.toHaveProperty('insert')
    expect(query).not.toHaveProperty('upsert')
  })

  it('fails closed instead of recreating a missing trigger-provisioned profile', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    mockCreateUser.mockResolvedValue({
      data: { user: { id: 'new-user', email: WALLET_EMAIL } },
      error: null,
    })

    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(503)
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it('fails closed on a wallet-binding error or zero-row update', async () => {
    const provisionedProfile = {
      id: 'new-user',
      handle: 'wallet-user',
      email: WALLET_EMAIL,
      wallet_address: null,
    }
    const confirmed = { message: 'hello', signature: '0xabc', createAccount: true }
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: provisionedProfile, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: 'XX002', message: 'write failed' } })
    mockCreateUser.mockResolvedValue({
      data: { user: { id: 'new-user', email: WALLET_EMAIL } },
      error: null,
    })

    expect((await POST(makeRequest(confirmed))).status).toBe(503)

    jest.clearAllMocks()
    mockCheckRateLimit.mockResolvedValue(null)
    mockGetCookie.mockReturnValue({ value: STORED_NONCE })
    mockVerify.mockResolvedValue({ success: true, error: null, data: validFields() })
    mockRpc.mockResolvedValue({ data: true, error: null })
    mockFrom.mockReturnValue(query)
    mockSelect.mockReturnValue(query)
    mockEq.mockReturnValue(query)
    mockIs.mockReturnValue(query)
    mockUpdate.mockReturnValue(query)
    mockGetSupabaseAdmin.mockReturnValue({
      from: mockFrom,
      rpc: mockRpc,
      auth: {
        admin: {
          generateLink: mockGenerateLink,
          createUser: mockCreateUser,
          getUserById: mockGetUserById,
        },
      },
    })
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: provisionedProfile, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: provisionedProfile, error: null })
    mockCreateUser.mockResolvedValue({
      data: { user: { id: 'new-user', email: WALLET_EMAIL } },
      error: null,
    })

    expect((await POST(makeRequest(confirmed))).status).toBe(503)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })

  it('signs back in to an earlier wallet-only account for this address without creating a user', async () => {
    const unboundProfile = {
      id: 'existing-wallet-user',
      handle: 'wallet-user',
      email: WALLET_EMAIL,
      wallet_address: null,
    }
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: unboundProfile, error: null })
      .mockResolvedValueOnce({
        data: { ...unboundProfile, wallet_address: VALID_ADDRESS },
        error: null,
      })
    mockGetUserById.mockResolvedValue({
      data: {
        user: {
          id: 'existing-wallet-user',
          email: WALLET_EMAIL,
          app_metadata: { provider: 'email', providers: ['email'], siwe_wallet: VALID_ADDRESS },
        },
      },
      error: null,
    })

    const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      action: 'existing_user',
      userId: 'existing-wallet-user',
      email: WALLET_EMAIL,
      verificationToken: 'verification-token',
    })
    expect(mockCreateUser).not.toHaveBeenCalled()
  })

  it('recovers a concurrently registered wallet auth user only through its required profile', async () => {
    const unboundProfile = {
      id: 'existing-wallet-user',
      handle: 'wallet-user',
      email: WALLET_EMAIL,
      wallet_address: null,
    }
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: unboundProfile, error: null })
      .mockResolvedValueOnce({
        data: { ...unboundProfile, wallet_address: VALID_ADDRESS },
        error: null,
      })
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: { code: 'email_exists', message: 'already registered' },
    })
    mockGetUserById.mockResolvedValue({
      data: {
        user: {
          id: 'existing-wallet-user',
          email: WALLET_EMAIL,
          app_metadata: { provider: 'email', providers: ['email'], siwe_wallet: VALID_ADDRESS },
        },
      },
      error: null,
    })

    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      action: 'existing_user',
      userId: 'existing-wallet-user',
      email: WALLET_EMAIL,
      verificationToken: 'verification-token',
    })
  })

  it('fails closed when an already-registered auth user has no profile', async () => {
    mockMaybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
    mockCreateUser.mockResolvedValue({
      data: { user: null },
      error: { code: 'email_exists', message: 'already registered' },
    })

    const response = await POST(
      makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
    )

    expect(response.status).toBe(503)
    expect(mockGenerateLink).not.toHaveBeenCalled()
  })
  describe('pre-registered <address>@wallet.arena accounts (#1255)', () => {
    const squatterProfile = {
      id: 'squatter',
      handle: 'squatter',
      email: WALLET_EMAIL,
      wallet_address: null,
    }

    function squatterAuth(appMetadata: Record<string, unknown>, email = WALLET_EMAIL) {
      mockGetUserById.mockResolvedValue({
        data: { user: { id: 'squatter', email, app_metadata: appMetadata } },
        error: null,
      })
    }

    it.each([
      [{ provider: 'email', providers: ['email'] }, WALLET_EMAIL, 'no marker (ordinary sign-up)'],
      [
        { provider: 'email', providers: ['email'], siwe_wallet: '0x' + 'ab'.repeat(20) },
        WALLET_EMAIL,
        'marker for another address',
      ],
      [{ siwe_wallet: 1 }, WALLET_EMAIL, 'non-string marker'],
      [{ siwe_wallet: VALID_ADDRESS }, 'someone@example.com', 'auth email moved away'],
    ])(
      'refuses an email-matched account with %s and binds or issues nothing (%s, %s)',
      async (appMetadata, authEmail) => {
        mockMaybeSingle
          .mockResolvedValueOnce({ data: null, error: null }) // wallet_address lookup
          .mockResolvedValueOnce({ data: squatterProfile, error: null }) // email lookup
        squatterAuth(appMetadata, authEmail)

        const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({ code: 'wallet_email_account_unverified' })
        expect(mockGetUserById).toHaveBeenCalledWith('squatter')
        expect(mockUpdate).not.toHaveBeenCalled()
        expect(mockCreateUser).not.toHaveBeenCalled()
        expect(mockGenerateLink).not.toHaveBeenCalled()
      }
    )

    it('refuses the email_exists fallback when the registered account has no marker', async () => {
      mockMaybeSingle
        .mockResolvedValueOnce({ data: null, error: null }) // wallet_address lookup
        .mockResolvedValueOnce({ data: null, error: null }) // email lookup (profile race)
        .mockResolvedValueOnce({ data: squatterProfile, error: null }) // fallback lookup
      mockCreateUser.mockResolvedValue({
        data: { user: null },
        error: { code: 'email_exists', message: 'already registered' },
      })
      squatterAuth({ provider: 'email', providers: ['email'] })

      const response = await POST(
        makeRequest({ message: 'hello', signature: '0xabc', createAccount: true })
      )

      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'wallet_email_account_unverified' })
      expect(mockUpdate).not.toHaveBeenCalled()
      expect(mockGenerateLink).not.toHaveBeenCalled()
    })

    it('fails closed when the marker lookup itself errors', async () => {
      mockMaybeSingle
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: squatterProfile, error: null })
      mockGetUserById.mockResolvedValue({ data: { user: null }, error: { code: 'auth_down' } })

      const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

      expect(response.status).toBe(503)
      expect(mockUpdate).not.toHaveBeenCalled()
      expect(mockGenerateLink).not.toHaveBeenCalled()
    })
  })

  describe('server-side single-use nonce (#1255)', () => {
    it('consumes the signed nonce server-side before any account lookup', async () => {
      const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

      expect(response.status).toBe(200)
      expect(mockRpc).toHaveBeenCalledWith('consume_siwe_nonce', { p_nonce: STORED_NONCE })
      expect(mockRpc.mock.invocationCallOrder[0]).toBeLessThan(mockFrom.mock.invocationCallOrder[0])
    })

    it('refuses a replayed signature carried with a hand-made cookie', async () => {
      // The attacker re-sends an old signed message and sets siwe-nonce to the
      // nonce inside it, so the SIWE signature check passes. The server-side
      // record was already consumed by the first sign-in.
      mockRpc.mockResolvedValue({ data: false, error: null })

      const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

      expect(response.status).toBe(401)
      expect(mockFrom).not.toHaveBeenCalled()
      expect(mockCreateUser).not.toHaveBeenCalled()
      expect(mockGenerateLink).not.toHaveBeenCalled()
    })

    it('fails closed when the nonce store is unavailable', async () => {
      mockRpc.mockResolvedValue({ data: null, error: { code: 'XX000' } })

      const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

      expect(response.status).toBe(503)
      expect(mockFrom).not.toHaveBeenCalled()
      expect(mockGenerateLink).not.toHaveBeenCalled()
    })

    it.each([
      [{ issuedAt: undefined }, 'no issuedAt'],
      [
        { issuedAt: new Date(Date.now() - 11 * 60_000).toISOString() },
        'issuedAt over 10 minutes old',
      ],
      [{ expirationTime: new Date(Date.now() - 1_000).toISOString() }, 'expirationTime passed'],
    ])('refuses a stale message without consuming the nonce (%s: %s)', async (overrides) => {
      mockVerify.mockResolvedValueOnce({ success: true, error: null, data: validFields(overrides) })

      const response = await POST(makeRequest({ message: 'hello', signature: '0xabc' }))

      expect(response.status).toBe(401)
      expect(mockRpc).not.toHaveBeenCalled()
      expect(mockGenerateLink).not.toHaveBeenCalled()
    })
  })
})
