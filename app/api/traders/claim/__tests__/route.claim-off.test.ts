/**
 * Launch scope (#1594): trader claim is outside the first launch. With the
 * flag off every claim handler answers 404 before rate limiting, auth or any
 * database read.
 */

jest.mock('next/server', () => {
  class MockNextResponse {
    status: number
    private readonly body: unknown
    headers = new Map<string, string>()
    constructor(body: unknown, init: { status?: number } = {}) {
      this.body = body
      this.status = init.status ?? 200
    }
    static json(body: unknown, init?: { status?: number }) {
      return new MockNextResponse(body, init)
    }
    async json() {
      return this.body
    }
  }
  return { NextResponse: MockNextResponse }
})

const mockRequireAuth = jest.fn()
const mockGetAuthUser = jest.fn()
const mockGetSupabaseAdmin = jest.fn()
const mockCheckRateLimit = jest.fn()

jest.mock('@/lib/api', () => ({
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  RateLimitPresets: { read: {}, write: {}, sensitive: {} },
  success: jest.fn(),
  handleError: jest.fn(),
  validateString: jest.fn(),
  validateEnum: jest.fn(),
  validateUUID: jest.fn(),
}))
jest.mock('@/lib/supabase/server', () => ({
  getAuthUser: (...args: unknown[]) => mockGetAuthUser(...args),
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))
jest.mock('@/lib/api/with-admin-auth', () => ({
  withAdminAuth: () => async () => {
    throw new Error('admin handler must not run while claim is off')
  },
}))
jest.mock('@/lib/data/trader-claims', () => ({}))
jest.mock('@/lib/data/linked-traders', () => ({ invalidateLinkedTraderCache: jest.fn() }))
jest.mock('@/lib/data/notifications', () => ({ sendNotification: jest.fn() }))
jest.mock('@/lib/notifications/activity-alerts', () => ({ notifyTraderClaim: jest.fn() }))
jest.mock('@/lib/services/wallet-verification', () => ({}))
jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))
jest.mock('@/lib/features', () => ({
  claimFeatureGuard: () => {
    const { NextResponse } = jest.requireMock('next/server')
    return NextResponse.json({ error: 'Feature not available' }, { status: 404 })
  },
}))

import { GET as GET_CLAIM, POST as POST_CLAIM } from '../route'
import { GET as GET_STATUS } from '../status/route'
import { POST as POST_VERIFY_WALLET } from '../verify-wallet/route'
import { POST as POST_WALLET_CHALLENGE } from '../wallet-challenge/route'
import { PUT as PUT_PROFILE } from '../profile/route'
import { POST as POST_REVIEW } from '../review/route'
import {
  GET as GET_LINKED,
  PATCH as PATCH_LINKED,
  DELETE as DELETE_LINKED,
} from '../../linked/route'
import { GET as GET_ADMIN_CLAIMS } from '../../../admin/claims/route'

const request = {
  json: jest.fn(),
  url: 'http://localhost/api/traders/claim',
  nextUrl: new URL('http://localhost/api/traders/claim'),
  headers: { get: () => null },
} as never

describe('claim APIs with the claim flag off', () => {
  beforeEach(() => {
    mockRequireAuth.mockClear()
    mockGetAuthUser.mockClear()
    mockGetSupabaseAdmin.mockClear()
    mockCheckRateLimit.mockClear()
  })

  it.each([
    ['GET /api/traders/claim', () => GET_CLAIM(request)],
    ['POST /api/traders/claim', () => POST_CLAIM(request)],
    ['GET /api/traders/claim/status', () => GET_STATUS(request)],
    ['POST /api/traders/claim/verify-wallet', () => POST_VERIFY_WALLET(request)],
    ['POST /api/traders/claim/wallet-challenge', () => POST_WALLET_CHALLENGE(request)],
    ['PUT /api/traders/claim/profile', () => PUT_PROFILE(request)],
    ['GET /api/traders/linked', () => GET_LINKED(request)],
    ['PATCH /api/traders/linked', () => PATCH_LINKED(request)],
    ['DELETE /api/traders/linked', () => DELETE_LINKED(request)],
    // Admin review surfaces: closed as well.
    ['POST /api/traders/claim/review (admin)', () => POST_REVIEW(request)],
    ['GET /api/admin/claims (admin)', () => GET_ADMIN_CLAIMS(request)],
  ])('%s answers 404 before auth or any read', async (_name, call) => {
    const response = await call()

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Feature not available' })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockRequireAuth).not.toHaveBeenCalled()
    expect(mockGetAuthUser).not.toHaveBeenCalled()
    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled()
    expect(request.json).not.toHaveBeenCalled()
  })
})
