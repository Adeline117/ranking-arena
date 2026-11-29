const mockRpc = jest.fn()
const mockFrom = jest.fn()
const mockBuildRegistrySourceFreshnessStatuses = jest.fn()
const observedSignals: AbortSignal[] = []

function abortableResult<T>(value: T) {
  return {
    abortSignal(signal: AbortSignal) {
      observedSignals.push(signal)
      return Promise.resolve(value)
    },
  }
}

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (...args: unknown[]) => mockFrom(...args),
  }),
}))

jest.mock('@/lib/data/visible-leaderboard-sources', () => ({
  parseVisibleLeaderboardSources: () => [],
}))

jest.mock('@/lib/rankings/source-freshness', () => ({
  parseExpectedSourceWindows: () => [],
  buildRegistrySourceFreshnessStatuses: (...args: unknown[]) =>
    mockBuildRegistrySourceFreshnessStatuses(...args),
}))

describe('buildFreshnessReport abort propagation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    observedSignals.length = 0
    mockBuildRegistrySourceFreshnessStatuses.mockReturnValue([])
    mockRpc.mockImplementation(() => abortableResult({ data: [], error: null }))
    mockFrom.mockReturnValue({
      select: () => ({
        in: () => abortableResult({ data: [], error: null }),
      }),
    })
  })

  it('passes the request signal to all six freshness authority queries', async () => {
    const { buildFreshnessReport } = await import('../build-freshness-report')
    const signal = new AbortController().signal

    await expect(buildFreshnessReport(signal)).resolves.toMatchObject({
      ok: true,
      summary: { total: 0 },
    })

    expect(observedSignals).toHaveLength(6)
    expect(observedSignals.every((observed) => observed === signal)).toBe(true)
  })

  it('reports isolated sources as quarantined (ok=false) instead of dropping them', async () => {
    mockRpc.mockImplementation((name: string) =>
      abortableResult(
        name === 'arena_publication_source_isolations'
          ? {
              data: [
                {
                  season_id: '90D',
                  filter_source: 'bybit',
                  reasons: ['stale'],
                  first_isolated_at: '2026-11-12T00:00:00.000Z',
                  isolated_at: '2026-11-13T00:00:00.000Z',
                },
              ],
              error: null,
            }
          : { data: [], error: null }
      )
    )
    const { buildFreshnessReport } = await import('../build-freshness-report')
    const report = await buildFreshnessReport(new AbortController().signal)
    expect(report).toMatchObject({
      ok: false,
      summary: { total: 1, quarantined: 1 },
      platforms: [{ platform: 'bybit', status: 'quarantined' }],
    })
  })

  it('treats a missing isolation RPC as "nothing isolated" but fails on other errors', async () => {
    const isolationError = (code: string) =>
      mockRpc.mockImplementation((name: string) =>
        abortableResult(
          name === 'arena_publication_source_isolations'
            ? { data: null, error: { code, message: 'boom' } }
            : { data: [], error: null }
        )
      )
    const { buildFreshnessReport } = await import('../build-freshness-report')
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    isolationError('PGRST202')
    await expect(buildFreshnessReport(new AbortController().signal)).resolves.toMatchObject({
      ok: true,
    })
    isolationError('57014')
    await expect(buildFreshnessReport(new AbortController().signal)).rejects.toThrow(
      'source isolation authority'
    )
    expect(error).toHaveBeenCalled()
    warn.mockRestore()
    error.mockRestore()
  })

  it('runtime-parses publication fields that are ahead of the generated schema', async () => {
    const runtimeRow = {
      season_id: '90D',
      source: 'binance',
      source_as_of: '2026-08-03T15:00:00.000Z',
      recorded_at: '2026-08-03T16:00:00.000Z',
      score_cohort_id: 'cohort-1',
      published_rank_count: 10,
    }
    mockFrom.mockReturnValueOnce({
      select: () => ({
        in: () => abortableResult({ data: [runtimeRow], error: null }),
      }),
    })

    const { buildFreshnessReport } = await import('../build-freshness-report')
    await buildFreshnessReport(new AbortController().signal)

    expect(mockBuildRegistrySourceFreshnessStatuses).toHaveBeenCalledWith(
      [],
      [],
      [runtimeRow],
      expect.any(Number)
    )
  })

  it('rejects non-object rows at the local database boundary', async () => {
    mockFrom.mockReturnValueOnce({
      select: () => ({
        in: () => abortableResult({ data: [null], error: null }),
      }),
    })

    const { buildFreshnessReport } = await import('../build-freshness-report')

    await expect(buildFreshnessReport(new AbortController().signal)).rejects.toThrow(
      'source watermark freshness row 0 is not an object'
    )
  })

  it('uses the 12 h bybit_mt5 cadence threshold and keeps the default for others', async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString()
    const row = (source: string, h: number) => ({
      source,
      display_name: source,
      updated_at: hoursAgo(h),
      record_count: 1,
      issues: [],
    })
    mockBuildRegistrySourceFreshnessStatuses.mockReturnValue([
      row('bybit_mt5', 10),
      row('binance_futures', 10),
    ])
    const { buildFreshnessReport } = await import('../build-freshness-report')
    let report = await buildFreshnessReport(new AbortController().signal)
    expect(report.platforms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ platform: 'bybit_mt5', status: 'fresh' }),
        expect.objectContaining({ platform: 'binance_futures', status: 'stale' }),
      ])
    )

    mockBuildRegistrySourceFreshnessStatuses.mockReturnValue([
      row('bybit_mt5', 13),
      row('bybit_mt5', 25),
    ])
    report = await buildFreshnessReport(new AbortController().signal)
    expect(report.platforms.map((p) => p.status)).toEqual(['stale', 'critical'])
  })
})
