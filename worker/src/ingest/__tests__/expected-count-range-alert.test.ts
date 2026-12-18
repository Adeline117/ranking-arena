import {
  EXPECTED_RANGE_ALERT_DEDUPE_SECONDS,
  checkExpectedCountRange,
  expectedRangeAlertDedupeKey,
  type ExpectedCountRangeAlertDeps,
} from '../expected-count-range-alert'

/** Redis stand-in honouring SET … NX and DEL. */
function fakeRedis() {
  const store = new Map<string, string>()
  return {
    store,
    set: jest.fn(async (key: string, value: string, ...flags: unknown[]) => {
      if (flags.includes('NX') && store.has(key)) return null
      store.set(key, value)
      return 'OK'
    }),
    del: jest.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  }
}

function harness(overrides: Partial<ExpectedCountRangeAlertDeps> = {}) {
  const redis = fakeRedis()
  const sendAlert = jest.fn(async () => undefined)
  const log = jest.fn()
  const deps = {
    redis: () => redis as never,
    sendAlert,
    log,
    ...overrides,
  } as ExpectedCountRangeAlertDeps
  return { redis, sendAlert, log, deps }
}

// gate_futures 7D is registered as 880–1,070.
const capture = (actualCount: number, timeframe = 7, sourceSlug = 'gate_futures') => ({
  sourceSlug,
  phase: 2,
  timeframe,
  actualCount,
})

describe('checkExpectedCountRange', () => {
  let errorSpy: jest.SpyInstance
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => errorSpy.mockRestore())

  it('does nothing when the count is inside the registered range', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(976), h.deps)).resolves.toBe('in_range')
    expect(h.log).not.toHaveBeenCalled()
    expect(h.redis.set).not.toHaveBeenCalled()
    expect(h.sendAlert).not.toHaveBeenCalled()
  })

  it('skips a source or window without a registered range', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(1, 30, 'kucoin_futures'), h.deps)).resolves.toBe(
      'no_range'
    )
    await expect(checkExpectedCountRange(capture(1, 30, 'mexc_futures'), h.deps)).resolves.toBe(
      'no_range'
    )
    expect(h.log).not.toHaveBeenCalled()
    expect(h.redis.set).not.toHaveBeenCalled()
    expect(h.sendAlert).not.toHaveBeenCalled()
  })

  it('logs one structured line and sends one alert when the count is out of range', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alerted')

    expect(h.log).toHaveBeenCalledTimes(1)
    const line = String(h.log.mock.calls[0][0])
    expect(line.startsWith('[expected-count-range] ')).toBe(true)
    expect(JSON.parse(line.slice('[expected-count-range] '.length))).toEqual({
      event: 'expected_count_out_of_range',
      source: 'gate_futures',
      timeframe: 7,
      actual: 603,
      expected_min: 880,
      expected_max: 1070,
    })

    expect(h.redis.set).toHaveBeenCalledWith(
      expectedRangeAlertDedupeKey('gate_futures', 7),
      '1',
      'EX',
      EXPECTED_RANGE_ALERT_DEDUPE_SECONDS,
      'NX'
    )
    expect(h.sendAlert).toHaveBeenCalledTimes(1)
    expect(h.sendAlert.mock.calls[0][1]).toMatchObject({
      sourceSlug: 'gate_futures:expected-range:7',
      phase: 2,
      tier: 'A',
      message: expect.stringContaining('603 rows'),
    })
    expect(h.sendAlert.mock.calls[0][1].message).toContain('880–1070')
  })

  it('alerts once per source and window while the count stays out of range', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alerted')
    await expect(checkExpectedCountRange(capture(601), h.deps)).resolves.toBe('deduplicated')
    await expect(checkExpectedCountRange(capture(1200), h.deps)).resolves.toBe('deduplicated')
    expect(h.sendAlert).toHaveBeenCalledTimes(1)
    // Every occurrence is still logged.
    expect(h.log).toHaveBeenCalledTimes(3)
  })

  it('deduplicates each window of a source separately', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(1, 7), h.deps)).resolves.toBe('alerted')
    await expect(checkExpectedCountRange(capture(1, 30), h.deps)).resolves.toBe('alerted')
    await expect(checkExpectedCountRange(capture(1, 7), h.deps)).resolves.toBe('deduplicated')
    expect(h.sendAlert.mock.calls.map((call) => call[1].sourceSlug)).toEqual([
      'gate_futures:expected-range:7',
      'gate_futures:expected-range:30',
    ])
  })

  it('releases the claim and never throws when the alert is not delivered', async () => {
    const sendAlert = jest
      .fn()
      .mockRejectedValueOnce(new Error('telegram down'))
      .mockResolvedValueOnce(undefined)
    const h = harness({ sendAlert })
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alert_failed')
    expect(h.redis.store.size).toBe(0)
    // The next capture is free to alert again.
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alerted')
    expect(sendAlert).toHaveBeenCalledTimes(2)
  })

  it('never throws when Redis is unavailable', async () => {
    const h = harness({
      redis: () => {
        throw new Error('redis unavailable')
      },
    })
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alert_failed')
    expect(h.sendAlert).not.toHaveBeenCalled()
    expect(h.log).toHaveBeenCalledTimes(1)
  })
})
