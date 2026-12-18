import type { Job } from 'bullmq'
import type { ParsedProfile, ParsedStats, SourceRow } from '@/lib/ingest/core/types'
import {
  PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  type ProfileCaptureContract,
} from '@/lib/ingest/profile-capture/contract'

const actualContractModule = jest.requireActual<
  typeof import('@/lib/ingest/profile-capture/contract')
>('@/lib/ingest/profile-capture/contract')
import type { TierJobData } from '../../queues'

const mockGetSourceBySlug = jest.fn()
const mockProfileTimeframes = jest.fn()
const mockGetLatestPassedNativeCohort = jest.fn()
const mockGetAdapter = jest.fn()
const mockGetProfile = jest.fn()
const mockParseProfile = jest.fn()
const mockOpenSession = jest.fn()
const mockWriteRawObject = jest.fn()
const mockPublishProfile = jest.fn()
const mockDbQuery = jest.fn()
const mockContract = jest.fn()
const mockContractByName = jest.fn()

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: jest.fn(() => ({ query: (...args: unknown[]) => mockDbQuery(...args) })),
  ingestClientConnect: jest.fn(),
}))
jest.mock('@/lib/ingest/sources', () => ({
  getSourceBySlug: (...args: unknown[]) => mockGetSourceBySlug(...args),
  profileTimeframes: (...args: unknown[]) => mockProfileTimeframes(...args),
}))
jest.mock('@/lib/ingest/native-cohort', () => ({
  getLatestPassedNativeCohort: (...args: unknown[]) => mockGetLatestPassedNativeCohort(...args),
}))
jest.mock('@/lib/ingest/core/adapter', () => ({
  getAdapter: (...args: unknown[]) => mockGetAdapter(...args),
}))
jest.mock('@/lib/ingest/fetch/fetcher', () => ({
  openSession: (...args: unknown[]) => mockOpenSession(...args),
  getCircuit: () => ({ recordParseFailure: jest.fn() }),
}))
jest.mock('@/lib/ingest/raw', () => ({
  writeRawObject: (...args: unknown[]) => mockWriteRawObject(...args),
  writeCopierSnapshotRawArtifact: jest.fn(),
  writePositionHistoryRawArtifact: jest.fn(),
}))
jest.mock('@/lib/ingest/serving/publish', () => ({
  getHistoryCursor: jest.fn(),
  publishHistoryRows: jest.fn(),
  publishProfile: (...args: unknown[]) => mockPublishProfile(...args),
}))
const mockRecordStagingRejects = jest.fn()
jest.mock('@/lib/ingest/staging/rejects', () => ({
  recordStagingRejects: (...args: unknown[]) => mockRecordStagingRejects(...args),
}))
jest.mock('@/lib/ingest/field-inventory', () => ({
  recordFieldInventory: jest.fn(async () => undefined),
}))
jest.mock('@/lib/ingest/profile-capture/contract', () => ({
  ...jest.requireActual('@/lib/ingest/profile-capture/contract'),
  getProfileCaptureContract: (...args: unknown[]) => mockContract(...args),
  getProfileCaptureContractByName: (...args: unknown[]) => mockContractByName(...args),
}))
jest.mock('../../queues', () => ({
  getRegionQueue: jest.fn(() => ({ add: jest.fn() })),
  INGEST_JOB: { TIER_B: 'tier-b' },
}))

import { processTierB as processTierBInRegion } from '../tier-b-profiles'
import { UpstreamGoneError } from '@/lib/ingest/fetch/capture'
import { createConsumedRegionContext } from '../../consumed-region-context'

const processTierB = (job: Parameters<typeof processTierBInRegion>[0]) =>
  processTierBInRegion(job, createConsumedRegionContext('local', 'local'))

const src = {
  id: 7,
  slug: 'alpha_futures',
  adapter_slug: 'alpha',
  status: 'active',
  currency: 'USDT',
  tf_label_map: {},
  meta: {},
  timeframes_native: [90],
  timeframes_derived: [],
  deep_profile_topn: 300,
  cadence_tier_b_seconds: 21_600,
  fetch_region: 'local',
  serving_mode: 'serving',
} as SourceRow & { cadence_tier_b_seconds: number }
const job = { data: { sourceSlug: 'alpha_futures' } } as Job<TierJobData>

const CONTRACT: ProfileCaptureContract = {
  document: PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  captureContract: 'alpha_futures-profile-capture@1',
  sourceSlug: 'alpha_futures',
  timeframes: [90],
  endpoints: [
    {
      id: 'detail',
      origin: 'https://api.alpha.example',
      pathname: '/v1/detail',
      queryAllowlist: ['uid', 'range'],
      required: true,
    },
  ],
  metrics: {
    mdd: { endpoint: 'detail', path: ['data', 'mdd'], transform: 'abs_fraction_to_percent' },
    win_rate: { endpoint: 'detail', path: ['data', 'win'], transform: 'identity' },
  },
}

/** A second kind of alpha_futures account, read through another endpoint. */
const KIND_CONTRACT: ProfileCaptureContract = {
  ...CONTRACT,
  captureContract: 'alpha_futures_kind-profile-capture@1',
  endpoints: [{ ...CONTRACT.endpoints[0], id: 'kind_detail', pathname: '/v1/kind/detail' }],
  metrics: {
    mdd: { endpoint: 'kind_detail', path: ['data', 'mdd'], transform: 'abs_fraction_to_percent' },
  },
}

function block(timeframe: 7 | 90, mdd: number | null): ParsedStats {
  return {
    timeframe,
    asOf: '2026-07-15T12:00:00.000Z',
    roi: 10,
    pnl: 100,
    sharpe: null,
    mdd,
    winRate: 55,
    winPositions: null,
    totalPositions: null,
    copierPnl: null,
    copierCount: null,
    aum: null,
    volume: null,
    profitShareRate: null,
    holdingDurationAvgHours: null,
    tradingPreferences: null,
    extras: {},
  }
}

function profileOf(stats: ParsedStats): ParsedProfile {
  return { stats: [stats], series: [], nickname: null, avatarUrlOrigin: null }
}

const sql = (call: unknown[]) => String(call[0])
const finishCalls = () =>
  mockDbQuery.mock.calls.filter((call) => sql(call).includes('finish_profile_acquisition_attempt'))
const startCalls = () =>
  mockDbQuery.mock.calls.filter((call) => sql(call).includes('start_profile_acquisition_attempt'))

describe('Tier-B attempt-bound profile evidence', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetSourceBySlug.mockResolvedValue(src)
    mockProfileTimeframes.mockReturnValue([90])
    mockContract.mockReturnValue(CONTRACT)
    mockContractByName.mockImplementation((slug: string, name: string) =>
      actualContractModule.getProfileCaptureContractByName(
        slug,
        name,
        new Map([CONTRACT, KIND_CONTRACT].map((contract) => [contract.captureContract, contract]))
      )
    )
    mockGetAdapter.mockReturnValue({
      capabilities: {
        profile: true,
        positionHistory: false,
        orders: false,
        transfers: false,
        copiers: false,
      },
      getProfile: mockGetProfile,
      getHistory: jest.fn(),
      parseProfile: mockParseProfile,
    })
    mockGetProfile.mockImplementation(async () => ({
      pages: [
        {
          pageIndex: 0,
          payload: { code: 0, data: { mdd: -0.2, win: 55 } },
          url: 'https://api.alpha.example/v1/detail?uid=T1&range=90&ts=1',
          fetchedAt: '2026-07-15T12:00:00.000Z',
        },
      ],
      fetchedAt: '2026-07-15T12:00:00.000Z',
    }))
    mockParseProfile.mockReturnValue(profileOf(block(90, 20)))
    mockOpenSession.mockResolvedValue({ close: jest.fn(async () => undefined) })
    mockWriteRawObject.mockResolvedValue({
      id: 5_001,
      storagePath: 'x',
      contentHash: 'a'.repeat(64),
    })
    mockPublishProfile.mockResolvedValue(undefined)
    mockGetLatestPassedNativeCohort.mockResolvedValue({
      traders: [{ id: 42, exchange_trader_id: 'T1', meta: null, headline_rois: {} }],
      nativeTimeframes: [90],
      foundTimeframes: [90],
      missingTimeframes: [],
    })
    mockDbQuery.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('start_profile_acquisition_attempt')) {
        return { rows: [{ attempt_seq: '77', recorded_started_at: new Date() }], rowCount: 1 }
      }
      if (text.includes('finish_profile_acquisition_attempt')) {
        return { rows: [{ terminal_state: values[2] }], rowCount: 1 }
      }
      return { rows: [], rowCount: 1 }
    })
  })

  it('records a complete attempt and stamps exactly the attested metrics', async () => {
    await processTierB(job)

    const [start] = startCalls()
    const attemptId = (start[1] as unknown[])[0]
    expect((start[1] as unknown[]).slice(1, 5)).toEqual([7, 42, 90, CONTRACT.captureContract])
    expect(mockWriteRawObject.mock.calls[0][0].meta).toEqual({
      profile_capture: { attempt_id: attemptId, capture_contract: CONTRACT.captureContract },
    })
    const [finish] = finishCalls()
    const [seq, id, state, reason, raw, run, manifest] = finish[1] as unknown[]
    expect([seq, id, state, reason, raw]).toEqual([77, attemptId, 'complete', null, 5_001])
    expect(run).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.parse(String(manifest)).metrics).toEqual({
      mdd: { endpoint: 'detail', path: ['data', 'mdd'], raw_value: -0.2, value: 20 },
      win_rate: { endpoint: 'detail', path: ['data', 'win'], raw_value: 55, value: 55 },
    })
    expect(mockPublishProfile).toHaveBeenCalledTimes(1)
    expect(mockPublishProfile.mock.calls[0][3]).toEqual({
      fullSeries: true,
      evidence: { attemptSeq: 77, timeframe: 90, metrics: ['mdd', 'win_rate'] },
    })
  })

  it("passes the window's board row to the adapter, and null without one", async () => {
    mockGetLatestPassedNativeCohort.mockResolvedValueOnce({
      traders: [
        {
          id: 42,
          exchange_trader_id: 'T1',
          meta: { portfolio_id: 'P-meta' },
          headline_rois: { '90': 1 },
          board_rows: { '90': { portfolioId: 'P-90' } },
        },
      ],
      nativeTimeframes: [90],
      foundTimeframes: [90],
      missingTimeframes: [],
    })
    await processTierB(job)
    expect(mockGetProfile.mock.calls[0][5]).toEqual({
      intent: 'scheduled_full',
      boardRow: { portfolioId: 'P-90' },
    })

    mockGetProfile.mockClear()
    await processTierB(job)
    expect(mockGetProfile.mock.calls[0][5]).toEqual({ intent: 'scheduled_full', boardRow: null })
  })

  it('counts and records a contracted drawdown above 100 % that staging stores NULL', async () => {
    // The source reports a 132.54 % drawdown: the capture is complete, the
    // block is published with mdd NULL, and only the win rate is attested.
    mockGetProfile.mockImplementation(async () => ({
      pages: [
        {
          pageIndex: 0,
          payload: { code: 0, data: { mdd: -1.3254, win: 55 } },
          url: 'https://api.alpha.example/v1/detail?uid=T1&range=90&ts=1',
          fetchedAt: '2026-07-15T12:00:00.000Z',
        },
      ],
      fetchedAt: '2026-07-15T12:00:00.000Z',
    }))
    mockParseProfile.mockReturnValue(profileOf(block(90, 132.54)))

    const result = await processTierB(job)

    expect(result).toMatchObject({ nulledMetrics: 1, rejects: 0, errors: 0, surfacesFetched: 1 })
    const [finish] = finishCalls()
    expect((finish[1] as unknown[])[2]).toBe('complete')
    expect(mockPublishProfile).toHaveBeenCalledTimes(1)
    expect(mockPublishProfile.mock.calls[0][2].stats[0].mdd).toBeNull()
    expect(mockPublishProfile.mock.calls[0][3].evidence).toEqual({
      attemptSeq: 77,
      timeframe: 90,
      metrics: ['win_rate'],
    })
    expect(mockRecordStagingRejects).toHaveBeenCalledTimes(1)
    expect(mockRecordStagingRejects).toHaveBeenCalledWith(7, 5_001, [
      {
        reason: 'metric_out_of_range:mdd',
        payload: {
          source_slug: 'alpha_futures',
          trader_id: 42,
          exchange_trader_id: 'T1',
          timeframe: 90,
          metric: 'mdd',
          source_value: 132.54,
          action: 'stored_null_not_attested',
        },
      },
    ])
  })

  it('still publishes when the out-of-range audit write fails', async () => {
    mockParseProfile.mockReturnValue(profileOf(block(90, 132.54)))
    mockGetProfile.mockImplementation(async () => ({
      pages: [
        {
          pageIndex: 0,
          payload: { code: 0, data: { mdd: -1.3254, win: 55 } },
          url: 'https://api.alpha.example/v1/detail?uid=T1&range=90&ts=1',
          fetchedAt: '2026-07-15T12:00:00.000Z',
        },
      ],
      fetchedAt: '2026-07-15T12:00:00.000Z',
    }))
    mockRecordStagingRejects.mockRejectedValueOnce(new Error('staging audit unavailable'))

    const result = await processTierB(job)

    expect(result).toMatchObject({ nulledMetrics: 1, errors: 0 })
    expect(mockPublishProfile).toHaveBeenCalledTimes(1)
  })

  it('counts an out-of-range metric the contract does not declare without a staging record', async () => {
    mockContract.mockReturnValue(null)
    mockParseProfile.mockReturnValue(profileOf(block(90, 132.54)))

    const result = await processTierB(job)

    expect(result).toMatchObject({ nulledMetrics: 1, errors: 0 })
    expect(mockRecordStagingRejects).not.toHaveBeenCalled()
    expect(mockPublishProfile.mock.calls[0][2].stats[0].mdd).toBeNull()
  })

  it('records a mismatch as processing_failed and publishes unattested', async () => {
    mockParseProfile.mockReturnValue(profileOf(block(90, 25)))

    await processTierB(job)

    const [finish] = finishCalls()
    expect((finish[1] as unknown[]).slice(2, 7)).toEqual([
      'processing_failed',
      'projection_mismatch',
      5_001,
      null,
      null,
    ])
    expect(mockPublishProfile.mock.calls[0][3]).toEqual({ fullSeries: true, evidence: null })
  })

  it('records an upstream failure as a typed terminal without RAW or publish', async () => {
    mockGetProfile.mockRejectedValue(
      new UpstreamGoneError(404, 'https://api.alpha.example/v1/detail')
    )

    await processTierB(job)

    const [finish] = finishCalls()
    expect((finish[1] as unknown[]).slice(2, 5)).toEqual(['upstream_failed', 'upstream_gone', null])
    expect(mockWriteRawObject).not.toHaveBeenCalled()
    expect(mockPublishProfile).not.toHaveBeenCalled()
  })

  it('publishes unattested when the database refuses to start the attempt', async () => {
    mockDbQuery.mockImplementation(async (text: string) => {
      if (text.includes('start_profile_acquisition_attempt')) {
        throw new Error('profile capture contract is not registered')
      }
      return { rows: [], rowCount: 1 }
    })

    await processTierB(job)

    expect(finishCalls()).toHaveLength(0)
    expect(mockWriteRawObject.mock.calls[0][0].meta).toBeUndefined()
    expect(mockPublishProfile.mock.calls[0][3]).toEqual({ fullSeries: true, evidence: null })
  })

  it('opens no attempt for a trader the adapter excludes from every contract (#1408)', async () => {
    const applies = jest.fn(() => null)
    mockGetAdapter.mockReturnValue({
      capabilities: {
        profile: true,
        positionHistory: false,
        orders: false,
        transfers: false,
        copiers: false,
      },
      getProfile: mockGetProfile,
      getHistory: jest.fn(),
      parseProfile: mockParseProfile,
      profileCaptureContractFor: applies,
    })
    mockGetLatestPassedNativeCohort.mockResolvedValueOnce({
      traders: [
        {
          id: 42,
          exchange_trader_id: 'T1',
          meta: { portfolio_id: 'P-meta' },
          headline_rois: { '90': 1 },
          board_rows: { '90': { type: 2, portfolioId: 'P-90' } },
        },
      ],
      nativeTimeframes: [90],
      foundTimeframes: [90],
      missingTimeframes: [],
    })
    await processTierB(job)

    expect(applies).toHaveBeenCalledWith(
      src,
      { portfolio_id: 'P-meta' },
      { type: 2, portfolioId: 'P-90' }
    )
    expect(startCalls()).toHaveLength(0)
    expect(finishCalls()).toHaveLength(0)
    expect(mockPublishProfile.mock.calls.map((call) => call[3])).toEqual([
      { fullSeries: true, evidence: null },
    ])
    // The adapter still receives the window's board row.
    expect(mockGetProfile.mock.calls[0][5]).toEqual({
      intent: 'scheduled_full',
      boardRow: { type: 2, portfolioId: 'P-90' },
    })
  })

  it("follows the contract the adapter names for the trader's account kind (#1584)", async () => {
    const contractFor = jest.fn(() => KIND_CONTRACT.captureContract)
    mockGetAdapter.mockReturnValue({
      capabilities: {
        profile: true,
        positionHistory: false,
        orders: false,
        transfers: false,
        copiers: false,
      },
      getProfile: mockGetProfile,
      getHistory: jest.fn(),
      parseProfile: mockParseProfile,
      profileCaptureContractFor: contractFor,
    })
    mockGetProfile.mockImplementationOnce(async () => ({
      pages: [
        {
          pageIndex: 0,
          payload: { code: 0, data: { mdd: -0.2, win: 55 } },
          url: 'https://api.alpha.example/v1/kind/detail?uid=T1&range=90',
          fetchedAt: '2026-07-15T12:00:00.000Z',
        },
      ],
      fetchedAt: '2026-07-15T12:00:00.000Z',
    }))
    await processTierB(job)

    expect(mockContractByName).toHaveBeenCalledWith('alpha_futures', KIND_CONTRACT.captureContract)
    const [start] = startCalls()
    expect((start[1] as unknown[]).slice(1, 5)).toEqual([7, 42, 90, KIND_CONTRACT.captureContract])
    const [finish] = finishCalls()
    const [, , state, , , , manifest] = finish[1] as unknown[]
    expect(state).toBe('complete')
    expect(JSON.parse(String(manifest)).capture_contract).toBe(KIND_CONTRACT.captureContract)
    expect(JSON.parse(String(manifest)).metrics).toEqual({
      mdd: { endpoint: 'kind_detail', path: ['data', 'mdd'], raw_value: -0.2, value: 20 },
    })
    expect(mockPublishProfile.mock.calls[0][3]).toEqual({
      fullSeries: true,
      evidence: { attemptSeq: 77, timeframe: 90, metrics: ['mdd'] },
    })
  })

  it('the primary contract named by the adapter is the source contract', async () => {
    mockGetAdapter.mockReturnValue({
      capabilities: {
        profile: true,
        positionHistory: false,
        orders: false,
        transfers: false,
        copiers: false,
      },
      getProfile: mockGetProfile,
      getHistory: jest.fn(),
      parseProfile: mockParseProfile,
      profileCaptureContractFor: () => CONTRACT.captureContract,
    })
    await processTierB(job)
    expect(mockContractByName).not.toHaveBeenCalled()
    expect((startCalls()[0][1] as unknown[])[4]).toBe(CONTRACT.captureContract)
  })

  it('refuses a contract name the registry does not hold for the source', async () => {
    mockGetAdapter.mockReturnValue({
      capabilities: {
        profile: true,
        positionHistory: false,
        orders: false,
        transfers: false,
        copiers: false,
      },
      getProfile: mockGetProfile,
      getHistory: jest.fn(),
      parseProfile: mockParseProfile,
      profileCaptureContractFor: () => 'beta_futures-profile-capture@1',
    })
    await expect(processTierB(job)).rejects.toThrow('is not a declared contract')
    expect(startCalls()).toHaveLength(0)
  })

  it('never opens an attempt for a source without a contract or an uncovered timeframe', async () => {
    mockProfileTimeframes.mockReturnValue([7])
    mockParseProfile.mockReturnValue(profileOf(block(7, 20)))
    await processTierB(job)
    mockContract.mockReturnValue(null)
    mockProfileTimeframes.mockReturnValue([90])
    mockParseProfile.mockReturnValue(profileOf(block(90, 20)))
    await processTierB(job)

    expect(startCalls()).toHaveLength(0)
    expect(mockPublishProfile.mock.calls.map((call) => call[3])).toEqual([
      { fullSeries: true, evidence: null },
      { fullSeries: true, evidence: null },
    ])
  })
})
