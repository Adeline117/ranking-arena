/**
 * 来源总表分类（总计划 2.1 节）：S1–S6 与边界。
 */
import {
  buildSourceInventory,
  classifySource,
  countByClass,
  describeIsolations,
  formatInventoryEntry,
  formatSourceInventory,
  latestPassAt,
  HEALTHY_PASS_HOURS,
  STALLED_PASS_DAYS,
  type SourceInventoryInput,
} from '../source-inventory'

const NOW = new Date('2026-11-30T19:00:00.000Z')
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

function source(overrides: Partial<SourceInventoryInput> = {}): SourceInventoryInput {
  return {
    slug: 'binance_futures',
    publicName: 'binance_futures',
    status: 'active',
    servingMode: 'serving',
    traderKindScope: 'human',
    contractRegistered: true,
    legacyPlatformNullSentinel: false,
    nativeTimeframes: [7, 30, 90],
    derivedTimeframes: [],
    latestPasses: [
      { timeframe: 7, derived: false, scrapedAt: hoursAgo(2), count: 13_400 },
      { timeframe: 30, derived: false, scrapedAt: hoursAgo(3), count: 13_390 },
      { timeframe: 90, derived: false, scrapedAt: hoursAgo(4), count: 13_380 },
    ],
    latestAttempts: [
      { timeframe: 7, terminalState: 'complete', reasonCode: null, startedAt: hoursAgo(2) },
    ],
    published: { '7D': 994, '30D': 999, '90D': 1000 },
    isolations: {},
    expectedSeasons: ['7D', '30D', '90D'],
    ...overrides,
  }
}

const stalePasses = (hours: number) => [
  { timeframe: 7, derived: false, scrapedAt: hoursAgo(hours), count: 100 },
]

describe('classifySource', () => {
  describe('S1 公开且健康', () => {
    it('published, contract registered and passed within 24h', () => {
      const result = classifySource(source(), NOW)
      expect(result).toMatchObject({ class: 'S1', stuckAt: '正常', publishedTotal: 2993 })
      expect(result.lastPassAt).toBe(hoursAgo(2))
    })

    it('keeps a partially isolated source in S1 and names the isolated seasons', () => {
      const result = classifySource(
        source({
          slug: 'gate_futures',
          publicName: 'gateio',
          published: { '30D': 603, '90D': 508 },
          isolations: { '7D': ['latest_attempt_failed'] },
          expectedSeasons: ['30D', '90D'],
        }),
        NOW
      )
      expect(result.class).toBe('S1')
      expect(result.stuckAt).toBe('已公开；被隔离的档：7D latest_attempt_failed')
    })

    it('passes exactly at the 24h boundary', () => {
      const result = classifySource(source({ latestPasses: stalePasses(HEALTHY_PASS_HOURS) }), NOW)
      expect(result.class).toBe('S1')
    })
  })

  describe('S2 已接入未公开', () => {
    it('isolated with no published rows (awaiting first capture)', () => {
      const result = classifySource(
        source({
          slug: 'mexc_futures',
          publicName: 'mexc',
          traderKindScope: 'mixed',
          published: {},
          isolations: {
            '7D': ['awaiting_first_capture'],
            '30D': ['awaiting_first_capture'],
            '90D': ['awaiting_first_capture'],
          },
          latestPasses: stalePasses(24 * 106),
          latestAttempts: [],
          expectedSeasons: [],
        }),
        NOW
      )
      expect(result.class).toBe('S2')
      expect(result.stuckAt).toContain('被隔离：7D/30D/90D awaiting_first_capture')
      expect(result.stuckAt).toContain('没有采集尝试记录')
    })

    it('published rows still served but no pass within 24h', () => {
      const result = classifySource(
        source({
          latestPasses: stalePasses(HEALTHY_PASS_HOURS + 1),
          latestAttempts: [
            {
              timeframe: 7,
              terminalState: 'unknown',
              reasonCode: 'population_unknown',
              startedAt: hoursAgo(1),
            },
          ],
        }),
        NOW
      )
      expect(result.class).toBe('S2')
      expect(result.stuckAt).toContain('服务头里仍有 2993 行公开')
      expect(result.stuckAt).toContain('最近尝试 7D unknown/population_unknown')
    })

    it('in the expected set with a recent pass, waiting for the next publication', () => {
      const result = classifySource(source({ published: {}, latestPasses: stalePasses(48) }), NOW)
      expect(result.class).toBe('S2')
      expect(result.stuckAt).toContain('等下一次发布进入服务头')
    })

    it('excluded from the expected set but still capturing recently', () => {
      const result = classifySource(
        source({ published: {}, expectedSeasons: [], latestPasses: stalePasses(5) }),
        NOW
      )
      expect(result.class).toBe('S2')
      expect(result.stuckAt).toContain('不在公开期望集里（代码层隔离），采集正常')
    })

    it('a published source with no pass at all is not healthy', () => {
      const result = classifySource(
        source({
          latestPasses: [{ timeframe: 7, derived: false, scrapedAt: null, count: null }],
        }),
        NOW
      )
      expect(result.class).toBe('S2')
      expect(result.stuckAt).toContain('从未通过人数门')
    })
  })

  describe('S3 只抓不公开', () => {
    it('shadow source with a registered contract and fresh captures', () => {
      const result = classifySource(
        source({ slug: 'okx_web3_solana', servingMode: 'shadow', published: {} }),
        NOW
      )
      expect(result).toMatchObject({
        class: 'S3',
        stuckAt: '按设计只抓不公开（serving_mode=shadow），采集正常',
      })
    })

    it('shadow source whose captures keep failing says so', () => {
      const result = classifySource(
        source({
          slug: 'okx_web3_solana',
          servingMode: 'shadow',
          published: {},
          latestPasses: stalePasses(24 * 106),
          latestAttempts: [
            {
              timeframe: 30,
              terminalState: 'processing_failed',
              reasonCode: 'validation_failed',
              startedAt: hoursAgo(1),
            },
            { timeframe: 7, terminalState: 'complete', reasonCode: null, startedAt: hoursAgo(3) },
          ],
        }),
        NOW
      )
      expect(result.class).toBe('S3')
      expect(result.stuckAt).toContain('但采集停滞')
      expect(result.stuckAt).toContain('最近尝试 30D processing_failed/validation_failed')
    })

    it('legacy serving mode is not public either', () => {
      expect(classifySource(source({ servingMode: 'legacy' }), NOW).class).toBe('S3')
    })
  })

  describe('S4 停用 / 等基础设施', () => {
    it.each([
      ['inactive', '已停用（status=inactive）'],
      ['blocked_pending_vps', '等基础设施（status=blocked_pending_vps）'],
      ['dropped', '已下线（status=dropped）'],
      ['paused', 'status=paused'],
    ])('status %s', (status, text) => {
      const result = classifySource(source({ status, published: {} }), NOW)
      expect(result).toMatchObject({ class: 'S4', stuckAt: text })
    })

    it('status wins over a missing contract and notes rows still served', () => {
      const result = classifySource(
        source({ status: 'inactive', contractRegistered: false, published: { '30D': 5 } }),
        NOW
      )
      expect(result.class).toBe('S4')
      expect(result.stuckAt).toBe('已停用（status=inactive）；服务头里仍有 5 行公开')
    })
  })

  describe('S5 名义启用实际停摆', () => {
    it('active without a registered capture contract', () => {
      const result = classifySource(
        source({
          slug: 'bitget_futures',
          contractRegistered: false,
          published: {},
          latestPasses: stalePasses(24 * 106),
        }),
        NOW
      )
      expect(result.class).toBe('S5')
      expect(result.stuckAt).toContain('未登记采集契约')
    })

    it('a shadow source without a contract is S5, not S3', () => {
      const result = classifySource(
        source({ slug: 'gtrade', servingMode: 'shadow', contractRegistered: false, published: {} }),
        NOW
      )
      expect(result.class).toBe('S5')
      expect(result.stuckAt).toContain('serving_mode=shadow')
    })

    it('code-quarantined source with no pass in 7 days (bitget bots)', () => {
      const result = classifySource(
        source({
          slug: 'bitget_bots_spot',
          traderKindScope: 'bot',
          published: {},
          expectedSeasons: [],
          latestPasses: [
            { timeframe: 30, derived: false, scrapedAt: hoursAgo(24 * 106), count: 9 },
          ],
          latestAttempts: [
            {
              timeframe: 30,
              terminalState: 'processing_failed',
              reasonCode: 'validation_failed',
              startedAt: hoursAgo(2),
            },
          ],
        }),
        NOW
      )
      expect(result.class).toBe('S5')
      expect(result.stuckAt).toContain('不在公开期望集里（代码层隔离）')
      expect(result.stuckAt).toContain('validation_failed')
    })

    it('in the expected set but no pass for more than 7 days', () => {
      const result = classifySource(
        source({ published: {}, latestPasses: stalePasses(STALLED_PASS_DAYS * 24 + 1) }),
        NOW
      )
      expect(result.class).toBe('S5')
      expect(result.stuckAt).toContain('天内没有通过人数门的快照（采集停摆）')
    })

    it('exactly 7 days old is still recent (S2)', () => {
      const result = classifySource(
        source({ published: {}, latestPasses: stalePasses(STALLED_PASS_DAYS * 24) }),
        NOW
      )
      expect(result.class).toBe('S2')
    })

    it('legacy_platform "null" sentinel excluded from the expected set and stalled', () => {
      const result = classifySource(
        source({
          published: {},
          legacyPlatformNullSentinel: true,
          expectedSeasons: [],
          latestPasses: [],
        }),
        NOW
      )
      expect(result.class).toBe('S5')
      expect(result.stuckAt).toContain('legacy_platform 为 "null" 占位')
      expect(result.stuckAt).toContain('从未通过人数门')
    })
  })
})

describe('latestPassAt', () => {
  it('prefers native passes even when a derived pass is newer', () => {
    const row = source({
      latestPasses: [
        { timeframe: 30, derived: false, scrapedAt: hoursAgo(30), count: 1900 },
        { timeframe: 7, derived: true, scrapedAt: hoursAgo(1), count: 1800 },
      ],
    })
    expect(latestPassAt(row)).toBe(hoursAgo(30))
    // so a stale native board with a fresh derived board is not S1
    expect(classifySource(row, NOW).class).toBe('S2')
  })

  it('falls back to derived passes when the source has no native board', () => {
    const row = source({
      latestPasses: [{ timeframe: 30, derived: true, scrapedAt: hoursAgo(3), count: 10 }],
    })
    expect(latestPassAt(row)).toBe(hoursAgo(3))
  })

  it('ignores unparseable timestamps', () => {
    const row = source({
      latestPasses: [{ timeframe: 7, derived: false, scrapedAt: 'not-a-date', count: 1 }],
    })
    expect(latestPassAt(row)).toBeNull()
  })
})

describe('describeIsolations', () => {
  it('groups seasons with the same reasons', () => {
    expect(
      describeIsolations(
        source({
          isolations: {
            '7D': ['untrusted'],
            '30D': ['latest_attempt_failed'],
            '90D': ['untrusted'],
          },
        })
      )
    ).toBe('7D/90D untrusted；30D latest_attempt_failed')
  })

  it('ignores empty reason lists', () => {
    expect(describeIsolations(source({ isolations: { '7D': [] } }))).toBe('')
  })
})

describe('buildSourceInventory', () => {
  it('adds S6 rows for spec sources missing from arena.sources and sorts by class', () => {
    const entries = buildSourceInventory(
      [
        source({ slug: 'zz_inactive', publicName: 'zz_inactive', status: 'inactive' }),
        source({ slug: 'aa_public', publicName: 'aa_public' }),
      ],
      { now: NOW, specSlugs: ['aa_public', 'spec_only', 'spec_only'] }
    )
    expect(entries.map((entry) => [entry.class, entry.slug])).toEqual([
      ['S1', 'aa_public'],
      ['S4', 'zz_inactive'],
      ['S6', 'spec_only'],
    ])
    expect(entries[2]).toMatchObject({ row: null, publishedTotal: 0, lastPassAt: null })
    expect(countByClass(entries)).toEqual({ S1: 1, S2: 0, S3: 0, S4: 1, S5: 0, S6: 1 })
  })

  it('produces no S6 rows without a spec list', () => {
    expect(buildSourceInventory([source()], { now: NOW }).map((e) => e.class)).toEqual(['S1'])
  })
})

describe('formatting', () => {
  it('renders identity, evidence and stuck step for one source', () => {
    const [entry] = buildSourceInventory(
      [
        source({
          slug: 'btcc_futures',
          publicName: 'btcc',
          nativeTimeframes: [30],
          derivedTimeframes: [7, 90],
          latestPasses: [
            { timeframe: 30, derived: false, scrapedAt: '2026-11-30T17:37:00.000Z', count: 1901 },
            { timeframe: 7, derived: true, scrapedAt: null, count: null },
          ],
          published: { '30D': 1000 },
          isolations: { '7D': ['untrusted'], '90D': ['untrusted'] },
        }),
      ],
      { now: NOW }
    )
    expect(formatInventoryEntry(entry)).toEqual([
      'S1 btcc_futures（btcc） active/serving/human 契约✓',
      '  通过 7D派生 从未 30D 11-30 17:37/1901｜尝试 7D complete｜公开 –/1000/–' +
        '｜隔离 7D/90D untrusted｜卡点：已公开；被隔离的档：7D/90D untrusted',
    ])
  })

  it('renders an S6 entry without a database row', () => {
    const [entry] = buildSourceInventory([], { now: NOW, specSlugs: ['aevo'] })
    expect(formatInventoryEntry(entry)).toEqual([
      'S6 aevo',
      '  卡点：规格要求，但 arena.sources 里没有这一行',
    ])
  })

  it('fits a small table in one message with class headers and counts', () => {
    const entries = buildSourceInventory(
      [source(), source({ slug: 'coinex_futures', publicName: 'coinex', status: 'inactive' })],
      { now: NOW }
    )
    const messages = formatSourceInventory(entries, NOW)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('🗂 来源总表 2026-11-30 19:00Z — 2 个来源')
    expect(messages[0]).toContain('S1 1 · S2 0 · S3 0 · S4 1 · S5 0 · S6 0')
    expect(messages[0]).toContain('【S1 公开且健康】')
    expect(messages[0]).toContain('【S4 停用 / 等基础设施】')
  })

  it('splits a large table into numbered messages within the size limit', () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      source({ slug: `source_${String(i).padStart(2, '0')}`, publicName: `source_${i}` })
    )
    const messages = formatSourceInventory(buildSourceInventory(rows, { now: NOW }), NOW, 1_000)
    expect(messages.length).toBeGreaterThan(1)
    for (const message of messages) expect(message.length).toBeLessThanOrEqual(1_000)
    expect(messages[0]).toContain(`（1/${messages.length}）`)
    expect(messages[1]).toContain(`🗂 来源总表（2/${messages.length}）`)
    const all = messages.join('\n')
    for (const row of rows) expect(all).toContain(row.slug)
  })
})
