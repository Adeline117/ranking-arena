jest.mock('@/lib/supabase/server', () => ({ getSupabaseAdmin: jest.fn() }))

import { applyCountGateHold, type CountGatePendingRow } from '../build-freshness-report'
import type { PlatformFreshnessStatus } from '../freshness-report'
import type { ExpectedSourceWindow } from '../source-freshness'

// binance_web3 on 2026-12-04 (#923): 7D last PASSED at 06:00Z, count-gated at
// 11:04Z and 16:04Z with an exhaustion proof; 30D and 90D published each round.
const NOW = Date.parse('2026-12-04T17:25:00.000Z')
const SEASONS = ['7D', '30D', '90D'] as const

function platform(
  name: string,
  status: PlatformFreshnessStatus['status'],
  lastUpdate = '2026-12-04T06:00:04.000Z'
): PlatformFreshnessStatus {
  const ageMs = NOW - Date.parse(lastUpdate)
  return {
    platform: name,
    displayName: name,
    lastUpdate,
    ageMs,
    ageHours: Math.round((ageMs / 3_600_000) * 10) / 10,
    status,
    recordCount: 773,
  }
}

function expected(source: string, seasons: readonly string[] = SEASONS): ExpectedSourceWindow[] {
  return seasons.map((season) => ({
    season_id: season as ExpectedSourceWindow['season_id'],
    registry_slug: `${source}_bsc`,
    source,
    display_name: source,
  }))
}

function watermark(source: string, season: string, asOf: string | null) {
  return {
    season_id: season,
    source,
    source_as_of: asOf,
    recorded_at: '2026-12-04T16:10:00.000Z',
    score_cohort_id: 'cohort',
    published_rank_count: 100,
  }
}

function pending(
  source: string,
  season: string,
  scrapedAt: string,
  overrides: Partial<CountGatePendingRow> = {}
): CountGatePendingRow {
  return {
    season_id: season,
    filter_source: source,
    held_scraped_at: scrapedAt,
    held_actual_count: 173,
    held_baseline_used: 157,
    last_passed_scraped_at: '2026-12-04T06:00:04.000Z',
    ...overrides,
  }
}

const WATERMARKS = [
  watermark('binance_web3', '7D', '2026-12-04T06:00:04.000Z'),
  watermark('binance_web3', '30D', '2026-12-04T16:04:55.000Z'),
  watermark('binance_web3', '90D', '2026-12-04T16:06:11.000Z'),
]

function apply(
  pendingRows: CountGatePendingRow[],
  options: {
    platforms?: PlatformFreshnessStatus[]
    windows?: ExpectedSourceWindow[]
    watermarks?: ReturnType<typeof watermark>[]
  } = {}
) {
  return applyCountGateHold(
    options.platforms ?? [platform('binance_web3', 'stale')],
    pendingRows,
    options.windows ?? expected('binance_web3'),
    options.watermarks ?? WATERMARKS,
    NOW
  )
}

describe('applyCountGateHold', () => {
  it('holds a stale source whose only late season was crawled in full and waits for the gate', () => {
    const [result] = apply([pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z')])
    expect(result.status).toBe('held')
    expect(result.hold).toEqual([
      {
        season: '7D',
        reason: 'count_gate_pending',
        lastCrawlAt: '2026-12-04T16:04:21.000Z',
        actualCount: 173,
        baselineUsed: 157,
      },
    ])
    expect(result.lastUpdate).toBe('2026-12-04T06:00:04.000Z')
  })

  it('leaves the source stale without a pending row, or with one for another season or source', () => {
    expect(apply([])[0].status).toBe('stale')
    expect(apply([pending('binance_web3', '30D', '2026-12-04T16:04:21.000Z')])[0].status).toBe(
      'stale'
    )
    expect(apply([pending('okx_web3', '7D', '2026-12-04T16:04:21.000Z')])[0].status).toBe('stale')
  })

  it('leaves the source stale when the crawler has gone quiet too', () => {
    // The newest complete crawl is itself past the 8-hour stale threshold.
    expect(apply([pending('binance_web3', '7D', '2026-12-04T09:00:00.000Z')])[0].status).toBe(
      'stale'
    )
    // Exactly at the threshold counts as quiet.
    expect(apply([pending('binance_web3', '7D', '2026-12-04T09:25:00.000Z')])[0].status).toBe(
      'stale'
    )
  })

  it('refuses a pending crawl that is not newer than the watermark or lies in the future', () => {
    expect(apply([pending('binance_web3', '7D', '2026-12-04T06:00:04.000Z')])[0].status).toBe(
      'stale'
    )
    expect(apply([pending('binance_web3', '7D', '2026-12-04T18:00:00.000Z')])[0].status).toBe(
      'stale'
    )
  })

  it('needs every late season explained', () => {
    const watermarks = [
      watermark('binance_web3', '7D', '2026-12-04T06:00:04.000Z'),
      watermark('binance_web3', '30D', '2026-12-04T06:00:48.000Z'),
      watermark('binance_web3', '90D', '2026-12-04T16:06:11.000Z'),
    ]
    const sevenDay = pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z')
    expect(apply([sevenDay], { watermarks })[0].status).toBe('stale')

    const [both] = apply([sevenDay, pending('binance_web3', '30D', '2026-12-04T16:04:55.000Z')], {
      watermarks,
    })
    expect(both.status).toBe('held')
    expect(both.hold?.map((entry) => entry.season)).toEqual(['30D', '7D'])
  })

  it('leaves the source stale when an expected season has no readable watermark', () => {
    const row = pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z')
    expect(apply([row], { watermarks: WATERMARKS.slice(0, 2) })[0].status).toBe('stale')
    expect(
      apply([row], {
        watermarks: [...WATERMARKS.slice(0, 2), watermark('binance_web3', '90D', null)],
      })[0].status
    ).toBe('stale')
  })

  it('ignores watermark rows of seasons the registry no longer promises', () => {
    const [result] = apply([pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z')], {
      windows: expected('binance_web3', ['7D', '30D']),
      watermarks: [
        ...WATERMARKS.slice(0, 2),
        watermark('binance_web3', '90D', '2026-08-01T00:00:00.000Z'),
      ],
    })
    expect(result.status).toBe('held')
  })

  it('uses the newest pending row of a season', () => {
    const [result] = apply([
      pending('binance_web3', '7D', '2026-12-04T11:04:31.000Z'),
      pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z', { held_actual_count: 174 }),
    ])
    expect(result.hold?.[0]).toMatchObject({
      lastCrawlAt: '2026-12-04T16:04:21.000Z',
      actualCount: 174,
    })
  })

  describe('after the gate adopts the new size', () => {
    // 21:04Z the confirming crawl passed; the 7D watermark moves at the 22:00Z
    // rank publication.
    const now = Date.parse('2026-12-04T21:30:00.000Z')
    const watermarks = [
      watermark('binance_web3', '7D', '2026-12-04T06:00:04.000Z'),
      watermark('binance_web3', '30D', '2026-12-04T16:04:55.000Z'),
      watermark('binance_web3', '90D', '2026-12-04T16:06:11.000Z'),
    ]
    const adopted = (passedAt: string, at = now) =>
      applyCountGateHold(
        [platform('binance_web3', 'stale')],
        [
          pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z', {
            last_passed_scraped_at: passedAt,
          }),
        ],
        expected('binance_web3'),
        watermarks,
        at
      )[0]

    it('keeps the source held until the next rank publication', () => {
      const result = adopted('2026-12-04T21:04:06.000Z')
      expect(result.status).toBe('held')
      expect(result.hold).toEqual([
        {
          season: '7D',
          reason: 'count_gate_adopted',
          lastCrawlAt: '2026-12-04T21:04:06.000Z',
          actualCount: 173,
          baselineUsed: 157,
        },
      ])
    })

    it('reports stale once the rank publication is itself late', () => {
      const threeHoursLater = Date.parse('2026-12-05T00:04:06.000Z')
      expect(adopted('2026-12-04T21:04:06.000Z', threeHoursLater - 1).status).toBe('held')
      expect(adopted('2026-12-04T21:04:06.000Z', threeHoursLater).status).toBe('stale')
    })

    it('refuses a passed crawl in the future', () => {
      expect(adopted('2026-12-04T22:00:00.000Z').status).toBe('stale')
    })

    it('still needs the hold to have begun after the published snapshot', () => {
      // The proven crawl predates the watermark: this lateness is not the gate's.
      const [result] = applyCountGateHold(
        [platform('binance_web3', 'stale')],
        [
          pending('binance_web3', '7D', '2026-12-04T05:00:00.000Z', {
            last_passed_scraped_at: '2026-12-04T21:04:06.000Z',
          }),
        ],
        expected('binance_web3'),
        watermarks,
        now
      )
      expect(result.status).toBe('stale')
    })
  })

  it('never changes fresh, critical, unknown or quarantined sources', () => {
    const row = pending('binance_web3', '7D', '2026-12-04T16:04:21.000Z')
    for (const status of ['fresh', 'critical', 'unknown', 'quarantined'] as const) {
      const [result] = apply([row], { platforms: [platform('binance_web3', status)] })
      expect(result.status).toBe(status)
      expect(result.hold).toBeUndefined()
    }
  })

  it('applies the per-source stale threshold', () => {
    // bybit_mt5 is stale after 12 hours: a 7D watermark 11 hours old is not
    // late there, so the only late season is 30D.
    const now = '2026-12-04T17:25:00.000Z'
    expect(Date.parse(now)).toBe(NOW)
    const [result] = applyCountGateHold(
      [platform('bybit_mt5', 'stale', '2026-12-04T04:00:00.000Z')],
      [pending('bybit_mt5', '30D', '2026-12-04T10:00:00.000Z')],
      expected('bybit_mt5'),
      [
        watermark('bybit_mt5', '7D', '2026-12-04T06:25:00.000Z'),
        watermark('bybit_mt5', '30D', '2026-12-04T04:00:00.000Z'),
        watermark('bybit_mt5', '90D', '2026-12-04T16:00:00.000Z'),
      ],
      NOW
    )
    expect(result.status).toBe('held')
    expect(result.hold?.map((entry) => entry.season)).toEqual(['30D'])
  })
})
