import type { ParsedProfile, ParsedStats, RawPage } from '../../core/types'
import {
  buildProfileAcquisition,
  lastStatsBlock,
  type BuildProfileAcquisitionInput,
} from '../capture'
import {
  assertProfileCaptureContract,
  getProfileCaptureContract,
  getProfileCaptureContractByName,
  PROFILE_CAPTURE_CONTRACTS,
  PROFILE_CAPTURE_CONTRACTS_BY_NAME,
  profileCaptureContractSha256,
  PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  type ProfileCaptureContract,
} from '../contract'
import { expectProfileContractAttests, runProfileContractFixture } from '../test-helper'

const CONTRACT: ProfileCaptureContract = {
  document: PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  captureContract: 'alpha_futures-profile-capture@1',
  sourceSlug: 'alpha_futures',
  timeframes: [30, 90],
  endpoints: [
    {
      id: 'detail',
      origin: 'https://api.alpha.example',
      pathname: '/v1/trader/detail',
      queryAllowlist: ['uid', 'range'],
      required: true,
    },
    {
      id: 'risk',
      origin: 'https://api.alpha.example',
      pathname: '/v1/trader/risk',
      queryAllowlist: ['uid', 'range'],
      required: true,
    },
  ],
  metrics: {
    pnl: { endpoint: 'detail', path: ['data', 'pnl'], transform: 'identity' },
    win_rate: { endpoint: 'detail', path: ['data', 'winRate'], transform: 'fraction_to_percent' },
    mdd: {
      endpoint: 'risk',
      path: ['data', 'items', 0, 'mdd'],
      transform: 'abs_fraction_to_percent',
    },
    total_positions: { endpoint: 'risk', path: ['data', 'trades'], transform: 'identity' },
  },
}

function stats(overrides: Partial<ParsedStats> = {}): ParsedStats {
  return {
    timeframe: 90,
    asOf: '2026-01-01T00:00:00.000Z',
    roi: 12,
    pnl: 1500.5,
    sharpe: null,
    mdd: 23.5,
    winRate: 61,
    winPositions: null,
    totalPositions: 40,
    copierPnl: null,
    copierCount: null,
    aum: null,
    volume: null,
    profitShareRate: null,
    holdingDurationAvgHours: null,
    tradingPreferences: null,
    extras: {},
    ...overrides,
  }
}

function pages(
  detail: Record<string, unknown> = { pnl: '1500.5', winRate: 0.61 },
  risk: Record<string, unknown> = { items: [{ mdd: -0.235 }], trades: 40 },
  query = 'uid=T1&range=90&_=1700000000'
): RawPage[] {
  return [
    {
      pageIndex: 0,
      url: `https://api.alpha.example/v1/trader/detail?${query}`,
      payload: { code: 0, data: detail },
      fetchedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      pageIndex: 1,
      url: `https://api.alpha.example/v1/trader/risk?${query}`,
      payload: { code: 0, data: risk },
      fetchedAt: '2026-01-01T00:00:00.000Z',
    },
  ]
}

function build(overrides: Partial<BuildProfileAcquisitionInput> = {}) {
  const parsed = stats()
  return buildProfileAcquisition({
    contract: CONTRACT,
    contractSha256: profileCaptureContractSha256(CONTRACT),
    attemptId: '00000000-0000-4000-8000-0000000000aa',
    exchangeTraderId: 'T1',
    timeframe: 90,
    pages: pages(),
    parsed,
    stored: parsed,
    ...overrides,
  })
}

describe('profile capture contract', () => {
  it('pins the contract document by a stable hash that changes with any edit', () => {
    const sha = profileCaptureContractSha256(CONTRACT)
    expect(sha).toMatch(/^[0-9a-f]{64}$/)
    expect(profileCaptureContractSha256({ ...CONTRACT })).toBe(sha)
    expect(
      profileCaptureContractSha256({
        ...CONTRACT,
        metrics: {
          ...CONTRACT.metrics,
          pnl: { endpoint: 'detail', path: ['data', 'totalPnl'], transform: 'identity' },
        },
      })
    ).not.toBe(sha)
  })

  it.each([
    ['a name of another source', { captureContract: 'beta_futures-profile-capture@1' }],
    ['a kind name of another source', { captureContract: 'alpha_spot_kind-profile-capture@1' }],
    ['a kind with an underscore', { captureContract: 'alpha_futures_a_b-profile-capture@1' }],
    ['an empty kind', { captureContract: 'alpha_futures_-profile-capture@1' }],
    [
      'an undeclared timeframe',
      { timeframes: [7, 14] as unknown as ProfileCaptureContract['timeframes'] },
    ],
    [
      'a metric from an optional endpoint',
      {
        endpoints: CONTRACT.endpoints.map((endpoint) => ({
          ...endpoint,
          required: endpoint.id === 'detail',
        })),
      },
    ],
    [
      'a duplicated route',
      { endpoints: [CONTRACT.endpoints[0], { ...CONTRACT.endpoints[0], id: 'again' }] },
    ],
    [
      'a non-https origin',
      {
        endpoints: CONTRACT.endpoints.map((endpoint) => ({
          ...endpoint,
          origin: 'http://api.alpha.example',
        })),
      },
    ],
    [
      'a non-attestable metric',
      { metrics: { aum: { endpoint: 'detail', path: ['x'], transform: 'identity' } } },
    ],
    [
      'a per-timeframe key missing a contracted window',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', { byTimeframe: { '90': 'pnl90' } }],
            transform: 'identity',
          },
        },
      },
    ],
    [
      'a per-timeframe key for an unknown window',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', { byTimeframe: { '30': 'pnl30', '90': 'pnl90', '180': 'x' } }],
            transform: 'identity',
          },
        },
      },
    ],
    [
      'a last-element step that is not exactly { last: true }',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', 'series', { last: false }, 'pnl'],
            transform: 'identity',
          },
        },
      },
    ],
    [
      'a last-element step with another key',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', 'series', { last: true, index: 0 }, 'pnl'],
            transform: 'identity',
          },
        },
      },
    ],
    [
      'a match step with another key',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', 'windows', { matchTimeframe: 'type', index: 0 }, 'pnl'],
            transform: 'identity',
          },
        },
      },
    ],
    [
      'a match step without a key name',
      {
        metrics: {
          pnl: {
            endpoint: 'detail',
            path: ['data', 'windows', { matchTimeframe: '' }, 'pnl'],
            transform: 'identity',
          },
        },
      },
    ],
  ])('rejects %s', (_label, change) => {
    expect(() =>
      assertProfileCaptureContract({ ...CONTRACT, ...change } as ProfileCaptureContract)
    ).toThrow(TypeError)
  })

  it('accepts a per-kind contract name of its source', () => {
    expect(() =>
      assertProfileCaptureContract({
        ...CONTRACT,
        captureContract: 'alpha_futures_uta-profile-capture@1',
      })
    ).not.toThrow()
  })

  it('finds a declared contract by name only for its own source', () => {
    const kind = { ...CONTRACT, captureContract: 'alpha_futures_uta-profile-capture@1' }
    const registry = new Map(
      [CONTRACT, kind].map((contract) => [contract.captureContract, contract])
    )
    expect(getProfileCaptureContractByName('alpha_futures', kind.captureContract, registry)).toBe(
      kind
    )
    expect(() =>
      getProfileCaptureContractByName('beta_futures', kind.captureContract, registry)
    ).toThrow('is not a contract of source beta_futures')
    expect(() =>
      getProfileCaptureContractByName('alpha_futures', 'alpha_futures-profile-capture@9', registry)
    ).toThrow('is not a declared contract')
  })

  it('the by-name registry holds every primary contract under its own name', () => {
    for (const contract of PROFILE_CAPTURE_CONTRACTS.values()) {
      expect(PROFILE_CAPTURE_CONTRACTS_BY_NAME.get(contract.captureContract)).toBe(contract)
    }
    for (const [name, contract] of PROFILE_CAPTURE_CONTRACTS_BY_NAME) {
      expect(contract.captureContract).toBe(name)
      expect(getProfileCaptureContractByName(contract.sourceSlug, name)).toBe(contract)
    }
  })

  it('declares only sources with a reviewed contract', () => {
    expect(getProfileCaptureContract('alpha_futures')).toBeNull()
    expect(getProfileCaptureContract('bitget_spot')).toBeNull()
    expect(getProfileCaptureContract('alpha_futures', new Map([['alpha_futures', CONTRACT]]))).toBe(
      CONTRACT
    )
    expect(() => getProfileCaptureContract('beta', new Map([['beta', CONTRACT]]))).toThrow(
      'holds another source'
    )
  })
})

describe('buildProfileAcquisition', () => {
  it('proves a complete capture and attests every declared metric the parser read from RAW', () => {
    const result = build()
    expect(result.terminalState).toBe('complete')
    if (result.terminalState !== 'complete') return
    expect(result.attestedMetrics).toEqual(['mdd', 'pnl', 'total_positions', 'win_rate'])
    expect(result.manifest.metrics.mdd).toEqual({
      endpoint: 'risk',
      path: ['data', 'items', 0, 'mdd'],
      raw_value: -0.235,
      value: 23.5,
    })
    expect(result.manifest.metrics.pnl?.raw_value).toBe('1500.5')
    expect(result.manifest.requests.map((request) => request.endpoint)).toEqual(['detail', 'risk'])
    expect(result.sourceRunId).toMatch(/^[0-9a-f]{64}$/)
    expect(build().sourceRunId).toBe(result.sourceRunId)
  })

  it('binds the request projection to identity parameters only', () => {
    const base = build()
    const cacheBusted = build({ pages: pages(undefined, undefined, 'range=90&uid=T1&_=9') })
    const otherTrader = build({ pages: pages(undefined, undefined, 'uid=T2&range=90') })
    if (
      base.terminalState !== 'complete' ||
      cacheBusted.terminalState !== 'complete' ||
      otherTrader.terminalState !== 'complete'
    ) {
      throw new Error('expected complete captures')
    }
    expect(cacheBusted.manifest.requests).toEqual(base.manifest.requests)
    expect(otherTrader.manifest.requests[0].request_projection_sha256).not.toBe(
      base.manifest.requests[0].request_projection_sha256
    )
    // The response hash binds the payload: a different answer is a different run.
    const otherAnswer = build({ pages: pages({ pnl: '1500.5', winRate: 0.61, extra: 1 }) })
    if (otherAnswer.terminalState !== 'complete') throw new Error('expected complete')
    expect(otherAnswer.sourceRunId).not.toBe(base.sourceRunId)
  })

  it('leaves an honest parser NULL and a validation-clamped value unattested', () => {
    const parsed = stats({ winRate: null, mdd: 150 })
    const result = build({
      pages: pages({ pnl: 1500.5, winRate: null }, { items: [{ mdd: 1.5 }], trades: 40 }),
      parsed,
      stored: { ...parsed, mdd: null },
    })
    expect(result.terminalState).toBe('complete')
    expect(result.attestedMetrics).toEqual(['pnl', 'total_positions'])
  })

  it.each([
    [
      'a parser value the declared field does not supply',
      { pages: pages({ pnl: 1499, winRate: 0.61 }) },
      'processing_failed',
      'projection_mismatch',
    ],
    [
      'a parser value whose declared field is absent',
      { pages: pages({ winRate: 0.61 }) },
      'processing_failed',
      'projection_mismatch',
    ],
    ['a missing required endpoint', { pages: pages().slice(0, 1) }, 'partial', 'endpoint_missing'],
    [
      'a page from an undeclared endpoint',
      {
        pages: [
          ...pages(),
          { pageIndex: 2, url: 'https://api.alpha.example/v1/other', payload: {}, fetchedAt: '' },
        ],
      },
      'processing_failed',
      'undeclared_endpoint',
    ],
    [
      'a second page of one endpoint',
      { pages: [...pages(), pages()[0]] },
      'processing_failed',
      'duplicate_endpoint_page',
    ],
    [
      'no block for the attempt timeframe',
      { parsed: stats({ timeframe: 30 }) },
      'processing_failed',
      'stats_block_missing',
    ],
  ])('refuses %s', (_label, change, state, reason) => {
    const result = build(change as Partial<BuildProfileAcquisitionInput>)
    expect(result.terminalState).toBe(state)
    expect(result.reasonCode).toBe(reason)
    expect(result.attestedMetrics).toEqual([])
    expect(result.manifest).toBeNull()
  })

  it('refuses a timeframe the contract does not cover', () => {
    expect(() => build({ timeframe: 7 })).toThrow('does not cover 7d')
  })

  describe('a last-element step', () => {
    const SERIES: ProfileCaptureContract = {
      ...CONTRACT,
      captureContract: 'alpha_futures-profile-capture@2',
      endpoints: [CONTRACT.endpoints[0]],
      metrics: {
        roi: {
          endpoint: 'detail',
          path: ['data', 'series', { last: true }, 'rate'],
          transform: 'identity',
        },
      },
    }
    const seriesPages = (series: unknown[]): RawPage[] => [
      { ...pages()[0], payload: { code: 0, data: { series } } },
    ]
    const run = (series: unknown[], roi: number | null) =>
      buildProfileAcquisition({
        contract: SERIES,
        contractSha256: profileCaptureContractSha256(SERIES),
        attemptId: '00000000-0000-4000-8000-0000000000ab',
        exchangeTraderId: 'T1',
        timeframe: 90,
        pages: seriesPages(series),
        parsed: stats({ roi }),
        stored: stats({ roi }),
      })

    it('reads the final element and records its concrete index', () => {
      const result = run([{ rate: 1 }, { rate: 2 }, { rate: '3.5' }], 3.5)
      expect(result.terminalState).toBe('complete')
      expect(result.manifest?.metrics.roi).toEqual({
        endpoint: 'detail',
        path: ['data', 'series', 2, 'rate'],
        raw_value: '3.5',
        value: 3.5,
      })
    })

    it('refuses a parser value that is not the final element', () => {
      expect(run([{ rate: 1 }, { rate: 2 }], 1).reasonCode).toBe('projection_mismatch')
    })

    it('an empty series has no final element: NULL is honest, a value is a mismatch', () => {
      const absent = run([], null)
      expect(absent.terminalState).toBe('complete')
      expect(absent.attestedMetrics).toEqual([])
      expect(run([], 2).reasonCode).toBe('projection_mismatch')
    })

    describe('a match-timeframe step (#956)', () => {
      // Bitget bots tradeStrategyInfo shape: every window is one array element
      // tagged with its window.
      const WINDOWS: ProfileCaptureContract = {
        ...CONTRACT,
        captureContract: 'alpha_futures-profile-capture@3',
        timeframes: [7, 30, 90],
        endpoints: [CONTRACT.endpoints[0]],
        metrics: {
          roi: {
            endpoint: 'detail',
            path: ['data', 'performances', { matchTimeframe: 'performanceType' }, 'profitRate'],
            transform: 'identity',
          },
        },
      }
      const run = (performances: unknown, roi: number | null, timeframe: 7 | 30 | 90 = 30) =>
        buildProfileAcquisition({
          contract: WINDOWS,
          contractSha256: profileCaptureContractSha256(WINDOWS),
          attemptId: '00000000-0000-4000-8000-0000000000ac',
          exchangeTraderId: 'T1',
          timeframe,
          pages: [{ ...pages()[0], payload: { code: 0, data: { performances } } }],
          parsed: stats({ roi, timeframe }),
          stored: stats({ roi, timeframe }),
        })
      const LIVE = [
        { performanceType: 7, profitRate: '-56.92' },
        { performanceType: 30, profitRate: '-287.89' },
        { performanceType: 90, profitRate: '22869.74' },
      ]

      it('accepts the step in a contract', () => {
        expect(() => assertProfileCaptureContract(WINDOWS)).not.toThrow()
      })

      it('reads the element tagged with the requested window and records its index', () => {
        const result = run(LIVE, -287.89)
        expect(result.terminalState).toBe('complete')
        expect(result.manifest?.metrics.roi).toEqual({
          endpoint: 'detail',
          path: ['data', 'performances', 1, 'profitRate'],
          raw_value: '-287.89',
          value: -287.89,
        })
        expect(run(LIVE, 22869.74, 90).manifest?.metrics.roi?.path).toEqual([
          'data',
          'performances',
          2,
          'profitRate',
        ])
      })

      it('follows the tag, not the position, when the exchange reorders the windows', () => {
        const result = run([LIVE[2], LIVE[0], LIVE[1]], -287.89)
        expect(result.manifest?.metrics.roi?.path).toEqual([
          'data',
          'performances',
          2,
          'profitRate',
        ])
        // The value of another window is never the requested one.
        expect(run([LIVE[2], LIVE[0], LIVE[1]], 22869.74).reasonCode).toBe('projection_mismatch')
      })

      it.each([
        ['no element carries the window', [LIVE[0], LIVE[2]]],
        ['two elements carry the window', [...LIVE, { performanceType: 30, profitRate: '1' }]],
        ['the tag is text, not the number', [{ performanceType: '30', profitRate: '-287.89' }]],
        ['an element is not an object', [30, null, [LIVE[1]]]],
        ['the value is not an array', { performanceType: 30, profitRate: '-287.89' }],
      ])('%s: the path does not exist', (_label, performances) => {
        // NULL from the parser is honest absence; a parser value is a mismatch.
        const absent = run(performances, null)
        expect(absent.terminalState).toBe('complete')
        expect(absent.attestedMetrics).toEqual([])
        expect(run(performances, -287.89).reasonCode).toBe('projection_mismatch')
      })
    })
  })
})

describe('lastStatsBlock', () => {
  it('selects the block the writer stores last for the timeframe', () => {
    const first = stats({ pnl: 1 })
    const last = stats({ pnl: 2 })
    expect(
      lastStatsBlock([{ stats: [first] }, { stats: [stats({ timeframe: 30 }), last] }], 90)
    ).toEqual({
      profileIndex: 1,
      block: last,
    })
    expect(lastStatsBlock([{ stats: [first] }], 7)).toBeNull()
  })
})

describe('test helper', () => {
  const parseProfile = (payload: unknown): ParsedProfile => {
    const data = (payload as { data: Record<string, unknown> }).data
    const block =
      'pnl' in data
        ? stats({
            pnl: Number(data.pnl),
            winRate: Number(data.winRate) * 100,
            mdd: null,
            totalPositions: null,
          })
        : stats({
            pnl: null,
            winRate: null,
            mdd: Math.abs(Number((data.items as Array<{ mdd: number }>)[0].mdd)) * 100,
            totalPositions: Number(data.trades),
          })
    return { stats: [block], series: [], nickname: null, avatarUrlOrigin: null }
  }

  it('runs a source parser over recorded pages like the worker does', () => {
    // Each page's block replaces the row: only the last page's values survive,
    // so a two-endpoint source must merge them in its parser to attest both.
    const result = runProfileContractFixture({
      contract: CONTRACT,
      timeframe: 90,
      pages: pages(),
      parseProfile,
    })
    expect(result.terminalState).toBe('complete')
    expect(result.attestedMetrics).toEqual(['mdd', 'total_positions'])
  })

  it('throws with the typed outcome when a declared contract is not met', () => {
    expect(() =>
      expectProfileContractAttests({
        contract: CONTRACT,
        timeframe: 90,
        pages: pages(),
        parseProfile,
        metrics: ['mdd', 'pnl', 'total_positions', 'win_rate'],
      })
    ).toThrow('attests [mdd,total_positions], expected [mdd,pnl,total_positions,win_rate]')
    expect(() =>
      expectProfileContractAttests({
        contract: CONTRACT,
        timeframe: 90,
        pages: pages().slice(1),
        parseProfile,
        metrics: ['mdd'],
      })
    ).toThrow('partial/endpoint_missing')
  })
})
