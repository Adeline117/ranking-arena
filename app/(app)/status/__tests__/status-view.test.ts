import {
  buildSourceRows,
  componentLevel,
  deriveFreshnessView,
  worstLevel,
  type FreshnessSource,
} from '../status-view'

const t = (key: string) =>
  ({ categoryFutures: '合约', categorySpot: '现货', categoryWeb3: '链上' })[key] ?? key

const src = (
  platform: string,
  displayName: string,
  status: FreshnessSource['status'] = 'critical',
  lastUpdate: string | null = '2026-12-01T17:00:00.000Z'
): FreshnessSource => ({ platform, displayName, status, lastUpdate, ageHours: 26, recordCount: 1 })

// Shape of the live /api/health freshness payload on 2026-12-02 (#824).
const liveSources = [
  src('bybit', 'Bybit'),
  src('bybit_mt5', 'Bybit'),
  src('gateio', 'Gate'),
  src('gate_cfd', 'Gate'),
  src('bitget_cfd', 'Bitget'),
  src('binance_futures', 'Binance'),
  src('binance_spot', 'Binance'),
  src('gmx', 'GMX', 'fresh'),
  src('bitget_futures', 'bitget_futures', 'quarantined'),
  src('bitmart_futures', 'bitmart_futures', 'quarantined'),
  src('mexc', 'mexc', 'quarantined'),
]

describe('buildSourceRows (#824)', () => {
  it('never renders two identical labels and never shows internal slugs', () => {
    const rows = buildSourceRows(liveSources, t)
    const labels = rows.map((r) => r.label)
    expect(new Set(labels).size).toBe(labels.length)
    for (const l of labels) expect(l).not.toMatch(/_|^[a-z]/)
    expect(labels).toEqual(
      expect.arrayContaining([
        'Bybit · 合约',
        'Bybit MT5 · 合约',
        'Gate CFD · 合约',
        'Bitget CFD · 合约',
        'Bitget · 合约',
        'BitMart · 合约',
        'MEXC · 合约',
        'Binance · 合约',
        'Binance · 现货',
      ])
    )
  })

  it('dedupes repeated platform keys so row count matches the counts', () => {
    const rows = buildSourceRows([...liveSources, src('bybit', 'Bybit')], t)
    expect(rows).toHaveLength(liveSources.length)
    const view = deriveFreshnessView({
      coverage: { expectedSourceBoards: 8, visibleSourceBoards: 8 },
      latestSuccessfulPublicationAt: '2026-12-02T18:10:00.000Z',
      sources: [...liveSources, src('bybit', 'Bybit')],
    })
    expect(view.active + view.paused).toBe(rows.length)
    expect(rows.filter((r) => r.paused)).toHaveLength(view.paused)
  })
})

describe('verdict derivation (#824)', () => {
  const details = {
    coverage: { expectedSourceBoards: 8, visibleSourceBoards: 8 },
    latestSuccessfulPublicationAt: '2026-12-02T18:10:00.000Z',
    sources: liveSources,
  }

  it('does not call boards "all normal" or the publication fresh while sources are delayed', () => {
    const view = deriveFreshnessView(details)
    expect(view.allBoardsVisible).toBe(true)
    expect(view.coverageLevel).toBe('degraded')
    expect(view.freshnessLevel).toBe('degraded')
    expect(view.publicationLevel).toBe('degraded')
    expect(view.oldestDelayedSourceUpdate).toBe('2026-12-01T17:00:00.000Z')
    expect(view).toMatchObject({ active: 8, fresh: 1, paused: 3 })
  })

  it('reports delayed-but-visible rankings as degraded, not down', () => {
    expect(componentLevel('freshness', 'fail', details)).toBe('degraded')
    expect(componentLevel('freshness', 'fail', undefined)).toBe('down')
    expect(componentLevel('api', 'fail', details)).toBe('down')
  })

  it('takes the worst item level so the headline cannot contradict a row', () => {
    expect(worstLevel(['operational', 'degraded'])).toBe('degraded')
    expect(worstLevel(['operational', 'down', 'degraded'])).toBe('down')
    expect(worstLevel([])).toBe('operational')
  })

  it('annotates the oldest delayed source, not the newest active one', () => {
    const view = deriveFreshnessView({
      ...details,
      sources: [
        src('gmx', 'GMX', 'fresh', '2026-12-02T19:00:00.000Z'),
        src('bybit', 'Bybit', 'critical', '2026-11-30T10:00:00.000Z'),
        src('okx_futures', 'OKX', 'stale', '2026-12-02T08:00:00.000Z'),
        src('mexc', 'mexc', 'quarantined', '2026-08-01T00:00:00.000Z'),
      ],
    })
    expect(view.oldestDelayedSourceUpdate).toBe('2026-11-30T10:00:00.000Z')
  })

  it('has no delayed-source annotation when everything active is fresh', () => {
    const view = deriveFreshnessView({
      ...details,
      sources: [src('gmx', 'GMX', 'fresh', '2026-12-02T19:00:00.000Z')],
    })
    expect(view.oldestDelayedSourceUpdate).toBeNull()
  })

  it('is fully operational only when every active source is fresh and none is paused', () => {
    const view = deriveFreshnessView({
      ...details,
      sources: [src('gmx', 'GMX', 'fresh'), src('okx_futures', 'OKX', 'fresh')],
    })
    expect(view.coverageLevel).toBe('operational')
    expect(view.publicationLevel).toBe('operational')
  })

  // #873: the page said "所有板块均正常展示" above six "暂停展示" rows.
  it('does not call the boards all normal while a source is paused', () => {
    const view = deriveFreshnessView({
      ...details,
      sources: [src('gmx', 'GMX', 'fresh'), src('mexc', 'mexc', 'quarantined')],
    })
    expect(view.paused).toBe(1)
    expect(view.coverageLevel).toBe('degraded')
    // The publication itself is current for everything it serves.
    expect(view.freshnessLevel).toBe('operational')
    expect(view.publicationLevel).toBe('operational')
  })
})

describe('paused sources (#873)', () => {
  const paused = (platform: string, displayName: string, seasons: string[]): FreshnessSource => ({
    ...src(platform, displayName, 'quarantined'),
    quarantine: seasons.map((season) => ({ season })),
  })

  it('names the paused periods when a source is still listed on other period boards', () => {
    const rows = buildSourceRows(
      [
        paused('bitget_cfd', 'Bitget', ['30D']),
        paused('mexc', 'MEXC', ['90D', '30D']),
        paused('btcc', 'btcc', ['7D', '30D', '90D']),
        src('bitmart_futures', 'bitmart_futures', 'quarantined'),
      ],
      t
    )
    const byPlatform = Object.fromEntries(rows.map((r) => [r.platform, r]))
    expect(byPlatform.bitget_cfd).toMatchObject({ paused: true, pausedSeasons: ['30D'] })
    expect(byPlatform.mexc.pausedSeasons).toEqual(['30D', '90D'])
    // Paused on every period, or no per-period detail: the whole source is paused.
    expect(byPlatform.btcc.pausedSeasons).toEqual([])
    expect(byPlatform.bitmart_futures.pausedSeasons).toEqual([])
  })

  it('does not list one exchange under two spellings (Gate / Gate.io)', () => {
    // Live shape: gate_cfd is on the board (API gives the generic "Gate"),
    // gateio is paused (API falls back to the slug → config name "Gate.io").
    const labels = buildSourceRows(
      [src('gate_cfd', 'Gate', 'fresh'), src('gateio', 'gateio', 'quarantined')],
      t
    ).map((r) => r.label)
    expect(labels).toEqual(['Gate CFD · 合约', 'Gate.io · 合约'])
    expect(labels).not.toContain('Gate · 合约')
  })

  it('keeps the plain exchange name when only one Gate source is listed', () => {
    const labels = buildSourceRows([src('gate_cfd', 'Gate', 'fresh')], t).map((r) => r.label)
    expect(labels).toEqual(['Gate · 合约'])
  })
})
