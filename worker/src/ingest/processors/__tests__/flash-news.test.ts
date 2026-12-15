/**
 * @jest-environment node
 */
import type { Job } from 'bullmq'
import type { FlashNewsFetchDeps } from '@/lib/flash-news/fetch-and-store'

const alertMock = jest.fn()
const fetchAndStoreMock = jest.fn()
const createClientMock = jest.fn()

jest.mock('../../../connection', () => ({ getConnection: () => ({ redis: true }) }))
jest.mock('@/lib/ingest/alerting', () => ({
  alert: (...args: unknown[]) => alertMock(...args),
}))
jest.mock('@/lib/flash-news/fetch-and-store', () => ({
  RSS_FEEDS: [{}, {}, {}],
  fetchAndStoreFlashNews: (deps: unknown) => fetchAndStoreMock(deps),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClientMock(...args),
}))

import { processFlashNews } from '../flash-news'

const job = {} as Job
const ENV_KEYS = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
const savedEnv: Record<string, string | undefined> = {}

function passedDeps(): FlashNewsFetchDeps {
  return fetchAndStoreMock.mock.calls[0][0] as FlashNewsFetchDeps
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-service-key'
  alertMock.mockReset().mockResolvedValue(undefined)
  fetchAndStoreMock.mockReset().mockResolvedValue({ count: 4, total_fetched: 12 })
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

describe('flash news processor', () => {
  it('runs the shared fetch with a service-role client and stays quiet on success', async () => {
    await expect(processFlashNews(job)).resolves.toEqual({ count: 4, total_fetched: 12 })

    expect(createClientMock.mock.calls[0].slice(0, 2)).toEqual([
      'https://fixture.invalid',
      'fixture-service-key',
    ])
    expect(passedDeps().supabase).toEqual({ fixtureClient: true })
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('stays quiet when every fetched item already exists', async () => {
    fetchAndStoreMock.mockResolvedValue({ count: 0, message: 'All items already exist' })
    await processFlashNews(job)
    expect(alertMock).not.toHaveBeenCalled()
  })

  it('records a digest entry, without paging, when no feed returned anything', async () => {
    fetchAndStoreMock.mockResolvedValue({ count: 0, message: 'No items fetched' })

    await expect(processFlashNews(job)).resolves.toMatchObject({ count: 0 })

    expect(alertMock).toHaveBeenCalledTimes(1)
    const [, payload] = alertMock.mock.calls[0]
    expect(payload).toMatchObject({ sourceSlug: 'framework', tier: 'maint' })
    expect(payload.page).toBeUndefined()
    expect(payload.message).toContain('any of 3 feeds')
  })

  it('fails loudly, with a digest entry, when the Supabase credentials are missing', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY

    await expect(processFlashNews(job)).rejects.toThrow('SUPABASE_SERVICE_ROLE_KEY not set')
    expect(fetchAndStoreMock).not.toHaveBeenCalled()
    expect(createClientMock).not.toHaveBeenCalled()
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(alertMock.mock.calls[0][1].message).toContain('flash news fetch failed')
  })

  it('fails the job and records a digest entry when the insert fails', async () => {
    fetchAndStoreMock.mockRejectedValue(new Error('permission denied for table flash_news'))

    await expect(processFlashNews(job)).rejects.toThrow('permission denied')
    expect(alertMock.mock.calls[0][1].message).toContain('permission denied')
  })

  it('keeps the fetch failure as the job error when the digest is unreachable too', async () => {
    fetchAndStoreMock.mockRejectedValue(new Error('insert down'))
    alertMock.mockRejectedValue(new Error('redis down'))

    await expect(processFlashNews(job)).rejects.toThrow('insert down')
  })
})
