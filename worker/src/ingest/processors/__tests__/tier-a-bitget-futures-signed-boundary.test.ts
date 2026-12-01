/**
 * bitget_futures (#715) through the Tier-A path: the adapter reads the board
 * in two ROI-sorted segments (V4 partitions roi_desc / roi_asc), the parser
 * keeps the rows of each segment's sign, the processor ranks segment 1 in
 * board order and segment 2 in reverse after it (the rows past the
 * boundaries take no rank), the staging dedupe keeps one portfolio per trader,
 * and the V4 manifest proves the non-zero board complete.
 *
 * The boards are built in the shape of the public probe of 2026-11-30 (pages
 * of 30; profit_rate a decimal string; one ROI = 0 tie past the positive rows
 * descending and past the negative rows ascending; type 2 rows with a
 * portfolioId, type 1 rows without; a few traders leading two portfolios;
 * maxShowSizes 9,433 on every page). Rows come from the sanitized UTA
 * fixture; no probe response is committed.
 */

import { readFileSync } from 'fs'
import { join } from 'path'

import { exhaustionCompletenessHolds } from '@/lib/ingest/acquisition-exhaustion'
import {
  LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT,
} from '@/lib/ingest/acquisition-manifest'
import {
  ledgerOutcomeStatesForManifest,
  projectLeaderboardManifestV4Outcome,
  type ClaimedLeaderboardAcquisitionAttempt,
} from '@/lib/ingest/acquisition-attempts'
import {
  BITGET_FUTURES_LEADERBOARD_EXHAUSTION,
  bitgetAdapter,
} from '@/lib/ingest/adapters/bitget/index'
import type { ParseCtx, RankingTimeframe, SourceRow } from '@/lib/ingest/core/types'
import {
  isPartitionedNumericLeaderboardCapture,
  type PartitionedNumericLeaderboardCapture,
} from '@/lib/ingest/fetch/capture'
import type { FetchSession, ReplayRequestTemplate } from '@/lib/ingest/fetch/types'
import { validateLeaderboardRows } from '@/lib/ingest/staging/validate'

import {
  buildAttemptBoundCaptureManifest,
  capturedPageRankAnchors,
  parseLeaderboardRows,
} from '../tier-a-leaderboard'

type Row = Record<string, unknown>
type Payload = Record<string, unknown>

const FIXTURE = JSON.parse(
  readFileSync(
    join(
      __dirname,
      '../../../../../lib/ingest/adapters/bitget/__tests__/fixtures/uta-board-futures-7d-p1.json'
    ),
    'utf8'
  )
) as Payload
const TEMPLATE_ROWS = (FIXTURE.data as Payload).rows as Row[]
const TYPE_2 = TEMPLATE_ROWS.find((row) => row.type === 2)!
const TYPE_1 = TEMPLATE_ROWS.find((row) => row.type === 1)!

interface Trader {
  uid: string
  /** null: a type 1 row (no portfolioId). */
  portfolio: string | null
  roi: string
}

function boardRow(trader: Trader): Row {
  const template = trader.portfolio === null ? TYPE_1 : TYPE_2
  const row: Row = {
    ...JSON.parse(JSON.stringify(template)),
    traderUid: trader.uid,
    itemVoList: (template.itemVoList as Row[]).map((column) =>
      column.showColumnCode === 'profit_rate' ? { ...column, comparedValue: trader.roi } : column
    ),
  }
  if (trader.portfolio === null) delete row.portfolioId
  else row.portfolioId = trader.portfolio
  return row
}

/**
 * A board of `positive` rows above zero, `zero` rows at zero and `negative`
 * rows below; `twoPortfolios` traders lead a second (type 2) portfolio among
 * the positive rows. Every fifth trader is type 1.
 */
function makeBoard(
  positive: number,
  negative: number,
  zero: number,
  twoPortfolios: number
): Trader[] {
  const traders: Trader[] = []
  const id = (n: number) => `bf${n.toString(16).padStart(18, '0')}`
  let n = 0
  const push = (roi: string, uid?: string) => {
    n += 1
    const type1 = n % 5 === 0 && uid === undefined
    traders.push({
      uid: uid ?? id(n),
      portfolio: type1 ? null : String(1_470_000_000_000_000_000n + BigInt(n)),
      roi,
    })
  }
  for (let i = 0; i < positive; i += 1) {
    // The last `twoPortfolios` positive rows are second portfolios of the first traders.
    const second = i >= positive - twoPortfolios
    push(
      ((positive - i) * 3.17).toFixed(2),
      second ? traders[i - (positive - twoPortfolios)]!.uid : undefined
    )
  }
  for (let i = 0; i < zero; i += 1) push('0')
  for (let i = 0; i < negative; i += 1) push((-(i + 1) * 0.73).toFixed(2))
  return traders
}

/** The board as served: sortFlag 0 ROI descending, 1 ascending; the zero tie in board order. */
function served(board: Trader[], sortFlag: number, moved = false): Trader[] {
  const sorted = [...board].sort((a, b) =>
    sortFlag === 0 ? Number(b.roi) - Number(a.roi) : Number(a.roi) - Number(b.roi)
  )
  // The zero tie is not in a stable order: reverse it between reads.
  if (moved) {
    const zeros = sorted.filter((trader) => Number(trader.roi) === 0).reverse()
    let next = 0
    return sorted.map((trader) => (Number(trader.roi) === 0 ? zeros[next++]! : trader))
  }
  return sorted
}

function sourceRow(pageSize: number): SourceRow {
  return {
    id: 3,
    slug: 'bitget_futures',
    exchange_id: 3,
    product_type: 'futures',
    trader_kind_scope: 'human',
    adapter_slug: 'bitget',
    leaderboard_url: 'https://www.bitget.com/zh-CN/copy-trading/futures',
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: null,
    deep_profile_topn: 0,
    positions_topn: 0,
    profile_cache_ttl: '6 hours',
    copier_table_depth: 'none',
    currency: 'USDT',
    page_size: pageSize,
    pagination_kind: 'numeric',
    cadence_tier_a: '4 hours',
    cadence_tier_b: '12 hours',
    cadence_tier_d: '1 hour',
    fetch_region: 'local',
    rate_budget_ms: 0,
    phase: 0,
    serving_mode: 'serving',
    status: 'active',
    meta: { boardKey: 'futures' },
  } as SourceRow
}

let clock = 0

/** In-page fetch session serving the board; `rereadMoved` reverses the zero tie on re-reads. */
function fakeSession(board: Trader[], pageSize: number, options: { rereadMoved?: boolean } = {}) {
  const requests: ReplayRequestTemplate[] = []
  const pageHandle = { goto: async () => undefined, waitForLoadState: async () => undefined }
  const pagesRead = { 0: 0, 1: 0 } as Record<number, number>
  const session = {
    sourceSlug: 'bitget_futures',
    page: async () => pageHandle,
    pageFetch: async (request: ReplayRequestTemplate) => {
      requests.push(request)
      const body = request.body as { pageNo: number; sortFlag: number; pageSize: number }
      // A page number not above the last one read in this direction is a re-read.
      const reread = body.pageNo <= pagesRead[body.sortFlag]!
      pagesRead[body.sortFlag] = Math.max(pagesRead[body.sortFlag]!, body.pageNo)
      const rows = served(board, body.sortFlag, reread && options.rereadMoved === true)
        .slice((body.pageNo - 1) * pageSize, body.pageNo * pageSize)
        .map(boardRow)
      clock += 1_000
      return {
        status: 200,
        json: {
          code: '200',
          msg: 'success',
          requestTime: clock,
          data: {
            containActModel: false,
            data: [],
            maxShowSizes: 9433,
            nextFlag: true,
            rows,
            totals: rows.length,
          },
        },
      }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  return { session, requests }
}

function attempt(
  startedAt: string,
  timeframe: RankingTimeframe
): ClaimedLeaderboardAcquisitionAttempt {
  return {
    attemptId: '00000000-0000-4000-8000-000000000715',
    attemptSeq: 715,
    sourceId: 3,
    sourceSlug: 'bitget_futures',
    adapterSlug: 'bitget',
    timeframe,
    observationCycleId: 'tier-a:bitget_futures:job-715:1',
    queueJobId: 'job-715',
    queueAttempt: 0,
    captureContract: LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT,
    attemptBindingContract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
    runnerGitSha: 'a'.repeat(40),
    workerRegion: 'local',
    sourceStatus: 'active',
    sourceServingMode: 'serving',
    sourceCurrency: 'USDT',
    sourceFetchRegion: 'local',
    recordedStartedAt: startedAt,
    executionClaimId: '00000000-0000-4000-8000-000000000716',
    executionGenerationSeq: 1,
  } as ClaimedLeaderboardAcquisitionAttempt
}

/** The Tier-A path for one window: capture, anchor, parse, dedupe, manifest. */
async function tierA(
  board: Trader[],
  pageSize: number,
  options: { rereadMoved?: boolean } = {},
  timeframe: RankingTimeframe = 30
) {
  const src = sourceRow(pageSize)
  const { session, requests } = fakeSession(board, pageSize, options)
  const startedAt = new Date(Date.now() - 1_000).toISOString()
  const result = await bitgetAdapter.captureLeaderboard!(session, src, timeframe)
  const completedAt = new Date(Date.now() + 1_000).toISOString()
  if (!isPartitionedNumericLeaderboardCapture(result)) throw new Error('expected a V4 capture')
  const capture = result as PartitionedNumericLeaderboardCapture
  const ctx: ParseCtx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: '2026-11-30T10:00:00.000Z',
    meta: src.meta,
  }
  const rows = parseLeaderboardRows({
    adapter: bitgetAdapter,
    pages: capture.parsePages,
    ctx,
    pageSize,
    captureRankAnchors: capturedPageRankAnchors(capture, pageSize),
  })
  const validated = validateLeaderboardRows(rows, [], {
    annotateIdentityMerge: bitgetAdapter.leaderboardIdentityMerge!(src) ?? undefined,
  })
  const built = buildAttemptBoundCaptureManifest({
    src,
    timeframe,
    startedAt,
    completedAt,
    runnerGitSha: 'a'.repeat(40),
    cycleId: 'tier-a:bitget_futures:job-715:1',
    capture,
    capturedFailure: false,
    acceptedPopulation: validated.valid.length,
    rejectedRowCount: validated.rejects.length,
    acceptedRanks: validated.valid.map((row) => row.rank),
    attempt: attempt(startedAt, timeframe),
    configuredPartitionIds: bitgetAdapter.leaderboardPartitionIds!(src, timeframe),
  })
  if (built.kind !== 'v4') throw new Error('expected a V4 manifest')
  const projection = projectLeaderboardManifestV4Outcome(attempt(startedAt, timeframe), built.built)
  return {
    projection,
    capture,
    rows,
    validated,
    manifest: built.built.manifest,
    built: built.built,
    requests,
  }
}

describe('bitget_futures signed_boundary board (#715)', () => {
  it('declares the non-zero ROI board: profit_rate, portfolioId or traderUid, one row per trader', () => {
    expect(BITGET_FUTURES_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'rows'],
      row_key_path: ['portfolioId'],
      row_key_fallback_path: ['traderUid'],
      end_signal: {
        kind: 'signed_boundary',
        value_column: {
          list_path: ['itemVoList'],
          match_path: ['showColumnCode'],
          match_value: 'profit_rate',
          value_path: ['comparedValue'],
        },
      },
      board_version: { kind: 'segment_reread' },
      max_duplicate_rows: 0,
      identity_merge: { kind: 'best_rank', identity_path: ['traderUid'] },
    })
    const src = sourceRow(30)
    expect(bitgetAdapter.leaderboardAcquisitionContractFor!(src)).toBe(
      LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
    )
    expect(bitgetAdapter.leaderboardPartitionIds!(src, 30)).toEqual(['roi_desc', 'roi_asc'])
    expect(
      bitgetAdapter.leaderboardAcquisitionContractFor!({ ...src, slug: 'bitget_spot' })
    ).not.toBe(LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT)
  })

  it('proves the 30D board measured on 2026-11-30: 405 above zero, 701 below, 7 traders with two portfolios', async () => {
    const board = makeBoard(405, 701, 2_000, 7)
    const { capture, rows, validated, manifest, projection, requests } = await tierA(board, 30)

    // Descending 14 pages (13 full + 15 above zero), ascending 24 (23 full + 11 below zero),
    // then the first and boundary page of each again.
    expect(requests).toHaveLength(14 + 24 + 4)
    expect(requests.every((request) => (request.body as { sortRule: number }).sortRule === 2)).toBe(
      true
    )
    expect(capture.terminationReason).toBe('cursor_exhausted')
    expect(capture.completeness!.scope).toEqual({ in_scope_rows: 1_106, excluded_rows: 34 })

    // Ranks: 1..405 descending, then 406..1,106 with the ROI still falling.
    expect(rows).toHaveLength(1_106)
    const byRank = [...rows].sort((a, b) => a.rank - b.rank)
    expect(byRank.map((row) => row.rank)).toEqual(Array.from({ length: 1_106 }, (_, i) => i + 1))
    for (let i = 1; i < byRank.length; i += 1) {
      expect(byRank[i]!.headlineRoi!).toBeLessThan(byRank[i - 1]!.headlineRoi!)
    }
    expect(byRank[404]!.headlineRoi).toBeGreaterThan(0)
    expect(byRank[405]!.headlineRoi).toBeLessThan(0)
    expect(byRank.at(-1)!.headlineRoi).toBe(-511.73) // the most negative of 701
    expect(rows.some((row) => row.headlineRoi === 0)).toBe(false)

    // One row per trader: the 7 second portfolios merge into their traders' better rows.
    expect(validated.valid).toHaveLength(1_099)
    expect(validated.rejects).toHaveLength(0)
    const merged = validated.valid.filter(
      (row) => (row.headlineExtras as Row | undefined)?.merged_portfolio_count === 1
    )
    expect(merged).toHaveLength(7)

    // 1,140 rows read = 1,099 accepted + 0 rejected + 41 deduplicated (34 zero + 7 merged).
    expect(manifest.population).toMatchObject({
      observed_row_count: 1_140,
      accepted_population: 1_099,
      rejected_row_count: 0,
      deduplicated_row_count: 41,
    })
    expect(
      manifest.pagination_topology.partitions.map((partition) => [
        partition.partition_id,
        partition.termination_reason,
        partition.accepted_population,
        partition.deduplicated_row_count,
      ])
    ).toEqual([
      ['roi_desc', 'cursor_exhausted', 398, 22],
      ['roi_asc', 'cursor_exhausted', 701, 19],
    ])
    expect(manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })
    expect(ledgerOutcomeStatesForManifest(manifest)).toMatchObject({
      terminalState: 'unknown',
      reasonCode: 'population_unknown',
      exhaustionVerified: true,
    })
    // The ledger outcome the worker records (and the DB re-checks).
    expect(projection).toMatchObject({
      terminalState: 'unknown',
      populationState: 'unknown',
      terminationReason: 'cursor_exhausted',
      observedPopulation: 1_140,
      acceptedPopulation: 1_099,
      deduplicatedRowCount: 41,
      exhaustionVerified: true,
    })
  })

  it.each([
    ['7D', 491, 459, 7 as const],
    ['90D', 588, 1_044, 90 as const],
  ])('proves the %s board measured on 2026-11-30 (%i + %i)', async (_label, up, down, tf) => {
    const { manifest, validated } = await tierA(makeBoard(up, down, 1_500, 0), 30, {}, tf)
    expect(validated.valid).toHaveLength(up + down)
    expect(manifest.assessment.population_state).toBe('verified')
  })

  it('excludes a ROI = 0 row with a non-zero PnL with the zero tie', async () => {
    const board = makeBoard(12, 8, 40, 1)
    const zero = board.find((trader) => trader.roi === '0')!
    const { rows, manifest } = await tierA(board, 5)
    expect(rows.some((row) => row.exchangeTraderId === zero.uid)).toBe(false)
    expect(manifest.assessment.population_state).toBe('verified')
  })

  it('keeps the proof when only the zero tie moved past the boundary, refuses other in-scope rows on a re-read', async () => {
    // Fewer than a page of positives: the boundary page holds zeros, which move.
    const board = makeBoard(12, 8, 40, 0)
    const { manifest } = await tierA(board, 5, { rereadMoved: true })
    // The zero tie reordering past the boundary does not touch the in-scope rows.
    expect(manifest.assessment.population_state).toBe('verified')

    const shifted = makeBoard(12, 8, 40, 0)
    const src = sourceRow(5)
    const { session } = fakeSession(shifted, 5)
    const read = (await bitgetAdapter.captureLeaderboard!(
      session,
      src,
      30
    )) as PartitionedNumericLeaderboardCapture
    // A re-read answering other in-scope rows refuses the proof.
    const completeness = read.completeness!
    const rereads = (completeness.board_version as { rereads: Array<Record<string, unknown>> })
      .rereads
    const edited = {
      ...completeness,
      board_version: {
        kind: 'segment_reread' as const,
        rereads: rereads.map((reread, index) =>
          index === 1 ? { ...reread, in_scope_keys_sha256: 'f'.repeat(64) } : reread
        ),
      },
    }
    const observed = read.sourcePages.reduce((sum, page) => sum + page.sourceRowCount, 0)
    expect(
      exhaustionCompletenessHolds(edited as typeof completeness, {
        termination_reason: 'cursor_exhausted',
        configured_page_size: 5,
        population_report_state: 'unknown',
        source_pages: read.sourcePages.map((page, index) => ({
          ordinal: index + 1,
          request_sha256: page.requestSha256,
          payload_sha256: completeness.pages[index]!.response_sha256,
          source_row_count: page.sourceRowCount,
        })),
        observed_row_count: observed,
        accepted_population: 20,
        rejected_row_count: 0,
        deduplicated_row_count: observed - 20,
      })
    ).toBe(false)
  })

  it('never proves a board without zero rows: segment 1 ends without a boundary', async () => {
    const { manifest } = await tierA(makeBoard(12, 0, 0, 0), 5)
    expect(manifest.assessment.population_state).not.toBe('verified')
  })

  it('reports no population: maxShowSizes is not the board population', async () => {
    const { manifest } = await tierA(makeBoard(12, 8, 40, 0), 5)
    expect(manifest.population.reports.population).toEqual({ state: 'unknown', value: null })
  })
})
