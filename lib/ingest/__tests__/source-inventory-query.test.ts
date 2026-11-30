/**
 * 来源总表读取：各小表的结果按 slug / 公开名拼回每个来源；只读廉价的表。
 */
import {
  readSourceInventoryInputs,
  SOURCE_INVENTORY_ATTEMPTS_SQL,
  SOURCE_INVENTORY_EXPECTED_SQL,
  SOURCE_INVENTORY_ISOLATIONS_SQL,
  SOURCE_INVENTORY_PASSES_SQL,
  SOURCE_INVENTORY_PUBLISHED_SQL,
  SOURCE_INVENTORY_SOURCES_SQL,
} from '../source-inventory-query'

const ALL_SQL = [
  SOURCE_INVENTORY_SOURCES_SQL,
  SOURCE_INVENTORY_PASSES_SQL,
  SOURCE_INVENTORY_ATTEMPTS_SQL,
  SOURCE_INVENTORY_PUBLISHED_SQL,
  SOURCE_INVENTORY_ISOLATIONS_SQL,
  SOURCE_INVENTORY_EXPECTED_SQL,
]

describe('source inventory SQL', () => {
  it('never reads the large tables or counts the public view', () => {
    for (const sql of ALL_SQL) {
      expect(sql).not.toMatch(
        /leaderboard_entries|trader_stats|trader_series|metric_trust|raw_objects|public_ranked_leaderboard\b|count\(/
      )
    }
  })

  it('bounds the per-source lookups to one row each', () => {
    expect(SOURCE_INVENTORY_PASSES_SQL).toMatch(/ORDER BY ls\.scraped_at DESC\s+LIMIT 1/)
    expect(SOURCE_INVENTORY_ATTEMPTS_SQL).toMatch(/ORDER BY att\.attempt_seq DESC\s+LIMIT 1/)
  })
})

describe('readSourceInventoryInputs', () => {
  it('joins every table back to its source by id, public name or slug', async () => {
    const results = new Map<string, unknown[]>([
      [
        SOURCE_INVENTORY_SOURCES_SQL,
        [
          {
            id: 15,
            slug: 'gate_futures',
            public_name: 'gateio',
            status: 'active',
            serving_mode: 'serving',
            trader_kind_scope: 'human',
            contract_registered: true,
            legacy_platform_null_sentinel: false,
            timeframes_native: [7, 30, 90],
            timeframes_derived: [],
          },
          {
            id: 17,
            slug: 'bingx_futures',
            public_name: 'bingx',
            status: 'active',
            serving_mode: 'shadow',
            trader_kind_scope: 'human',
            contract_registered: false,
            legacy_platform_null_sentinel: false,
            timeframes_native: [7, 30, 90],
            timeframes_derived: [],
          },
        ],
      ],
      [
        SOURCE_INVENTORY_PASSES_SQL,
        [
          {
            source_id: 15,
            timeframe: 30,
            derived: false,
            scraped_at: new Date('2026-11-30T18:28:00Z'),
            actual_count: 170,
          },
          { source_id: 17, timeframe: 7, derived: false, scraped_at: null, actual_count: null },
        ],
      ],
      [
        SOURCE_INVENTORY_ATTEMPTS_SQL,
        [
          {
            source_id: 15,
            timeframe: 7,
            terminal_state: 'processing_failed',
            reason_code: 'upstream_http_error',
            recorded_started_at: '2026-11-30T18:00:00Z',
          },
        ],
      ],
      [
        SOURCE_INVENTORY_PUBLISHED_SQL,
        [
          { season_id: '30D', source: 'gateio', published_rank_count: 603 },
          { season_id: '90D', source: 'gateio', published_rank_count: 508 },
        ],
      ],
      [
        SOURCE_INVENTORY_ISOLATIONS_SQL,
        [{ season_id: '7D', filter_source: 'gateio', reasons: ['latest_attempt_failed'] }],
      ],
      [
        SOURCE_INVENTORY_EXPECTED_SQL,
        [
          { registry_slug: 'gate_futures', season_id: '30D' },
          { registry_slug: 'gate_futures', season_id: '90D' },
        ],
      ],
    ])
    const db = {
      query: jest.fn(async (text: string) => {
        const rows = results.get(text)
        if (!rows) throw new Error(`unexpected query: ${text}`)
        return { rows }
      }),
    }

    const inputs = await readSourceInventoryInputs(db as never)

    expect(db.query).toHaveBeenCalledTimes(ALL_SQL.length)
    expect(inputs).toEqual([
      {
        slug: 'gate_futures',
        publicName: 'gateio',
        status: 'active',
        servingMode: 'serving',
        traderKindScope: 'human',
        contractRegistered: true,
        legacyPlatformNullSentinel: false,
        nativeTimeframes: [7, 30, 90],
        derivedTimeframes: [],
        latestPasses: [
          { timeframe: 30, derived: false, scrapedAt: '2026-11-30T18:28:00.000Z', count: 170 },
        ],
        latestAttempts: [
          {
            timeframe: 7,
            terminalState: 'processing_failed',
            reasonCode: 'upstream_http_error',
            startedAt: '2026-11-30T18:00:00.000Z',
          },
        ],
        published: { '30D': 603, '90D': 508 },
        isolations: { '7D': ['latest_attempt_failed'] },
        expectedSeasons: ['30D', '90D'],
      },
      {
        slug: 'bingx_futures',
        publicName: 'bingx',
        status: 'active',
        servingMode: 'shadow',
        traderKindScope: 'human',
        contractRegistered: false,
        legacyPlatformNullSentinel: false,
        nativeTimeframes: [7, 30, 90],
        derivedTimeframes: [],
        latestPasses: [{ timeframe: 7, derived: false, scrapedAt: null, count: null }],
        latestAttempts: [],
        published: {},
        isolations: {},
        expectedSeasons: [],
      },
    ])
  })

  it('propagates a query failure instead of returning a partial table', async () => {
    const db = { query: jest.fn().mockRejectedValue(new Error('statement timeout')) }
    await expect(readSourceInventoryInputs(db as never)).rejects.toThrow('statement timeout')
  })
})
