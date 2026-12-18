/**
 * Launch scope (#1594): paid checkout is outside the first launch. With the
 * flag off the routes that start a purchase answer 404 before rate limiting,
 * auth, the database or Stripe. The webhook, the customer portal and the
 * subscription read/cancel routes are not behind the flag: existing
 * subscribers must stay able to manage and cancel.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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

const mockStripeCall = jest.fn()
const mockGetSupabaseAdmin = jest.fn()
const mockCheckRateLimit = jest.fn()
const mockExtractUser = jest.fn()
const mockTipRuntimeEnabled = jest.fn()

jest.mock('@/lib/stripe', () => ({
  STRIPE_PRICE_IDS: {},
  STRIPE_API_PRICE_IDS: {},
  getOrCreateStripeCustomer: (...args: unknown[]) => mockStripeCall('customer', ...args),
  createCheckoutSession: (...args: unknown[]) => mockStripeCall('checkout', ...args),
  createOneTimePaymentSession: (...args: unknown[]) => mockStripeCall('one-time', ...args),
  getStripe: (...args: unknown[]) => mockStripeCall('client', ...args),
  assertProPriceReady: (...args: unknown[]) => mockStripeCall('pro-price', ...args),
  assertApiPriceReady: (...args: unknown[]) => mockStripeCall('api-price', ...args),
  assertStripePaymentRuntimeReady: (...args: unknown[]) => mockStripeCall('runtime', ...args),
}))
jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => mockGetSupabaseAdmin(),
}))
jest.mock('@/lib/utils/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  RateLimitPresets: { sensitive: {}, write: {}, read: {} },
}))
jest.mock('@/lib/auth/extract-user', () => ({
  extractUserFromRequest: (...args: unknown[]) => mockExtractUser(...args),
}))
jest.mock('@/lib/api/middleware', () => ({
  withAuth: () => async () => {
    throw new Error('authenticated handler must not run while checkout is off')
  },
}))
jest.mock('@/lib/security/tip-checkout-cutover', () => ({
  isTipCheckoutRuntimeEnabled: () => mockTipRuntimeEnabled(),
}))
jest.mock('@/lib/env', () => ({ env: {} }))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}))
jest.mock('@/lib/features', () => ({
  checkoutFeatureGuard: () => {
    const { NextResponse } = jest.requireMock('next/server')
    return NextResponse.json({ error: 'Feature not available' }, { status: 404 })
  },
}))

import { POST as POST_CREATE_CHECKOUT } from '../create-checkout/route'
import { POST as POST_CREATE_API_CHECKOUT } from '../create-api-checkout/route'
import { POST as POST_TIP_CHECKOUT } from '../../tip/checkout/route'

const request = {
  json: jest.fn(),
  url: 'http://localhost/api/stripe/create-checkout',
  nextUrl: new URL('http://localhost/api/stripe/create-checkout'),
  headers: { get: () => null },
} as never

describe('checkout APIs with the checkout flag off', () => {
  beforeEach(() => jest.clearAllMocks())

  it.each([
    ['POST /api/stripe/create-checkout', () => POST_CREATE_CHECKOUT(request)],
    ['POST /api/stripe/create-api-checkout', () => POST_CREATE_API_CHECKOUT(request)],
    ['POST /api/tip/checkout', () => POST_TIP_CHECKOUT(request)],
  ])('%s answers 404 without touching auth, the database or Stripe', async (_name, call) => {
    const response = await call()

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Feature not available' })
    expect(mockStripeCall).not.toHaveBeenCalled()
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockExtractUser).not.toHaveBeenCalled()
    expect(mockGetSupabaseAdmin).not.toHaveBeenCalled()
    expect(mockTipRuntimeEnabled).not.toHaveBeenCalled()
    expect(request.json).not.toHaveBeenCalled()
  })
})

describe('routes that stay open whatever the checkout flag says', () => {
  const read = (relativePath: string) =>
    readFileSync(join(process.cwd(), 'app/api', relativePath), 'utf8')

  it.each([
    'stripe/webhook/route.ts',
    'stripe/webhook/handlers/checkout.ts',
    'stripe/webhook/handlers/subscription.ts',
    'stripe/webhook/handlers/invoice.ts',
    'stripe/webhook/handlers/refund.ts',
    'stripe/portal/route.ts',
    'stripe/verify-session/route.ts',
    'subscription/route.ts',
    // Group pass: verifies a payment that already happened and activates free
    // trials; it creates no checkout and is closed by the social flag instead.
    'groups/subscribe/route.ts',
    'account/delete/route.ts',
    'account/recover/route.ts',
    'admin/sync-subscription/route.ts',
    'cron/reconcile-subscriptions/route.ts',
    'cron/subscription-expiry/route.ts',
  ])('%s does not reference the checkout flag', (relativePath) => {
    const source = read(relativePath)
    expect(source).not.toMatch(/checkoutFeatureGuard|features\.checkout/)
  })
})
