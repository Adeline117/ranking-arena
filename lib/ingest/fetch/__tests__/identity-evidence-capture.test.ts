/**
 * Identity evidence capture (#772): one exact response that identifies
 * traders of a board without being a board page.
 */

import { captureLeaderboardIdentityEvidence } from '../capture'
import { BlockedUpstreamError } from '../rate-limiter'
import { strictCanonicalSha256 } from '../../strict-canonical-json'
import type { FetchSession, ReplayRequestTemplate } from '../types'

const URL_ROSTER = 'https://board.example/api/v1/traders/ai'
const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as unknown as FetchSession
const roster = { code: 0, data: { traders: [{ uid: '1' }, { uid: '2' }] } }

function read(
  answer: { status: number; json: unknown },
  overrides: Partial<Parameters<typeof captureLeaderboardIdentityEvidence>[0]> = {}
) {
  const requests: ReplayRequestTemplate[] = []
  return {
    requests,
    result: captureLeaderboardIdentityEvidence({
      session,
      fetcher: async (request) => {
        requests.push(request)
        return answer
      },
      kind: 'uid_roster',
      url: URL_ROSTER,
      headers: { cookie: 'SECRET' },
      assertSuccess: (payload) => {
        if ((payload as { code?: unknown } | null)?.code !== 0) throw new TypeError('not a roster')
      },
      now: () => '2026-12-02T00:00:00.000Z',
      ...overrides,
    }),
  }
}

describe('captureLeaderboardIdentityEvidence', () => {
  it('keeps the exact answer, its public request hash and status; no headers', async () => {
    const { requests, result } = read({ status: 200, json: roster })
    const evidence = await result

    expect(requests).toEqual([{ url: URL_ROSTER, method: 'GET', headers: { cookie: 'SECRET' } }])
    expect(evidence).toEqual({
      kind: 'uid_roster',
      rawPage: {
        pageIndex: 1,
        payload: roster,
        url: URL_ROSTER,
        fetchedAt: '2026-12-02T00:00:00.000Z',
      },
      requestSha256: strictCanonicalSha256({ method: 'GET', url: URL_ROSTER }),
      httpStatus: 200,
    })
    expect(JSON.stringify(evidence)).not.toContain('SECRET')
    expect(Object.isFrozen(evidence.rawPage)).toBe(true)
  })

  it('an error answer is never identity evidence', async () => {
    await expect(read({ status: 403, json: null }).result).rejects.toBeInstanceOf(
      BlockedUpstreamError
    )
    await expect(read({ status: 500, json: roster }).result).rejects.toThrow(
      /identity evidence 500/
    )
    await expect(read({ status: 200, json: { code: 510 } }).result).rejects.toThrow(/not a roster/)
    await expect(read({ status: 200, json: null }).result).rejects.toThrow(/not a roster/)
  })

  it('counts a blocked or failed answer against the source: the checks run inside paced', async () => {
    // A session that accounts like the real one: the outcome of the paced
    // callback is what the circuit and backoff see.
    const outcomes: string[] = []
    const accounting = {
      paced: async <T>(fn: () => Promise<T>) => {
        try {
          const result = await fn()
          outcomes.push('success')
          return result
        } catch (error) {
          outcomes.push(error instanceof BlockedUpstreamError ? 'blocked' : 'failure')
          throw error
        }
      },
    } as unknown as FetchSession

    await expect(
      read({ status: 403, json: null }, { session: accounting }).result
    ).rejects.toBeInstanceOf(BlockedUpstreamError)
    await expect(
      read({ status: 429, json: null }, { session: accounting }).result
    ).rejects.toBeInstanceOf(BlockedUpstreamError)
    await expect(
      read({ status: 500, json: roster }, { session: accounting }).result
    ).rejects.toThrow(/identity evidence 500/)
    await expect(
      read({ status: 200, json: { code: 510 } }, { session: accounting }).result
    ).rejects.toThrow(/not a roster/)
    await read({ status: 200, json: roster }, { session: accounting }).result

    expect(outcomes).toEqual(['blocked', 'blocked', 'failure', 'failure', 'success'])
  })

  it('refuses a request that carries a query: the recorded request is the whole request', async () => {
    const { requests, result } = read(
      { status: 200, json: roster },
      { url: `${URL_ROSTER}?token=SECRET` }
    )
    await expect(result).rejects.toThrow(/must not carry a query/)
    expect(requests).toHaveLength(0)
  })
})
