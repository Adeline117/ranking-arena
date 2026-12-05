import { resumeStalledContinuation, RESUME_MAX_CONT_DEPTH } from '../resume-stalled-continuation'

const STALLED = { message: 'job stalled more than allowable limit' }

function queue() {
  const fresh = { getState: jest.fn().mockResolvedValue('delayed'), remove: jest.fn() }
  return { add: jest.fn().mockResolvedValue(fresh) }
}

describe('resumeStalledContinuation', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('enqueues the next Tier-B hop when a continuation chunk stalled', async () => {
    const q = queue()
    const outcome = await resumeStalledContinuation(
      q,
      {
        name: 'tierb:profiles',
        id: 'tierb-cont-mexc_futures-3',
        data: { sourceSlug: 'mexc_futures', contDepth: 3 },
      },
      STALLED
    )

    expect(outcome).toEqual({ resumed: true, jobId: 'tierb-cont-mexc_futures-4' })
    expect(q.add).toHaveBeenCalledTimes(1)
    expect(q.add).toHaveBeenCalledWith(
      'tierb:profiles',
      { sourceSlug: 'mexc_futures', contDepth: 4 },
      {
        priority: 6,
        jobId: 'tierb-cont-mexc_futures-4',
        delay: 5_000,
        removeOnComplete: true,
        removeOnFail: { age: 3600 },
      }
    )
    expect(warn).toHaveBeenCalledWith(
      '[ingest] tierb-cont-mexc_futures-3 stalled; resuming the mexc_futures chain as tierb-cont-mexc_futures-4'
    )
  })

  it('starts the chain at hop 1 when the scheduled chunk itself stalled', async () => {
    const q = queue()
    const outcome = await resumeStalledContinuation(
      q,
      {
        name: 'tierb:profiles',
        id: 'repeat:tierb:btcc_futures:1',
        data: { sourceSlug: 'btcc_futures' },
      },
      STALLED
    )

    expect(outcome).toEqual({ resumed: true, jobId: 'tierb-cont-btcc_futures-1' })
  })

  it('keeps the Tier-D payload and uses the Tier-D id and priority', async () => {
    const q = queue()
    await resumeStalledContinuation(
      q,
      {
        name: 'tierd:positions',
        id: 'tierd-cont-okx_futures-7',
        data: { sourceSlug: 'okx_futures', contDepth: 7, tierDRemainingTraderIds: [11, 12] },
      },
      STALLED
    )

    expect(q.add).toHaveBeenCalledWith(
      'tierd:positions',
      { sourceSlug: 'okx_futures', contDepth: 8, tierDRemainingTraderIds: [11, 12] },
      expect.objectContaining({ priority: 3, jobId: 'tierd-cont-okx_futures-8' })
    )
  })

  it('replaces a finished leftover that holds the next id', async () => {
    const leftover = { getState: jest.fn().mockResolvedValue('failed'), remove: jest.fn() }
    const fresh = { getState: jest.fn().mockResolvedValue('delayed'), remove: jest.fn() }
    const add = jest.fn().mockResolvedValueOnce(leftover).mockResolvedValueOnce(fresh)

    await resumeStalledContinuation(
      { add },
      { name: 'tierb:profiles', id: 'x', data: { sourceSlug: 'gate_futures', contDepth: 1 } },
      STALLED
    )

    expect(leftover.remove).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledTimes(2)
  })

  it('does not resume a chunk that failed for any other reason', async () => {
    const q = queue()
    const outcome = await resumeStalledContinuation(
      q,
      { name: 'tierb:profiles', id: 'x', data: { sourceSlug: 'mexc_futures', contDepth: 3 } },
      { message: 'timeout exceeded when trying to connect' }
    )

    expect(outcome).toEqual({ resumed: false, reason: 'not_stalled' })
    expect(q.add).not.toHaveBeenCalled()
  })

  it('does not resume jobs that are not chunked crawls', async () => {
    const q = queue()
    for (const name of ['tiera:leaderboard', 'tierb:series', 'maint:avatar-mirror']) {
      const outcome = await resumeStalledContinuation(
        q,
        { name, id: 'x', data: { sourceSlug: 'mexc_futures' } },
        STALLED
      )
      expect(outcome).toEqual({ resumed: false, reason: 'not_resumable' })
    }
    expect(await resumeStalledContinuation(q, undefined, STALLED)).toEqual({
      resumed: false,
      reason: 'not_resumable',
    })
    expect(q.add).not.toHaveBeenCalled()
  })

  it('does not resume without a source slug', async () => {
    const q = queue()
    const outcome = await resumeStalledContinuation(
      q,
      { name: 'tierb:profiles', id: 'x', data: {} },
      STALLED
    )

    expect(outcome).toEqual({ resumed: false, reason: 'no_source' })
    expect(q.add).not.toHaveBeenCalled()
  })

  it('stops at the depth cap', async () => {
    const q = queue()
    const outcome = await resumeStalledContinuation(
      q,
      {
        name: 'tierb:profiles',
        id: 'tierb-cont-mexc_futures-50',
        data: { sourceSlug: 'mexc_futures', contDepth: RESUME_MAX_CONT_DEPTH },
      },
      STALLED
    )

    expect(outcome).toEqual({ resumed: false, reason: 'depth_cap' })
    expect(q.add).not.toHaveBeenCalled()
  })
})
