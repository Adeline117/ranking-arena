/**
 * signed_boundary capture (#715): a board read in two segments over one
 * signed value column, segment 1 descending and segment 2 ascending, each to
 * the first page holding a row out of its scope. The synthetic board has the
 * bitget_futures shape: type 2 rows key by portfolioId, type 1 rows have none
 * and key by traderUid; the ROI is the profit_rate column of itemVoList; a
 * long run of zero-ROI rows sits between the two signs.
 */

import {
  SIGNED_BOUNDARY_TERMINATION_REASON,
  exhaustionCompletenessHolds,
  leaderboardExhaustionDeclarationSchema,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
  type LeaderboardExhaustionManifestFacts,
} from '../../acquisition-exhaustion'
import { strictCanonicalSha256 } from '../../strict-canonical-json'
import {
  LeaderboardCaptureUpstreamError,
  captureNumericLeaderboard,
  capturePartitionedNumericLeaderboard,
  type CapturePartitionedNumericLeaderboardPartition,
  type JsonResponse,
  type PartitionedNumericLeaderboardCapture,
} from '../capture'
import type { FetchSession, ReplayRequestTemplate } from '../types'

const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as unknown as FetchSession
const PAGE_SIZE = 3
const URL = 'https://board.example/traderView'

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

interface BoardRow {
  uid: string
  /** Absent for a type 1 row. */
  portfolio?: string
  roi: string
}

function row(spec: BoardRow) {
  return {
    traderUid: spec.uid,
    type: spec.portfolio === undefined ? 1 : 2,
    ...(spec.portfolio === undefined ? {} : { portfolioId: spec.portfolio }),
    itemVoList: [
      { showColumnCode: 'profit_rate', comparedValue: spec.roi },
      { showColumnCode: 'total_income', comparedValue: '1.00' },
    ],
  }
}

/** Seven positive, five zero, four negative rows; trader u1 leads two portfolios. */
const BOARD: BoardRow[] = [
  { uid: 'u1', portfolio: '101', roi: '900.5' },
  { uid: 'u2', portfolio: '102', roi: '300' },
  { uid: 'u3', roi: '120.25' },
  { uid: 'u1', portfolio: '104', roi: '80' },
  { uid: 'u5', portfolio: '105', roi: '12' },
  { uid: 'u6', roi: '3.5' },
  { uid: 'u7', portfolio: '107', roi: '0.01' },
  { uid: 'z1', roi: '0' },
  { uid: 'z2', roi: '0.00' },
  { uid: 'z3', roi: '0' },
  { uid: 'z4', portfolio: '204', roi: '0' },
  { uid: 'z5', roi: '0' },
  { uid: 'n1', portfolio: '301', roi: '-0.5' },
  { uid: 'n2', roi: '-4' },
  { uid: 'n3', portfolio: '303', roi: '-60' },
  { uid: 'n4', portfolio: '304', roi: '-99.9' },
]

/** The board served by sortFlag (0 descending, 1 ascending); zeros tie in board order. */
function served(board: readonly BoardRow[], sortFlag: number): BoardRow[] {
  const ordered = [...board].sort((a, b) => Number(b.roi) - Number(a.roi))
  if (sortFlag === 0) return ordered
  const ascending = [...board].sort((a, b) => Number(a.roi) - Number(b.roi))
  return ascending
}

function pageOf(board: readonly BoardRow[], sortFlag: number, pageNo: number) {
  const rows = served(board, sortFlag).slice((pageNo - 1) * PAGE_SIZE, pageNo * PAGE_SIZE)
  return { code: '200', data: { rows: rows.map(row), nextFlag: rows.length === PAGE_SIZE } }
}

type Answer = (request: ReplayRequestTemplate) => Promise<JsonResponse> | JsonResponse

function boardFetcher(board: readonly BoardRow[], overrides: Map<number, Answer> = new Map()) {
  const requests: ReplayRequestTemplate[] = []
  const fetcher = async (request: ReplayRequestTemplate): Promise<JsonResponse> => {
    requests.push(request)
    const override = overrides.get(requests.length)
    if (override) return override(request)
    const body = request.body as { pageNo: number; sortFlag: number }
    return { status: 200, json: pageOf(board, body.sortFlag, body.pageNo) }
  }
  return { fetcher, requests }
}

function extractMeta(payload: unknown) {
  const data = (payload as { code: string; data: { rows: unknown[] } }).data
  if (!Array.isArray(data?.rows)) throw new TypeError('no rows')
  return {
    rowCount: data.rows.length,
    reportedPopulation: null,
    reportedPageCount: null,
    reportedCurrentPage: null,
    reportedPageSize: null,
  }
}

function partition(sortFlag: 0 | 1): CapturePartitionedNumericLeaderboardPartition {
  return {
    partitionId: sortFlag === 0 ? 'roi_desc' : 'roi_asc',
    segment: sortFlag === 0 ? 1 : 2,
    buildRequest: (pageIndex) => ({
      url: URL,
      method: 'POST',
      headers: { cookie: 'SECRET' },
      body: { pageNo: pageIndex, pageSize: PAGE_SIZE, sortFlag, dataCycle: 30 },
    }),
    projectPublicRequest: (template) => ({
      url: template.url,
      method: template.method,
      body: template.body,
    }),
    pageBinding: { location: 'body', path: ['pageNo'] },
    extractMeta,
    pageSize: PAGE_SIZE,
  }
}

const noRetry = { transportRetryDelaysMs: [] as number[], sleep: async () => {} }

async function captureBoard(
  board: readonly BoardRow[],
  overrides?: Map<number, Answer>
): Promise<{ capture: PartitionedNumericLeaderboardCapture; requests: ReplayRequestTemplate[] }> {
  const { fetcher, requests } = boardFetcher(board, overrides)
  const capture = await capturePartitionedNumericLeaderboard({
    session,
    fetcher,
    partitions: [partition(0), partition(1)],
    exhaustion: DECLARATION,
    ...noRetry,
  })
  return { capture, requests }
}

/**
 * The manifest facts of a capture: its source pages, and the outcome the
 * ingest would record (one row per trader accepted; the merged and excluded
 * rows deduplicated; none rejected).
 */
function facts(
  capture: PartitionedNumericLeaderboardCapture,
  overrides: Partial<LeaderboardExhaustionManifestFacts> = {}
): LeaderboardExhaustionManifestFacts {
  const completeness = capture.completeness!
  const observed = capture.sourcePages.reduce((sum, page) => sum + page.sourceRowCount, 0)
  const accepted = completeness.identity_merge!.identities
  return {
    termination_reason: capture.terminationReason,
    configured_page_size: PAGE_SIZE,
    population_report_state: 'unknown',
    source_pages: capture.sourcePages.map((page, index) => ({
      ordinal: index + 1,
      request_sha256: page.requestSha256,
      payload_sha256: strictCanonicalSha256(page.rawPage.payload),
      source_row_count: page.sourceRowCount,
    })),
    observed_row_count: observed,
    accepted_population: accepted,
    rejected_row_count: 0,
    deduplicated_row_count: observed - accepted,
    ...overrides,
  }
}

type SegmentedPage = Extract<LeaderboardExhaustionCompleteness['pages'][number], { segment: 1 | 2 }>

describe('signed_boundary segment capture', () => {
  it('reads one segment to the page holding its boundary', async () => {
    const { fetcher, requests } = boardFetcher(BOARD)
    const capture = await captureNumericLeaderboard({
      session,
      fetcher,
      ...partition(0),
      exhaustion: DECLARATION,
      segment: 1,
      ...noRetry,
    })

    // 7 positive rows: pages 1-2 full and in scope, page 3 holds u7 then zeros.
    expect(requests).toHaveLength(3)
    expect(capture.terminationReason).toBe(SIGNED_BOUNDARY_TERMINATION_REASON)
    expect(capture.completeness).toBeUndefined()
    const pages = capture.signedBoundarySegment!.pages
    expect(capture.signedBoundarySegment!.segment).toBe(1)
    expect(
      pages.map((page) => [page.row_count, page.in_scope_rows, page.leading_in_scope_rows])
    ).toEqual([
      [3, 3, 3],
      [3, 3, 3],
      [3, 1, 1],
    ])
    expect(pages.every((page) => page.order_breaks === 0)).toBe(true)
    // Type 2 rows key by portfolioId, type 1 rows by traderUid, apart.
    expect(pages[0].in_scope_keys).toEqual(['portfolioId:101', 'portfolioId:102', 'traderUid:u3'])
    expect(pages[0].in_scope_identities).toEqual(['u1', 'u2', 'u3'])
    expect(pages[0].in_scope_keys_sha256).toBe(strictCanonicalSha256(pages[0].in_scope_keys))
    expect(pages[2].in_scope_keys).toEqual(['portfolioId:107'])
    expect(capture.parsePages).toHaveLength(3)
  })

  it('reads the ascending segment by its own sign', async () => {
    const { fetcher } = boardFetcher(BOARD)
    const capture = await captureNumericLeaderboard({
      session,
      fetcher,
      ...partition(1),
      exhaustion: DECLARATION,
      segment: 2,
      ...noRetry,
    })
    expect(capture.terminationReason).toBe('cursor_exhausted')
    const pages = capture.signedBoundarySegment!.pages
    expect(pages.map((page) => page.in_scope_keys)).toEqual([
      ['portfolioId:304', 'portfolioId:303', 'traderUid:n2'],
      ['portfolioId:301'],
    ])
    expect(pages[1].leading_in_scope_rows).toBe(1)
  })

  it('counts a row out of the segment order as an order break', async () => {
    const overrides = new Map<number, Answer>([
      [
        2,
        () => ({
          status: 200,
          // Page 2 starts above page 1's last value.
          json: {
            code: '200',
            data: { rows: [row({ uid: 'x', roi: '500' }), row({ uid: 'y', roi: '0' })] },
          },
        }),
      ],
    ])
    const { fetcher } = boardFetcher(BOARD, overrides)
    const capture = await captureNumericLeaderboard({
      session,
      fetcher,
      ...partition(0),
      exhaustion: DECLARATION,
      segment: 1,
      ...noRetry,
    })
    expect(capture.signedBoundarySegment!.pages[1].order_breaks).toBe(1)
    expect(capture.terminationReason).toBe('cursor_exhausted')
  })

  it('ends a segment that never leaves its scope on its short page, without a boundary', async () => {
    const positives = BOARD.filter((entry) => Number(entry.roi) > 0)
    const { fetcher } = boardFetcher(positives)
    const capture = await captureNumericLeaderboard({
      session,
      fetcher,
      ...partition(0),
      exhaustion: DECLARATION,
      segment: 1,
      ...noRetry,
    })
    expect(capture.terminationReason).toBe('short_page')
    expect(capture.signedBoundarySegment!.pages.at(-1)!.leading_in_scope_rows).toBe(1)
  })

  it('fails a page whose row has no profit_rate column or a value that is not a decimal', async () => {
    for (const broken of [
      { traderUid: 'u', itemVoList: [] },
      {
        traderUid: 'u',
        itemVoList: [{ showColumnCode: 'profit_rate', comparedValue: '1e3' }],
      },
      {
        traderUid: 'u',
        itemVoList: [
          { showColumnCode: 'profit_rate', comparedValue: '1' },
          { showColumnCode: 'profit_rate', comparedValue: '2' },
        ],
      },
      { itemVoList: [{ showColumnCode: 'profit_rate', comparedValue: '1' }] },
    ]) {
      const overrides = new Map<number, Answer>([
        [1, () => ({ status: 200, json: { code: '200', data: { rows: [broken] } } })],
      ])
      const { fetcher } = boardFetcher(BOARD, overrides)
      const failed = await captureNumericLeaderboard({
        session,
        fetcher,
        ...partition(0),
        exhaustion: DECLARATION,
        segment: 1,
        ...noRetry,
      }).catch((error: unknown) => error)
      expect(failed).toBeInstanceOf(LeaderboardCaptureUpstreamError)
      const capture = (failed as LeaderboardCaptureUpstreamError).capture
      expect(capture.terminationReason).toBe('upstream_error')
      expect('signedBoundarySegment' in capture).toBe(false)
    }
  })

  it('reads a segment only under a signed_boundary declaration, and that declaration only by segment', async () => {
    const { fetcher } = boardFetcher(BOARD)
    await expect(
      captureNumericLeaderboard({
        session,
        fetcher,
        ...partition(0),
        segment: undefined,
        exhaustion: DECLARATION,
      })
    ).rejects.toThrow('signed_boundary is not captured as one page sequence')
    await expect(
      captureNumericLeaderboard({ session, fetcher, ...partition(0), segment: 1 })
    ).rejects.toThrow('a segment is read only under a signed_boundary declaration')
  })
})

describe('signed_boundary partitioned capture', () => {
  it('reads both segments, re-reads first and boundary pages, and proves the non-zero board', async () => {
    const { capture, requests } = await captureBoard(BOARD)

    // Segment 1: 3 pages; segment 2: 2 pages; then 4 re-reads.
    expect(requests).toHaveLength(9)
    expect(
      requests.slice(5).map((request) => {
        const body = request.body as { sortFlag: number; pageNo: number }
        return [body.sortFlag, body.pageNo]
      })
    ).toEqual([
      [0, 1],
      [0, 3],
      [1, 1],
      [1, 2],
    ])
    expect(capture.terminationReason).toBe('cursor_exhausted')
    expect(
      capture.paginationTopology.partitions.map((entry) => [
        entry.partition_id,
        entry.termination_reason,
        entry.source_page_ordinals,
      ])
    ).toEqual([
      ['roi_desc', 'cursor_exhausted', [1, 2, 3]],
      ['roi_asc', 'cursor_exhausted', [4, 5]],
    ])

    const completeness = capture.completeness!
    const pages = completeness.pages as SegmentedPage[]
    expect(pages.map((page) => [page.ordinal, page.segment, page.segment_page_index])).toEqual([
      [1, 1, 1],
      [2, 1, 2],
      [3, 1, 3],
      [4, 2, 1],
      [5, 2, 2],
    ])
    // 15 rows read: 11 non-zero in scope (7 + 4), 4 zero rows past the boundaries.
    expect(completeness.scope).toEqual({ in_scope_rows: 11, excluded_rows: 4 })
    expect(completeness.row_keys).toEqual({ observed: 11, distinct: 11, duplicate: 0 })
    // u1 leads portfolios 101 and 104: ten traders, one merged row.
    expect(completeness.identity_merge).toEqual({ identities: 10, merged_rows: 1 })
    expect(completeness.board_version.kind).toBe('segment_reread')

    const holds = facts(capture)
    expect(holds.deduplicated_row_count).toBe(5) // 4 excluded + 1 merged
    expect(exhaustionCompletenessHolds(completeness, holds)).toBe(true)
    // The outcome's deduplicated rows must be exactly the excluded and merged rows.
    expect(
      exhaustionCompletenessHolds(completeness, facts(capture, { deduplicated_row_count: 4 }))
    ).toBe(false)
  })

  it('refuses a board that moved between the read and the re-read', async () => {
    // Request 7 re-reads segment 1's boundary page (page 3): u7 is gone.
    const moved = BOARD.filter((entry) => entry.uid !== 'u7')
    const overrides = new Map<number, Answer>([
      [7, () => ({ status: 200, json: pageOf(moved, 0, 3) })],
    ])
    const { capture } = await captureBoard(BOARD, overrides)
    expect(capture.completeness).toBeDefined()
    expect(exhaustionCompletenessHolds(capture.completeness!, facts(capture))).toBe(false)
  })

  it('records a non-2xx re-read and leaves out one that never answered; the proof refuses both', async () => {
    const answered = await captureBoard(
      BOARD,
      new Map<number, Answer>([[6, () => ({ status: 503, json: { code: 'busy' } })]])
    )
    const rereads = (
      answered.capture.completeness!.board_version as Extract<
        LeaderboardExhaustionCompleteness['board_version'],
        { kind: 'segment_reread' }
      >
    ).rereads
    expect(rereads).toHaveLength(4)
    expect(rereads[0].http_status).toBe(503)
    expect(
      exhaustionCompletenessHolds(answered.capture.completeness!, facts(answered.capture))
    ).toBe(false)

    const silent = await captureBoard(
      BOARD,
      new Map<number, Answer>([
        [
          8,
          () => {
            throw new Error('socket reset')
          },
        ],
      ])
    )
    expect(
      (
        silent.capture.completeness!.board_version as Extract<
          LeaderboardExhaustionCompleteness['board_version'],
          { kind: 'segment_reread' }
        >
      ).rereads
    ).toHaveLength(3)
    expect(exhaustionCompletenessHolds(silent.capture.completeness!, facts(silent.capture))).toBe(
      false
    )
  })

  it('carries no proof when fewer than two re-reads answered', async () => {
    const fail = () => {
      throw new Error('socket reset')
    }
    const { capture } = await captureBoard(
      BOARD,
      new Map<number, Answer>([
        [6, fail],
        [7, fail],
        [8, fail],
      ])
    )
    expect(capture.terminationReason).toBe('cursor_exhausted')
    expect(capture.completeness).toBeUndefined()
  })

  it('refuses a segment that ended without a boundary', async () => {
    // No zero rows and no negative rows: segment 1 ends on a short page,
    // segment 2 meets positive rows at once (its boundary on page 1).
    const positives = BOARD.filter((entry) => Number(entry.roi) > 0)
    const { capture } = await captureBoard(positives)
    expect(capture.paginationTopology.partitions.map((entry) => entry.termination_reason)).toEqual([
      'short_page',
      'cursor_exhausted',
    ])
    expect(capture.terminationReason).toBe('unknown')
    expect(exhaustionCompletenessHolds(capture.completeness!, facts(capture))).toBe(false)
  })

  it('keeps the evidence and no proof when a segment page fails', async () => {
    const { fetcher } = boardFetcher(
      BOARD,
      new Map<number, Answer>([[4, () => ({ status: 500, json: { code: 'error' } })]])
    )
    const failed = await capturePartitionedNumericLeaderboard({
      session,
      fetcher,
      partitions: [partition(0), partition(1)],
      exhaustion: DECLARATION,
      ...noRetry,
    }).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(LeaderboardCaptureUpstreamError)
    const capture = (
      failed as LeaderboardCaptureUpstreamError<PartitionedNumericLeaderboardCapture>
    ).capture
    expect(capture.terminationReason).toBe('upstream_error')
    expect(capture.completeness).toBeUndefined()
    expect(capture.sourcePages).toHaveLength(4)
  })

  it('takes exactly segment 1 then segment 2, and only under a signed_boundary declaration', async () => {
    const { fetcher } = boardFetcher(BOARD)
    for (const partitions of [
      [partition(1), partition(0)],
      [partition(0), { ...partition(1), segment: undefined }],
      [partition(0), partition(1), { ...partition(1), partitionId: 'roi_more' }],
    ]) {
      await expect(
        capturePartitionedNumericLeaderboard({
          session,
          fetcher,
          partitions,
          exhaustion: DECLARATION,
        })
      ).rejects.toThrow('signed_boundary partitions are exactly segment 1 then segment 2')
    }
    await expect(
      capturePartitionedNumericLeaderboard({
        session,
        fetcher,
        partitions: [partition(0), partition(1)],
      })
    ).rejects.toThrow('signed_boundary partitions are exactly segment 1 then segment 2')
    await expect(
      capturePartitionedNumericLeaderboard({
        session,
        fetcher,
        partitions: [partition(0), partition(1)],
        exhaustion: {
          completeness_mode: 'exhausted',
          list_path: ['data', 'rows'],
          row_key_path: ['portfolioId'],
          end_signal: { kind: 'short_page' },
          board_version: { kind: 'first_page_reread' },
          max_duplicate_rows: 0,
        },
      })
    ).rejects.toThrow('a partitioned capture declares only signed_boundary exhaustion')
  })
})
