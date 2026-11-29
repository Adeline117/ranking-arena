/**
 * @jest-environment node
 */
import type { Job } from 'bullmq'
import type { AccountPurgeDeps, AccountPurgeReport } from '@/lib/account/purge-deleted-accounts'

const alertMock = jest.fn()
const purgeMock = jest.fn()
const countMock = jest.fn()
const createClientMock = jest.fn()
const stripeCancelMock = jest.fn()
const stripeConstructorMock = jest.fn()

jest.mock('../../../connection', () => ({ getConnection: () => ({ redis: true }) }))
jest.mock('@/lib/ingest/alerting', () => ({
  alert: (...args: unknown[]) => alertMock(...args),
}))
jest.mock('@/lib/account/purge-deleted-accounts', () => ({
  purgeExpiredDeletedAccounts: (deps: unknown) => purgeMock(deps),
  countExpiredDeletedAccounts: (...args: unknown[]) => countMock(...args),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClientMock(...args),
}))
jest.mock('stripe', () => ({
  __esModule: true,
  default: class {
    subscriptions = { cancel: stripeCancelMock }
    constructor(...args: unknown[]) {
      stripeConstructorMock(...args)
    }
  },
}))

import { processAccountPurge } from '../account-purge'

const job = {} as Job
const ENV_KEYS = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'STRIPE_SECRET_KEY',
  'ACCOUNT_PURGE_ENABLED',
]
const savedEnv: Record<string, string | undefined> = {}

function report(overrides: Partial<AccountPurgeReport> = {}): AccountPurgeReport {
  return {
    candidates: 0,
    purged: 0,
    skipped: 0,
    deferred: 0,
    failed: 0,
    notAttempted: 0,
    errors: [],
    ...overrides,
  }
}

function passedDeps(): AccountPurgeDeps {
  return purgeMock.mock.calls[0][0] as AccountPurgeDeps
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key'
  delete process.env.STRIPE_SECRET_KEY
  process.env.ACCOUNT_PURGE_ENABLED = '1'
  alertMock.mockReset().mockResolvedValue(undefined)
  purgeMock.mockReset().mockResolvedValue(report())
  countMock.mockReset().mockResolvedValue(0)
  createClientMock.mockReset().mockReturnValue({ fixtureClient: true })
  stripeCancelMock.mockReset().mockResolvedValue({ status: 'canceled' })
  stripeConstructorMock.mockReset()
  for (const method of ['log', 'warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation(() => {})
  }
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  jest.restoreAllMocks()
})

describe('account purge processor', () => {
  it('erases nothing without ACCOUNT_PURGE_ENABLED=1 and reports how many accounts are waiting', async () => {
    delete process.env.ACCOUNT_PURGE_ENABLED
    countMock.mockResolvedValue(3)

    await expect(processAccountPurge(job)).resolves.toMatchObject({
      candidates: 3,
      purged: 0,
      notAttempted: 3,
    })

    expect(purgeMock).not.toHaveBeenCalled()
    expect(stripeConstructorMock).not.toHaveBeenCalled()
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock.mock.calls[0][1].message).toContain('3 account(s)')
  })

  it('reports to the digest when the count itself fails while not enabled', async () => {
    delete process.env.ACCOUNT_PURGE_ENABLED
    countMock.mockRejectedValue(new Error('Counting expired accounts failed: boom'))

    await expect(processAccountPurge(job)).rejects.toThrow('boom')

    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock.mock.calls[0][1].message).toContain('did not run')
  })

  it('stays quiet when not enabled and no account is waiting', async () => {
    process.env.ACCOUNT_PURGE_ENABLED = 'true'
    countMock.mockResolvedValue(0)

    await processAccountPurge(job)

    expect(purgeMock).not.toHaveBeenCalled()
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('runs the shared purge with a service-role client and stays quiet when nothing failed', async () => {
    purgeMock.mockResolvedValue(report({ candidates: 2, purged: 2 }))

    await expect(processAccountPurge(job)).resolves.toMatchObject({ candidates: 2, purged: 2 })

    expect(createClientMock.mock.calls[0].slice(0, 2)).toEqual([
      'https://fixture.invalid',
      'fixture-service-key',
    ])
    expect(passedDeps().supabase).toEqual({ fixtureClient: true })
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('passes no Stripe canceller when the worker has no Stripe key', async () => {
    await processAccountPurge(job)

    expect(passedDeps().cancelSubscription).toBeNull()
    expect(stripeConstructorMock).not.toHaveBeenCalled()
  })

  it('cancels through Stripe when the worker has a Stripe key', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_fixture'
    await processAccountPurge(job)

    await passedDeps().cancelSubscription?.('sub_1')
    expect(stripeConstructorMock.mock.calls[0][0]).toBe('sk_test_fixture')
    expect(stripeCancelMock).toHaveBeenCalledWith('sub_1')
  })

  it('puts failed and deferred accounts in the digest without paging', async () => {
    purgeMock.mockResolvedValue(
      report({
        candidates: 3,
        purged: 1,
        failed: 1,
        deferred: 1,
        errors: ['Failed to delete user-a: Auth delete failed: boom'],
      })
    )

    await expect(processAccountPurge(job)).resolves.toMatchObject({ failed: 1, deferred: 1 })

    expect(alertMock).toHaveBeenCalledTimes(1)
    const [, alertPayload] = alertMock.mock.calls[0]
    expect(alertPayload).toMatchObject({ sourceSlug: 'framework', tier: 'maint' })
    expect(alertPayload.page).toBeUndefined()
    expect(alertPayload.message).toContain('1 failed / 1 deferred of 3')
    expect(alertPayload.message).toContain('Auth delete failed: boom')
  })

  it('fails the job and records a digest entry when the purge cannot run', async () => {
    purgeMock.mockRejectedValue(new Error('Listing expired accounts failed: connection reset'))

    await expect(processAccountPurge(job)).rejects.toThrow('connection reset')
    expect(alertMock.mock.calls[0][1].message).toContain('account purge did not run')
  })

  it('fails closed, with a digest entry, when the Supabase credentials are missing', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY

    await expect(processAccountPurge(job)).rejects.toThrow('SUPABASE_SERVICE_ROLE_KEY not set')
    expect(purgeMock).not.toHaveBeenCalled()
    expect(alertMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the purge failure as the job error when the digest is unreachable too', async () => {
    purgeMock.mockRejectedValue(new Error('purge down'))
    alertMock.mockRejectedValue(new Error('redis down'))

    await expect(processAccountPurge(job)).rejects.toThrow('purge down')
  })
})
