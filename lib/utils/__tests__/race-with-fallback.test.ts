import { raceWithFallback } from '../race-with-fallback'

describe('raceWithFallback', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('returns the value and never reports a timeout once the promise settles first', async () => {
    const onTimeout = jest.fn()
    const result = raceWithFallback(Promise.resolve('value'), 2_000, 'fallback', onTimeout)

    await expect(result).resolves.toBe('value')
    jest.advanceTimersByTime(5_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('returns the fallback and reports the timeout when the promise is too slow', async () => {
    const onTimeout = jest.fn()
    const result = raceWithFallback(new Promise<string>(() => {}), 2_000, 'fallback', onTimeout)

    jest.advanceTimersByTime(2_000)
    await expect(result).resolves.toBe('fallback')
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('passes a rejection through', async () => {
    const onTimeout = jest.fn()
    await expect(
      raceWithFallback(Promise.reject(new Error('boom')), 2_000, 'fallback', onTimeout)
    ).rejects.toThrow('boom')
    jest.advanceTimersByTime(5_000)
    expect(onTimeout).not.toHaveBeenCalled()
  })
})
