import type { FetchSession } from '../types'
import { cloudflareMitigation, replayJson, type JsonFetcher } from '../capture'
import { BlockedUpstreamError } from '../rate-limiter'

const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as FetchSession
const template = {
  url: 'https://www.btcc.com/documentary/trader/page',
  method: 'POST' as const,
  headers: {},
}

describe('Cloudflare challenge evidence', () => {
  it('reads only a well-formed cf-mitigated header', () => {
    expect(cloudflareMitigation({ 'cf-mitigated': 'challenge' })).toBe('challenge')
    expect(cloudflareMitigation({})).toBeNull()
    expect(cloudflareMitigation({ 'cf-mitigated': '<script>' })).toBeNull()
  })

  it('carries the challenge on a blocked replay and names it in the message', async () => {
    const fetcher: JsonFetcher = async () => ({ status: 403, json: null, challenge: 'challenge' })
    const error = await replayJson(session, fetcher, template).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BlockedUpstreamError)
    expect((error as BlockedUpstreamError).challenge).toBe('challenge')
    expect((error as Error).message).toContain('cf-mitigated: challenge')
  })

  it('keeps a plain 403 message unchanged', async () => {
    const fetcher: JsonFetcher = async () => ({ status: 403, json: null })
    const error = (await replayJson(session, fetcher, template).catch((e: unknown) => e)) as Error
    expect(error.message).toBe(`[ingest] blocked upstream (403): ${template.url}`)
  })
})
