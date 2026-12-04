import { enqueueContinuation } from '../continuation-enqueue'

const opts = { jobId: 'tierb-cont-btcc_futures-39', priority: 6 }
const data = { sourceSlug: 'btcc_futures', contDepth: 39 }

function jobIn(state: string) {
  return { getState: jest.fn().mockResolvedValue(state), remove: jest.fn().mockResolvedValue(1) }
}

describe('enqueueContinuation', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('enqueues once when the queue accepts the hop', async () => {
    const fresh = jobIn('delayed')
    const add = jest.fn().mockResolvedValue(fresh)

    await enqueueContinuation({ add }, 'tier-b', data, opts)

    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith('tier-b', data, opts)
    expect(fresh.remove).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it.each(['failed', 'completed'])(
    'removes a %s leftover that holds the id and enqueues again',
    async (state) => {
      const leftover = jobIn(state)
      const add = jest.fn().mockResolvedValueOnce(leftover).mockResolvedValueOnce(jobIn('delayed'))

      await enqueueContinuation({ add }, 'tier-b', data, opts)

      expect(leftover.remove).toHaveBeenCalledTimes(1)
      expect(add).toHaveBeenCalledTimes(2)
      expect(add).toHaveBeenLastCalledWith('tier-b', data, opts)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(opts.jobId))
    }
  )

  it.each(['active', 'waiting', 'prioritized', 'delayed'])(
    'keeps a live %s job as the duplicate it is',
    async (state) => {
      const live = jobIn(state)
      const add = jest.fn().mockResolvedValue(live)

      await enqueueContinuation({ add }, 'tier-b', data, opts)

      expect(live.remove).not.toHaveBeenCalled()
      expect(add).toHaveBeenCalledTimes(1)
    }
  )

  it('propagates a failed removal so the caller logs it', async () => {
    const leftover = jobIn('failed')
    leftover.remove.mockRejectedValue(new Error('locked'))
    const add = jest.fn().mockResolvedValue(leftover)

    await expect(enqueueContinuation({ add }, 'tier-b', data, opts)).rejects.toThrow('locked')
    expect(add).toHaveBeenCalledTimes(1)
  })
})
