/**
 * Launch scope (#1594): group chat is social. With the flag off every
 * /api/channels handler answers 404 before auth, rate limiting or any read.
 */

jest.mock('next/server', () => {
  class MockNextResponse {
    status: number
    private readonly body: unknown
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

const mockGetAuthUser = jest.fn()
const mockGetSupabaseAdmin = jest.fn()
const mockCheckRateLimit = jest.fn()

jest.mock('@/lib/supabase/server', () => ({
  getAuthUser: (...args: unknown[]) => mockGetAuthUser(...args),
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))
jest.mock('@/lib/utils/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  RateLimitPresets: { write: {}, read: {} },
}))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))
jest.mock('@/lib/features', () => ({
  socialFeatureGuard: () => {
    const { NextResponse } = jest.requireMock('next/server')
    return NextResponse.json({ error: 'Feature not available' }, { status: 404 })
  },
}))

import { GET, POST } from '../route'
import {
  GET as GET_CHANNEL,
  PATCH as PATCH_CHANNEL,
  DELETE as DELETE_CHANNEL,
} from '../[channelId]/route'
import { POST as POST_MESSAGE } from '../[channelId]/messages/route'

const request = { json: jest.fn(), nextUrl: new URL('http://localhost/api/channels') } as never
const context = { params: Promise.resolve({ channelId: 'c1' }) }

describe('/api/channels with social features off', () => {
  it.each([
    ['GET /api/channels', () => GET(request)],
    ['POST /api/channels', () => POST(request)],
    ['GET /api/channels/[channelId]', () => GET_CHANNEL(request, context)],
    ['PATCH /api/channels/[channelId]', () => PATCH_CHANNEL(request, context)],
    ['DELETE /api/channels/[channelId]', () => DELETE_CHANNEL(request, context)],
    ['POST /api/channels/[channelId]/messages', () => POST_MESSAGE(request, context)],
  ])('%s answers 404 without touching auth or the database', async (_name, call) => {
    const response = await call()

    expect(response.status).toBe(404)
    expect(mockGetAuthUser).not.toHaveBeenCalled()
    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled()
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
  })
})
