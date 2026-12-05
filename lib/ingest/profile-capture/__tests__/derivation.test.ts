/**
 * Derivation metrics (#1002): a contract may declare a metric as the result of
 * a registered, versioned pure function over the capture's RAW payload, and an
 * endpoint pathname may carry the trader id.
 */

import type { ParsedStats, RawPage } from '../../core/types'
import { buildProfileAcquisition, profileRequestProjection } from '../capture'
import {
  assertProfileCaptureContract,
  PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  PROFILE_CAPTURE_CONTRACTS,
  PROFILE_METRIC_DERIVATIONS,
  profileCaptureContractSha256,
  profileEndpointPathname,
  type ProfileCaptureContract,
  type ProfileMetricDerivation,
} from '../contract'

const TRADER = '0xabc0000000000000000000000000000000000001'

/** ROI = Σ pnl ÷ Σ collateral × 100 over the rows of the window. */
const sumRoi: ProfileMetricDerivation = (payload, timeframe) => {
  const rows = (payload as { rows?: Array<{ tf: number; pnl: number; collateral: number }> }).rows
  if (!Array.isArray(rows)) return null
  const window = rows.filter((row) => row.tf === timeframe)
  const collateral = window.reduce((sum, row) => sum + row.collateral, 0)
  if (collateral <= 0) return null
  return (window.reduce((sum, row) => sum + row.pnl, 0) / collateral) * 100
}
const DERIVATIONS = new Map<string, ProfileMetricDerivation>([['beta-sum-roi@1', sumRoi]])

const CONTRACT: ProfileCaptureContract = {
  document: PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  captureContract: 'beta_perp-profile-capture@1',
  sourceSlug: 'beta_perp',
  timeframes: [7, 30],
  endpoints: [
    {
      id: 'history',
      origin: 'https://api.beta.example',
      pathname: '/api/history/{trader}/stats',
      queryAllowlist: ['chainId'],
      required: true,
    },
  ],
  metrics: {
    roi: { endpoint: 'history', derivation: 'beta-sum-roi@1' },
    total_positions: { endpoint: 'history', path: ['count'], transform: 'identity' },
  },
}

const PAYLOAD = {
  count: 2,
  rows: [
    { tf: 7, pnl: 30, collateral: 100 },
    { tf: 7, pnl: -10, collateral: 100 },
    { tf: 30, pnl: 500, collateral: 1_000 },
  ],
}

function stats(overrides: Partial<ParsedStats> = {}): ParsedStats {
  return {
    timeframe: 7,
    asOf: '2026-01-01T00:00:00.000Z',
    roi: 10,
    pnl: null,
    sharpe: null,
    mdd: null,
    winRate: null,
    winPositions: null,
    totalPositions: 2,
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

function page(trader = TRADER, payload: unknown = PAYLOAD): RawPage {
  return {
    pageIndex: 0,
    url: `https://api.beta.example/api/history/${trader}/stats?chainId=42161&_=1`,
    payload,
    fetchedAt: '2026-01-01T00:00:00.000Z',
  }
}

function build(overrides: Partial<Parameters<typeof buildProfileAcquisition>[0]> = {}) {
  const parsed = stats()
  return buildProfileAcquisition({
    contract: CONTRACT,
    contractSha256: profileCaptureContractSha256(CONTRACT, DERIVATIONS),
    attemptId: '00000000-0000-4000-8000-000000000001',
    exchangeTraderId: TRADER,
    timeframe: 7,
    pages: [page()],
    parsed,
    stored: parsed,
    derivations: DERIVATIONS,
    ...overrides,
  })
}

describe('derivation metric contracts', () => {
  it('attests a value the registered function reproduces, naming the function', () => {
    const result = build()
    expect(result.terminalState).toBe('complete')
    expect(result.attestedMetrics).toEqual(['roi', 'total_positions'])
    expect(result.manifest?.metrics.roi).toEqual({
      endpoint: 'history',
      derivation: 'beta-sum-roi@1',
      value: 10,
    })
    expect(result.manifest?.metrics.total_positions).toEqual({
      endpoint: 'history',
      path: ['count'],
      raw_value: 2,
      value: 2,
    })
  })

  it('is a projection mismatch when the parser disagrees with the function', () => {
    const parsed = stats({ roi: 11 })
    const result = build({ parsed, stored: parsed })
    expect(result).toMatchObject({
      terminalState: 'processing_failed',
      reasonCode: 'projection_mismatch',
    })
  })

  it('is a projection mismatch when the function cannot determine a value the parser gave', () => {
    const result = build({ pages: [page(TRADER, { count: 2, rows: [] })] })
    expect(result).toMatchObject({ reasonCode: 'projection_mismatch' })
  })

  it('is a projection mismatch, not a crash, when the function throws', () => {
    const throwing = new Map<string, ProfileMetricDerivation>([
      [
        'beta-sum-roi@1',
        () => {
          throw new Error('boom')
        },
      ],
    ])
    const result = build({ derivations: throwing })
    expect(result).toMatchObject({ reasonCode: 'projection_mismatch' })
    expect(result.terminalState === 'complete' ? '' : result.detail).toContain('boom')
  })

  it('omits a derived metric the parser honestly left NULL', () => {
    const parsed = stats({ roi: null })
    const result = build({ parsed, stored: parsed })
    expect(result.attestedMetrics).toEqual(['total_positions'])
  })

  it('omits a derived metric that validation changed before storing', () => {
    const result = build({ stored: stats({ roi: null }) })
    expect(result.attestedMetrics).toEqual(['total_positions'])
  })

  it('uses the attempt timeframe', () => {
    const parsed = stats({ timeframe: 30, roi: 50 })
    const result = build({ timeframe: 30, parsed, stored: parsed })
    expect(result.manifest?.metrics.roi).toMatchObject({ value: 50 })
  })

  it('refuses an unregistered or malformed derivation, and a mixed declaration', () => {
    expect(() => assertProfileCaptureContract(CONTRACT)).toThrow(/is not registered/)
    const withRoi = (roi: unknown): ProfileCaptureContract =>
      ({ ...CONTRACT, metrics: { roi } }) as unknown as ProfileCaptureContract
    expect(() =>
      assertProfileCaptureContract(withRoi({ endpoint: 'history', derivation: 'Bad' }), DERIVATIONS)
    ).toThrow(/derivation name/)
    expect(() =>
      assertProfileCaptureContract(
        withRoi({
          endpoint: 'history',
          derivation: 'beta-sum-roi@1',
          path: ['x'],
          transform: 'identity',
        }),
        DERIVATIONS
      )
    ).toThrow(/mixes a derivation/)
  })

  it('puts the derivation version into the contract hash', () => {
    const v2 = new Map(DERIVATIONS).set('beta-sum-roi@2', sumRoi)
    const bumped: ProfileCaptureContract = {
      ...CONTRACT,
      metrics: { ...CONTRACT.metrics, roi: { endpoint: 'history', derivation: 'beta-sum-roi@2' } },
    }
    expect(profileCaptureContractSha256(bumped, v2)).not.toBe(
      profileCaptureContractSha256(CONTRACT, DERIVATIONS)
    )
  })
})

describe('trader placeholder in an endpoint pathname', () => {
  it('matches only the attempt trader and binds the concrete pathname', () => {
    const other = '0xdef0000000000000000000000000000000000002'
    expect(build({ pages: [page(other)] })).toMatchObject({
      terminalState: 'processing_failed',
      reasonCode: 'undeclared_endpoint',
    })
    const url = new URL(page().url)
    expect(profileRequestProjection(CONTRACT, CONTRACT.endpoints[0], url)).toMatchObject({
      pathname: `/api/history/${TRADER}/stats`,
      query: [['chainId', '42161']],
    })
    expect(profileEndpointPathname(CONTRACT.endpoints[0], TRADER)).toBe(
      `/api/history/${TRADER}/stats`
    )
  })

  it.each(['/api/{trader}/{trader}', '/api/x{trader}/stats', '/api/{other}/stats'])(
    'refuses a malformed placeholder: %s',
    (pathname) => {
      const contract: ProfileCaptureContract = {
        ...CONTRACT,
        endpoints: [{ ...CONTRACT.endpoints[0], pathname }],
      }
      expect(() => assertProfileCaptureContract(contract, DERIVATIONS)).toThrow(/placeholder/)
    }
  )
})

describe('registered derivations', () => {
  it('only gtrade declares a derivation or a trader placeholder', () => {
    expect([...PROFILE_METRIC_DERIVATIONS.keys()]).toEqual(['gtrade-peak-open-collateral-roi@1'])
    for (const contract of PROFILE_CAPTURE_CONTRACTS.values()) {
      const uses = /derivation|\{trader\}/.test(JSON.stringify(contract))
      expect(uses).toBe(contract.sourceSlug === 'gtrade')
    }
  })
})
