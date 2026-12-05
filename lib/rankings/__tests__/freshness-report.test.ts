import { parseFreshnessReport, type FreshnessReport } from '../freshness-report'

function report(overrides: Partial<FreshnessReport> = {}): FreshnessReport {
  return {
    ok: true,
    checked_at: '2026-07-18T18:00:00.000Z',
    summary: { total: 1, fresh: 1, stale: 0, critical: 0, unknown: 0, quarantined: 0, held: 0 },
    thresholds: { stale_hours: 8, critical_hours: 24 },
    platforms: [
      {
        platform: 'gmx',
        displayName: 'GMX',
        lastUpdate: '2026-07-18T17:00:00.000Z',
        ageMs: 3_600_000,
        ageHours: 1,
        status: 'fresh',
        recordCount: 120,
      },
    ],
    ...overrides,
  }
}

describe('parseFreshnessReport', () => {
  it('accepts the shared numeric threshold and camelCase platform contract', () => {
    expect(parseFreshnessReport(report())).toEqual(report())
  })

  it('accepts an unknown-only fail-closed report', () => {
    const unknownReport = report({
      ok: false,
      summary: { total: 1, fresh: 0, stale: 0, critical: 0, unknown: 1, quarantined: 0, held: 0 },
      platforms: [
        {
          platform: 'gmx',
          displayName: 'GMX',
          lastUpdate: null,
          ageMs: null,
          ageHours: null,
          status: 'unknown',
          recordCount: 0,
        },
      ],
    })

    expect(parseFreshnessReport(unknownReport)).toEqual(unknownReport)
  })

  it('accepts a quarantined source with its seasons, reasons and start time', () => {
    const quarantined = report({
      ok: false,
      summary: { total: 1, fresh: 0, stale: 0, critical: 0, unknown: 0, quarantined: 1, held: 0 },
      platforms: [
        {
          platform: 'bybit',
          displayName: 'bybit',
          lastUpdate: '2026-07-16T17:00:00.000Z',
          ageMs: 1,
          ageHours: 0,
          status: 'quarantined',
          recordCount: 0,
          quarantine: [
            {
              season: '90D',
              reasons: ['stale'],
              since: '2026-07-17T00:00:00.000Z',
              lastConfirmedAt: '2026-07-18T17:00:00.000Z',
            },
          ],
        },
      ],
    })
    expect(parseFreshnessReport(quarantined)).toEqual(quarantined)
    expect(() => parseFreshnessReport({ ...quarantined, ok: true })).toThrow(
      'freshness ok does not match summary'
    )
  })

  it('accepts a source held by the count gate and requires its count in the summary', () => {
    const held = report({
      ok: false,
      summary: { total: 1, fresh: 0, stale: 0, critical: 0, unknown: 0, quarantined: 0, held: 1 },
      platforms: [
        {
          platform: 'binance_web3',
          displayName: 'Binance Wallet',
          lastUpdate: '2026-12-04T06:00:04.000Z',
          ageMs: 1,
          ageHours: 0,
          status: 'held',
          recordCount: 773,
          hold: [
            {
              season: '7D',
              reason: 'count_gate_pending',
              lastCrawlAt: '2026-12-04T16:04:21.000Z',
              actualCount: 173,
              baselineUsed: 157,
            },
          ],
        },
      ],
    })
    expect(parseFreshnessReport(held)).toEqual(held)
    expect(() => parseFreshnessReport({ ...held, ok: true })).toThrow(
      'freshness ok does not match summary'
    )
    expect(() =>
      parseFreshnessReport({ ...held, summary: { ...held.summary, held: 0, stale: 1 } })
    ).toThrow('freshness summary does not match platform statuses')
    expect(() =>
      parseFreshnessReport({
        ...held,
        platforms: [
          { ...held.platforms[0], hold: [{ ...held.platforms[0].hold[0], reason: 'x' }] },
        ],
      })
    ).toThrow('reason is invalid')
  })

  it('treats a report without a held count (older deployment) as none', () => {
    const legacy = {
      ...report(),
      summary: { total: 1, fresh: 1, stale: 0, critical: 0, unknown: 0, quarantined: 0 },
    }
    expect(parseFreshnessReport(legacy).summary.held).toBe(0)
  })

  it('treats a report without a quarantined count (older deployment) as none', () => {
    const legacy = {
      ...report(),
      summary: { total: 1, fresh: 1, stale: 0, critical: 0, unknown: 0 },
    }
    expect(parseFreshnessReport(legacy).summary.quarantined).toBe(0)
  })

  it.each([
    [{ error: 'unauthorized' }, 'freshness report ok must be boolean'],
    [{ ...report(), thresholds: { stale: '8h', critical: '24h' } }, 'freshness stale threshold'],
    [
      {
        ...report(),
        ok: false,
        summary: { total: 1, fresh: 1, stale: 0, critical: 0, unknown: 0 },
      },
      'freshness ok does not match summary',
    ],
    [
      {
        ...report(),
        summary: { total: 2, fresh: 2, stale: 0, critical: 0, unknown: 0 },
      },
      'freshness summary does not match platform statuses',
    ],
  ])('rejects malformed or internally inconsistent payloads', (payload, message) => {
    expect(() => parseFreshnessReport(payload)).toThrow(message)
  })
})
