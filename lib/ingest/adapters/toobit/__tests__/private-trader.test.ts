/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SourceRow } from '../../../core/types'
import { SourceDeclinedError } from '../../../fetch/source-declined'
import type { FetchSession } from '../../../fetch/types'
import { TOOBIT_PRIVATE_TRADER_CODE, ToobitPrivateTraderError, toobitAdapter } from '../index'

const src = { slug: 'toobit_futures', meta: {} } as unknown as SourceRow

/** Session whose paced() reports, like the real one, whether the call failed. */
function sessionRecorder() {
  const outcomes: Array<'success' | 'failure'> = []
  const session = {
    async paced<T>(fn: () => Promise<T>): Promise<T> {
      try {
        const result = await fn()
        outcomes.push('success')
        return result
      } catch (err) {
        outcomes.push('failure')
        throw err
      }
    },
  } as unknown as FetchSession
  return { session, outcomes }
}

function respond(status: number, body: unknown) {
  global.fetch = jest.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  })) as unknown as typeof fetch
}

describe('toobit private trader answer (#843)', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })

  // HTTP 400 body recorded 2026-12-02 from history-lead-orders?leaderUserId=604424186.
  const privateBody = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'private-trader-120065.json'), 'utf8')
  ) as { code: number; msg: string }

  it('uses the recorded private-trader code', () => {
    expect(privateBody.code).toBe(TOOBIT_PRIVATE_TRADER_CODE)
  })

  it('raises a typed error for positions without counting an upstream failure', async () => {
    respond(400, privateBody)
    const { session, outcomes } = sessionRecorder()
    await expect(toobitAdapter.getPositions!(session, src, '604424186')).rejects.toBeInstanceOf(
      ToobitPrivateTraderError
    )
    expect(outcomes).toEqual(['success'])
  })

  it('is the generic "source declined: not public" signal processors understand', async () => {
    respond(400, privateBody)
    const { session } = sessionRecorder()
    const err = await toobitAdapter.getPositions!(session, src, '604424186').catch((e) => e)
    expect(err).toBeInstanceOf(SourceDeclinedError)
    expect(err).toMatchObject({
      code: 'SOURCE_DECLINED_NOT_PUBLIC',
      upstreamCode: TOOBIT_PRIVATE_TRADER_CODE,
    })
  })

  it('raises the same typed error for copiers', async () => {
    respond(400, privateBody)
    const { session, outcomes } = sessionRecorder()
    const pages = toobitAdapter.getHistory!(session, src, '604424186', 'copiers', null)
    await expect(pages[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(SourceDeclinedError)
    expect(outcomes).toEqual(['success'])
  })

  it('raises the same typed error for position history', async () => {
    respond(400, privateBody)
    const { session, outcomes } = sessionRecorder()
    const pages = toobitAdapter.getHistory!(session, src, '604424186', 'position_history', null)
    await expect(pages[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(
      ToobitPrivateTraderError
    )
    expect(outcomes).toEqual(['success'])
  })

  it('keeps any other HTTP 400 an upstream failure', async () => {
    respond(400, { code: 400, msg: 'bad request' })
    const { session, outcomes } = sessionRecorder()
    await expect(toobitAdapter.getPositions!(session, src, '1')).rejects.toThrow(
      '[toobit] HTTP 400 from'
    )
    expect(outcomes).toEqual(['failure'])
  })

  it('keeps a 400 with an unreadable body an upstream failure', async () => {
    global.fetch = jest.fn(async () => ({
      status: 400,
      ok: false,
      json: async () => {
        throw new SyntaxError('not json')
      },
    })) as unknown as typeof fetch
    const { session, outcomes } = sessionRecorder()
    await expect(toobitAdapter.getPositions!(session, src, '1')).rejects.toThrow(
      '[toobit] HTTP 400 from'
    )
    expect(outcomes).toEqual(['failure'])
  })

  it('still returns data for a normal answer', async () => {
    respond(200, { code: 200, data: [] })
    const { session, outcomes } = sessionRecorder()
    const bundle = await toobitAdapter.getPositions!(session, src, '1')
    expect(bundle.pages[0].payload).toEqual({ data: [] })
    expect(outcomes).toEqual(['success'])
  })
})
