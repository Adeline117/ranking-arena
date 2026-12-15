/**
 * @jest-environment node
 */
import type { Job } from 'bullmq'
import type { ModerationExpiryDeps } from '@/lib/moderation/expire-moderation'

const alertMock = jest.fn()
const expireMock = jest.fn()
const createClientMock = jest.fn()

jest.mock('../../../connection', () => ({ getConnection: () => ({ redis: true }) }))
jest.mock('@/lib/ingest/alerting', () => ({
  alert: (...args: unknown[]) => alertMock(...args),
}))
jest.mock('@/lib/moderation/expire-moderation', () => ({
  expireModerationState: (deps: unknown) => expireMock(deps),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClientMock(...args),
}))

import { processModerationExpiry } from '../moderation-expiry'

const job = {} as Job
const ENV_KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key'
  alertMock.mockReset().mockResolvedValue(undefined)
  expireMock.mockReset().mockResolvedValue({ count: 2, unbannedUserIds: ['a'], mutesCleared: 1 })
  createClientMock.mockReset().mockReturnValue({ fixtureClient: true })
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

describe('moderation expiry processor', () => {
  it('runs the shared expiry with a service-role client and stays quiet on success', async () => {
    await expect(processModerationExpiry(job)).resolves.toMatchObject({ count: 2 })

    expect(createClientMock.mock.calls[0].slice(0, 2)).toEqual([
      'https://fixture.invalid',
      'fixture-service-key',
    ])
    expect((expireMock.mock.calls[0][0] as ModerationExpiryDeps).supabase).toEqual({
      fixtureClient: true,
    })
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('fails loudly, with a digest entry, when the Supabase credentials are missing', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY

    await expect(processModerationExpiry(job)).rejects.toThrow('SUPABASE_SERVICE_ROLE_KEY not set')
    expect(expireMock).not.toHaveBeenCalled()
    expect(createClientMock).not.toHaveBeenCalled()
    expect(alertMock).toHaveBeenCalledTimes(1)
    const [, payload] = alertMock.mock.calls[0]
    expect(payload).toMatchObject({ sourceSlug: 'framework', tier: 'maint' })
    expect(payload.page).toBeUndefined()
    expect(payload.message).toContain('Moderation expiry')
  })

  it('fails the job and records a digest entry when the database update fails', async () => {
    expireMock.mockRejectedValue(new Error('moderation expiry ban expiry failed: timeout'))

    await expect(processModerationExpiry(job)).rejects.toThrow('ban expiry failed')
    expect(alertMock.mock.calls[0][1].message).toContain('ban expiry failed: timeout')
  })

  it('keeps the database failure as the job error when the digest is unreachable too', async () => {
    expireMock.mockRejectedValue(new Error('update down'))
    alertMock.mockRejectedValue(new Error('redis down'))

    await expect(processModerationExpiry(job)).rejects.toThrow('update down')
  })
})
