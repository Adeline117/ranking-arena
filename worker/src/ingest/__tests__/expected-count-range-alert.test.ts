import {
  EXPECTED_RANGE_ALERT_DEDUPE_SECONDS,
  checkExpectedCountRange,
  expectedRangeAlertDedupeKey,
  type ExpectedCountRangeAlertDeps,
} from '../expected-count-range-alert'

/** Redis stand-in honouring SET … NX. */
function fakeRedis() {
  const store = new Map<string, string>()
  return {
    store,
    set: jest.fn(async (key: string, value: string, ...flags: unknown[]) => {
      if (flags.includes('NX') && store.has(key)) return null
      store.set(key, value)
      return 'OK'
    }),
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

// gate_futures 30D is registered as 640–780.
const capture = (actualCount: number, timeframe = 30, sourceSlug = 'gate_futures') => ({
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
    await expect(checkExpectedCountRange(capture(700), h.deps)).resolves.toBe('in_range')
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

  it('logs one structured line and queues one digest-only alert when the count is out of range', async () => {
    const h = harness()
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alerted')

    expect(h.log).toHaveBeenCalledTimes(1)
    const line = String(h.log.mock.calls[0][0])
    expect(line.startsWith('[expected-count-range] ')).toBe(true)
    expect(JSON.parse(line.slice('[expected-count-range] '.length))).toEqual({
      event: 'expected_count_out_of_range',
      source: 'gate_futures',
      timeframe: 30,
      actual: 603,
      expected_min: 640,
      expected_max: 780,
    })

    expect(h.redis.set).toHaveBeenCalledWith(
      expectedRangeAlertDedupeKey('gate_futures', 30),
      '1',
      'EX',
      EXPECTED_RANGE_ALERT_DEDUPE_SECONDS,
      'NX'
    )
    expect(h.sendAlert).toHaveBeenCalledTimes(1)
    expect(h.sendAlert.mock.calls[0][1]).toMatchObject({
      sourceSlug: 'gate_futures:expected-range:30',
      phase: 2,
      tier: 'maint',
      message: expect.stringContaining('603 rows'),
    })
    expect(h.sendAlert.mock.calls[0][1].message).toContain('640–780')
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
    await expect(checkExpectedCountRange(capture(1, 30), h.deps)).resolves.toBe('alerted')
    await expect(checkExpectedCountRange(capture(1, 90), h.deps)).resolves.toBe('alerted')
    await expect(checkExpectedCountRange(capture(1, 30), h.deps)).resolves.toBe('deduplicated')
    expect(h.sendAlert.mock.calls.map((call) => call[1].sourceSlug)).toEqual([
      'gate_futures:expected-range:30',
      'gate_futures:expected-range:90',
    ])
  })

  it('keeps the claim and never throws when the digest write fails', async () => {
    const sendAlert = jest.fn().mockRejectedValue(new Error('redis write failed'))
    const h = harness({ sendAlert })
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alert_failed')
    expect(h.redis.store.size).toBe(1)
    // No retry on the next capture: the window stays deduplicated.
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('deduplicated')
    expect(sendAlert).toHaveBeenCalledTimes(1)
  })

  it('never rejects when the log sink itself throws', async () => {
    const h = harness({
      log: () => {
        throw new Error('log sink broken')
      },
    })
    await expect(checkExpectedCountRange(capture(603), h.deps)).resolves.toBe('alert_failed')
    expect(h.sendAlert).not.toHaveBeenCalled()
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

describe('digest-only routing', () => {
  it('never pages through the real alert helper, even for a phase-0 source', async () => {
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn()
    globalThis.fetch = fetchMock as never
    const { alert } =
      jest.requireActual<typeof import('@/lib/ingest/alerting')>('@/lib/ingest/alerting')
    const redis = {
      ...fakeRedis(),
      rpush: jest.fn(async () => 1),
      ltrim: jest.fn(async () => 'OK'),
    }
    try {
      await expect(
        checkExpectedCountRange(
          { sourceSlug: 'gate_futures', phase: 0, timeframe: 30, actualCount: 603 },
          {
            redis: () => redis as never,
            sendAlert: (r, a) => alert(r as never, a),
            log: () => undefined,
          }
        )
      ).resolves.toBe('alerted')
      expect(redis.rpush).toHaveBeenCalledTimes(1)
      // Only the dedupe claim was SET: no page-cooldown claim, no Telegram call.
      expect(redis.set).toHaveBeenCalledTimes(1)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
