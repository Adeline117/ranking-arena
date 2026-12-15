const mockVerifyAdminAuthResult = jest.fn()
const mockTieredGet = jest.fn()
const mockTieredSet = jest.fn()
const mockFrom = jest.fn()
const mockRpc = jest.fn()
const mockBuildPlatformHealth = jest.fn()
const mockClassifyPlatformHealth = jest.fn()
const mockLoggerWarn = jest.fn()
const mockLoggerError = jest.fn()
const observedSupabaseSignals: AbortSignal[] = []

jest.mock('@/lib/auth/verify-service-auth', () => ({
  verifyAdminAuthResult: (...args: unknown[]) => mockVerifyAdminAuthResult(...args),
}))

jest.mock('@/lib/cache/redis-layer', () => ({
  tieredGet: (...args: unknown[]) => mockTieredGet(...args),
  tieredSet: (...args: unknown[]) => mockTieredSet(...args),
}))

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}))

jest.mock('@/lib/services/platform-health', () => ({
  buildPlatformHealth: (...args: unknown[]) => mockBuildPlatformHealth(...args),
  classifyPlatformHealth: (...args: unknown[]) => mockClassifyPlatformHealth(...args),
}))

jest.mock('@/lib/constants/exchanges', () => ({
  EXCHANGE_CONFIG: { binance: { name: 'Binance' } },
}))

jest.mock('@/lib/utils/logger', () => ({
  getFireAndForgetStats: () => ({}),
  logger: {
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: (...args: unknown[]) => mockLoggerError(...args),
  },
}))

jest.mock('@/lib/ratelimit/TokenBucket', () => ({
  getRateLimitStats: () => ({}),
}))

jest.mock('next/server', () => {
  class MockNextResponse {
    _body: unknown
    status: number
    _headers: Map<string, string>

    constructor(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
      this._body = body
      this.status = init.status || 200
      this._headers = new Map(Object.entries(init.headers || {}))
    }

    get headers() {
      return { get: (key: string) => this._headers.get(key) || null }
    }

    async json() {
      return this._body
    }

    static json(data: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new MockNextResponse(data, init)
    }
  }

  return { NextRequest: class {}, NextResponse: MockNextResponse }
})

function abortableQuery<T>(result: Promise<T> | T) {
  return {
    abortSignal(signal: AbortSignal) {
      observedSupabaseSignals.push(signal)
      return Promise.resolve(result)
    },
  }
}

describe('GET /api/health/pipeline', () => {
  beforeEach(() => {
    jest.resetModules()
    jest.clearAllMocks()
    observedSupabaseSignals.length = 0
    mockVerifyAdminAuthResult.mockResolvedValue({ status: 'authorized' })
    mockTieredGet.mockResolvedValue({ data: null, layer: null })
    mockTieredSet.mockResolvedValue(undefined)
    mockRpc.mockReturnValue(
      abortableQuery({
        data: [{ platform: 'binance', latest: '2026-07-28T00:00:00.000Z' }],
        error: null,
      })
    )
    mockBuildPlatformHealth.mockReturnValue([
      {
        platform: 'binance',
        displayName: 'Binance',
        lastUpdate: '2026-07-28T00:00:00.000Z',
        ageHours: 0,
        currentCount: 10,
        countRatio: 1,
        status: 'healthy',
      },
    ])
    mockClassifyPlatformHealth.mockReturnValue('healthy')
  })

  it('reports an unavailable authentication authority within its own database budget', async () => {
    jest.useFakeTimers()
    mockVerifyAdminAuthResult.mockReturnValueOnce(new Promise(() => undefined))

    try {
      const { GET } = await import('../route')
      const startedAt = Date.now()
      const responsePromise = GET({} as never)
      await jest.advanceTimersByTimeAsync(3_000)
      const response = await responsePromise
      const body = await response.json()

      expect(Date.now() - startedAt).toBeLessThan(9_500)
      expect(response.status).toBe(503)
      expect(body.status).toBe('critical')
      expect(body.authority).toEqual({ status: 'unavailable', unavailable: ['admin_auth'] })
      expect(body.error.code).toBe('PIPELINE_AUTH_TIMEOUT')
      expect(mockTieredGet).not.toHaveBeenCalled()
      const authSignal = mockVerifyAdminAuthResult.mock.calls[0][1].signal as AbortSignal
      expect(authSignal.aborted).toBe(true)
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('preserves an authentication authority rejection as a structured 503', async () => {
    mockVerifyAdminAuthResult.mockRejectedValueOnce(
      new Error('auth database transport unavailable')
    )

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body.authority).toEqual({ status: 'unavailable', unavailable: ['admin_auth'] })
    expect(body.error).toEqual({
      code: 'PIPELINE_AUTH_UNAVAILABLE',
      message: 'Pipeline health authentication authority is unavailable',
    })
    expect(JSON.stringify(body)).not.toContain('database transport')
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[health/pipeline] Admin authentication authority failed',
      { error: 'auth database transport unavailable' }
    )
    expect(mockTieredGet).not.toHaveBeenCalled()
  })

  it('preserves a real unavailable authentication verdict as a structured 503', async () => {
    mockVerifyAdminAuthResult.mockResolvedValueOnce({
      status: 'unavailable',
      error: new Error('auth database transport unavailable'),
    })

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body.error).toEqual({
      code: 'PIPELINE_AUTH_UNAVAILABLE',
      message: 'Pipeline health authentication authority is unavailable',
    })
    expect(JSON.stringify(body)).not.toContain('database transport')
    expect(mockTieredGet).not.toHaveBeenCalled()
  })

  it('keeps an explicit invalid credential response as 401', async () => {
    mockVerifyAdminAuthResult.mockResolvedValueOnce({ status: 'invalid' })

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'Unauthorized' })
    expect(mockTieredGet).not.toHaveBeenCalled()
  })

  it('logs dependency failures without returning internal connection details', async () => {
    const internalError = 'postgres://health-reader:super-secret@private-db.internal/postgres'
    mockTieredGet.mockRejectedValueOnce(new Error(internalError))

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body.error).toEqual({
      code: 'PIPELINE_HEALTH_UNAVAILABLE',
      message: 'Pipeline health authority is unavailable',
    })
    expect(JSON.stringify(body)).not.toContain('super-secret')
    expect(JSON.stringify(body)).not.toContain('private-db.internal')
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[health/pipeline] Unhandled error while computing health snapshot',
      expect.objectContaining({ error: internalError })
    )
  })

  it('returns a structured critical 503 before the transport deadline when DB work hangs', async () => {
    jest.useFakeTimers()
    const pending = new Promise(() => undefined)
    mockTieredGet.mockReturnValueOnce(pending)
    mockRpc.mockReturnValueOnce(abortableQuery(pending))

    try {
      const { GET } = await import('../route')
      const startedAt = Date.now()
      const responsePromise = GET({} as never)

      await jest.advanceTimersByTimeAsync(1_000)
      await jest.advanceTimersByTimeAsync(7_500)
      const response = await responsePromise
      const body = await response.json()

      expect(Date.now() - startedAt).toBeLessThan(9_500)
      expect(response.status).toBe(503)
      expect(response.headers.get('X-Degraded')).toBe('1')
      expect(body.status).toBe('critical')
      expect(body.authority).toEqual({
        status: 'unavailable',
        unavailable: ['pipeline_database'],
      })
      expect(body.error).toEqual({
        code: 'PIPELINE_HEALTH_UNAVAILABLE',
        message: 'Pipeline health authority is unavailable',
      })
      expect(observedSupabaseSignals.some((signal) => signal.aborted)).toBe(true)
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('uses the remaining absolute budget after slow JWT auth and cache phases', async () => {
    jest.useFakeTimers()
    const pending = new Promise(() => undefined)
    mockVerifyAdminAuthResult.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({ status: 'authorized' }), 2_999))
    )
    mockTieredGet.mockReturnValueOnce(pending)
    mockRpc.mockReturnValueOnce(abortableQuery(pending))

    try {
      const { GET } = await import('../route')
      const startedAt = Date.now()
      const responsePromise = GET({} as never)

      await jest.advanceTimersByTimeAsync(2_999)
      await jest.advanceTimersByTimeAsync(1_000)
      await jest.advanceTimersByTimeAsync(5_251)
      const response = await responsePromise
      const body = await response.json()

      expect(Date.now() - startedAt).toBeLessThanOrEqual(9_250)
      expect(15_000 - (Date.now() - startedAt)).toBeGreaterThanOrEqual(5_750)
      expect(response.status).toBe(503)
      expect(body.error.code).toBe('PIPELINE_HEALTH_TIMEOUT')
      expect(observedSupabaseSignals.every((signal) => signal.aborted)).toBe(true)
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('does not label an empty database authority result healthy', async () => {
    mockBuildPlatformHealth.mockReturnValueOnce([])

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(response.headers.get('X-Degraded')).toBe('1')
    expect(body.status).toBe('critical')
    expect(body.authority).toEqual({
      status: 'unavailable',
      unavailable: ['platform_freshness'],
    })
    expect(mockTieredSet).not.toHaveBeenCalled()
  })

  it('returns healthy data and caches it only when all authorities are present', async () => {
    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(response.headers.get('X-Degraded')).toBe('0')
    expect(body.status).toBe('healthy')
    expect(body.authority).toEqual({ status: 'available', unavailable: [] })
    expect(mockTieredSet).toHaveBeenCalledWith(
      'api:health:pipeline:v8',
      expect.objectContaining({ authority: { status: 'available', unavailable: [] } }),
      'warm',
      ['pipeline-health']
    )
    expect(mockRpc).toHaveBeenCalledWith('get_platform_freshness')
    expect(observedSupabaseSignals[0]).toBeInstanceOf(AbortSignal)
  })

  it('serves only the live registry view, never frozen pipeline_logs job fields', async () => {
    // D-06 (#1224): pipeline_logs has no V1 writer; its job counts, success
    // rate, and failure list froze when cron stopped and looked healthy.
    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(mockFrom).not.toHaveBeenCalled()
    for (const field of ['jobs', 'stats', 'recentFailures']) {
      expect(body).not.toHaveProperty(field)
    }
    for (const field of [
      'totalJobs',
      'healthyJobs',
      'failedJobs',
      'staleJobs',
      'stuckJobs',
      'avgSuccessRate7d',
    ]) {
      expect(body.summary).not.toHaveProperty(field)
    }
    expect(body.summary).toMatchObject({ platformHealthy: 1, totalPlatforms: 1 })
  })

  it('degrades the body status when the live registry shows a degraded fleet', async () => {
    mockClassifyPlatformHealth.mockReturnValueOnce('degraded')

    const { GET } = await import('../route')
    const response = await GET({} as never)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.status).toBe('degraded')
  })
})
