/**
 * Manifest V4 under a signed_boundary completeness block (#715): the two
 * segments of a board are the two partitions; each ends on its boundary
 * (cursor_exhausted) and is complete with its population unknown; the board's
 * population is verified only when the block holds over both segments. The
 * rows past each boundary and the rows merged into one per trader are
 * deduplicated, never rejected (the outcome's population CHECK).
 */

import {
  leaderboardExhaustionDeclarationSchema,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
} from '../acquisition-exhaustion'
import {
  LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
  buildLeaderboardAcquisitionManifestV3,
  buildLeaderboardAcquisitionManifestV4,
  parseLeaderboardAcquisitionManifestV4,
  type BuildLeaderboardAcquisitionManifestV4Input,
} from '../acquisition-manifest'
import { ledgerOutcomeStatesForManifest } from '../acquisition-attempts'
import {
  capturePartitionedNumericLeaderboard,
  type CapturePartitionedNumericLeaderboardPartition,
  type JsonResponse,
  type PartitionedNumericLeaderboardCapture,
} from '../fetch/capture'
import type { FetchSession, ReplayRequestTemplate } from '../fetch/types'

const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as unknown as FetchSession
const PAGE_SIZE = 3

const DECLARATION: LeaderboardExhaustionDeclaration = leaderboardExhaustionDeclarationSchema.parse({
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

/** [traderUid, portfolioId or null (type 1), ROI]: 7 above zero (u1 twice), 5 zero, 4 below. */
const BOARD: Array<[string, string | null, string]> = [
  ['u1', '101', '900.5'],
  ['u2', '102', '300'],
  ['u3', null, '120.25'],
  ['u1', '104', '80'],
  ['u5', '105', '12'],
  ['u6', null, '3.5'],
  ['u7', '107', '0.01'],
  ['z1', null, '0'],
  ['z2', null, '0'],
  ['z3', null, '0'],
  ['z4', '204', '0'],
  ['z5', null, '0'],
  ['n1', '301', '-0.5'],
  ['n2', null, '-4'],
  ['n3', '303', '-60'],
  ['n4', '304', '-99.9'],
]

function boardPage(board: typeof BOARD, sortFlag: number, pageNo: number) {
  const ordered = [...board].sort((a, b) =>
    sortFlag === 0 ? Number(b[2]) - Number(a[2]) : Number(a[2]) - Number(b[2])
  )
  const rows = ordered
    .slice((pageNo - 1) * PAGE_SIZE, pageNo * PAGE_SIZE)
    .map(([uid, pid, roi]) => ({
      traderUid: uid,
      ...(pid === null ? {} : { portfolioId: pid }),
      itemVoList: [{ showColumnCode: 'profit_rate', comparedValue: roi }],
    }))
  return { code: '200', data: { rows } }
}

function partition(sortFlag: 0 | 1): CapturePartitionedNumericLeaderboardPartition {
  return {
    partitionId: sortFlag === 0 ? 'roi_desc' : 'roi_asc',
    segment: sortFlag === 0 ? 1 : 2,
    buildRequest: (pageIndex) => ({
      url: 'https://board.example/traderView',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { pageNo: pageIndex, pageSize: PAGE_SIZE, sortFlag },
    }),
    projectPublicRequest: (template) => ({
      url: template.url,
      method: template.method,
      body: template.body,
    }),
    pageBinding: { location: 'body', path: ['pageNo'] },
    extractMeta: (payload) => ({
      rowCount: (payload as { data: { rows: unknown[] } }).data.rows.length,
      reportedPopulation: null,
      reportedPageCount: null,
      reportedCurrentPage: null,
      reportedPageSize: null,
    }),
    pageSize: PAGE_SIZE,
  }
}

async function capture(
  rereadBoard: typeof BOARD = BOARD
): Promise<PartitionedNumericLeaderboardCapture> {
  let calls = 0
  return capturePartitionedNumericLeaderboard({
    session,
    fetcher: async (request: ReplayRequestTemplate): Promise<JsonResponse> => {
      calls += 1
      const body = request.body as { pageNo: number; sortFlag: number }
      // Requests 6-9 are the re-reads.
      return {
        status: 200,
        json: boardPage(calls > 5 ? rereadBoard : BOARD, body.sortFlag, body.pageNo),
      }
    },
    partitions: [partition(0), partition(1)],
    exhaustion: DECLARATION,
    transportRetryDelaysMs: [],
    now: () => '2026-11-30T10:00:30.000Z',
  })
}

/** The parser keeps one row per trader among the non-zero rows: 6 descending, 4 ascending. */
const KEPT = [6, 4]

function v4Input(
  read: PartitionedNumericLeaderboardCapture,
  overrides: Partial<BuildLeaderboardAcquisitionManifestV4Input> = {},
  kept: number[] = KEPT
): BuildLeaderboardAcquisitionManifestV4Input {
  const { expected_partition_ids: _ids, ...topology } = read.paginationTopology
  return {
    source: {
      id: 3,
      slug: 'bitget_futures',
      adapter_slug: 'bitget',
      configured_page_size: PAGE_SIZE,
      configured_pagination_kind: 'numeric',
      configured_partition_ids: ['roi_desc', 'roi_asc'],
    },
    surface: 'tier_a_leaderboard',
    timeframe: 30,
    started_at: '2026-11-30T10:00:00.000Z',
    completed_at: '2026-11-30T10:01:00.000Z',
    runner_git_sha: 'a'.repeat(40),
    observation_cycle_id: 'tier-a:bitget_futures:job-1:1',
    capture_evidence_state: 'verified',
    termination_reason: read.terminationReason,
    capture_config: read.captureConfig,
    source_pages: read.sourcePages.map((page) => ({
      raw_page: page.rawPage,
      source_row_count: page.sourceRowCount,
      request_sha256: page.requestSha256,
      http_status: page.httpStatus,
      pagination_position: page.paginationPosition,
      source_reports: page.sourceReports,
    })),
    parse_pages: read.parsePages,
    parser_transformation: read.parserTransformation,
    accepted_population: kept.reduce((sum, value) => sum + value, 0),
    rejected_row_count: 0,
    acquisition_attempt: {
      binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
      attempt_id: '00000000-0000-4000-8000-000000000715',
      attempt_seq: 715,
    },
    pagination_topology: {
      ...topology,
      partitions: topology.partitions.map((entry, index) => ({
        ...entry,
        accepted_population: kept[index],
      })),
    },
    ...(read.completeness ? { completeness: read.completeness } : {}),
    ...overrides,
  }
}

describe('manifest V4 with signed_boundary completeness', () => {
  it('verifies the non-zero board and records it as an exhausted outcome', async () => {
    const read = await capture()
    const { manifest } = buildLeaderboardAcquisitionManifestV4(v4Input(read))

    expect(manifest.termination_reason).toBe('cursor_exhausted')
    expect(manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })
    expect(
      manifest.pagination_topology.partitions.map((entry) => [
        entry.termination_reason,
        entry.observed_row_count,
        entry.accepted_population,
        entry.deduplicated_row_count,
        entry.assessment,
      ])
    ).toEqual([
      ['cursor_exhausted', 9, 6, 3, { acquisition_state: 'complete', population_state: 'unknown' }],
      ['cursor_exhausted', 6, 4, 2, { acquisition_state: 'complete', population_state: 'unknown' }],
    ])
    // 15 observed = 10 accepted + 0 rejected + 5 deduplicated (4 zero rows + 1 merged).
    expect(manifest.population).toMatchObject({
      observed_row_count: 15,
      accepted_population: 10,
      rejected_row_count: 0,
      deduplicated_row_count: 5,
    })
    expect(parseLeaderboardAcquisitionManifestV4(JSON.parse(JSON.stringify(manifest)))).toEqual(
      manifest
    )

    // The ledger keeps the truthful population-unknown outcome; the proof is
    // recorded beside it (arena.record_leaderboard_exhaustion_evidence).
    expect(ledgerOutcomeStatesForManifest(manifest)).toEqual({
      terminalState: 'unknown',
      acquisitionState: 'complete',
      populationState: 'unknown',
      reasonCode: 'population_unknown',
      exhaustionVerified: true,
    })
  })

  it('leaves the population unknown when the board moved before the re-read', async () => {
    const read = await capture(BOARD.filter(([uid]) => uid !== 'u7'))
    const { manifest } = buildLeaderboardAcquisitionManifestV4(v4Input(read))
    expect(manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'unknown',
    })
    expect(ledgerOutcomeStatesForManifest(manifest).exhaustionVerified).toBe(false)
  })

  it('leaves the population unknown when the accepted rows are not one per trader', async () => {
    const read = await capture()
    // Both u1 portfolios kept: 11 accepted, 4 deduplicated, but 10 identities.
    const { manifest } = buildLeaderboardAcquisitionManifestV4(v4Input(read, {}, [7, 4]))
    expect(manifest.population.deduplicated_row_count).toBe(4)
    expect(manifest.assessment.population_state).toBe('unknown')
  })

  it('refuses a block that does not bind every source page', async () => {
    const read = await capture()
    const shortened = v4Input(read)
    // Drop segment 2's boundary page from the block only.
    const completeness = shortened.completeness as LeaderboardExhaustionCompleteness
    expect(() =>
      buildLeaderboardAcquisitionManifestV4({
        ...shortened,
        completeness: { ...completeness, pages: completeness.pages.slice(0, -1) },
      })
    ).toThrow('completeness pages must bind every source page')
  })

  it('names partition accepted rows exactly under the completeness block', async () => {
    const read = await capture()
    expect(() =>
      buildLeaderboardAcquisitionManifestV4(v4Input(read, { accepted_population: 9 }))
    ).toThrow('sum to the accepted population')
    const input = v4Input(read)
    const { completeness: _block, ...withoutBlock } = input
    // Without the block the board must accept every row, and name no partition count.
    expect(() => buildLeaderboardAcquisitionManifestV4(withoutBlock)).toThrow(
      'requires zero rejected and deduplicated source rows'
    )
    expect(() =>
      buildLeaderboardAcquisitionManifestV4({
        ...withoutBlock,
        accepted_population: 15,
        pagination_topology: {
          ...withoutBlock.pagination_topology,
          partitions: withoutBlock.pagination_topology.partitions.map((entry, index) => ({
            ...entry,
            accepted_population: [9, 6][index],
          })),
        },
      })
    ).toThrow('named exactly under signed_boundary completeness')
  })

  it('judges cursor_exhausted partitions without a block as no natural end', async () => {
    const read = await capture()
    const input = v4Input(read)
    const { completeness: _block, ...withoutBlock } = input
    const { manifest } = buildLeaderboardAcquisitionManifestV4({
      ...withoutBlock,
      accepted_population: 15,
      pagination_topology: {
        ...withoutBlock.pagination_topology,
        partitions: withoutBlock.pagination_topology.partitions.map(
          ({ accepted_population: _named, ...entry }) => entry
        ),
      },
    })
    expect(manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
    expect(
      manifest.pagination_topology.partitions.map((entry) => entry.assessment.acquisition_state)
    ).toEqual(['unknown', 'unknown'])
  })

  it('refuses a signed_boundary block on a single page sequence (V3)', async () => {
    const read = await capture()
    const completeness = read.completeness!
    expect(() =>
      buildLeaderboardAcquisitionManifestV3({
        source: {
          id: 3,
          slug: 'bitget_futures',
          adapter_slug: 'bitget',
          configured_page_size: PAGE_SIZE,
          configured_pagination_kind: 'numeric',
        },
        surface: 'tier_a_leaderboard',
        timeframe: 30,
        started_at: '2026-11-30T10:00:00.000Z',
        completed_at: '2026-11-30T10:01:00.000Z',
        runner_git_sha: 'a'.repeat(40),
        observation_cycle_id: null,
        capture_evidence_state: 'verified',
        termination_reason: 'cursor_exhausted',
        capture_config: { caller_page_cap: null, safety_page_cap: 10 },
        source_pages: read.sourcePages.map((page, index) => ({
          raw_page: { ...page.rawPage, pageIndex: index + 1 },
          source_row_count: page.sourceRowCount,
          request_sha256: page.requestSha256,
          http_status: page.httpStatus,
          pagination_position: { kind: 'page_index', request_page_index: index + 1 },
          source_reports: page.sourceReports,
        })),
        parse_pages: read.sourcePages.map((page, index) => ({
          ...page.rawPage,
          pageIndex: index + 1,
        })),
        parser_transformation: {
          kind: 'identity_projection',
          source_page_ordinals: read.sourcePages.map((_, index) => index + 1),
        },
        accepted_population: 10,
        rejected_row_count: 0,
        acquisition_attempt: {
          binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
          attempt_id: '00000000-0000-4000-8000-000000000716',
          attempt_seq: 716,
        },
        completeness,
      })
    ).toThrow('signed_boundary completeness is recorded exactly on a partitioned manifest')
  })
})
