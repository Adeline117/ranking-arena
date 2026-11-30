/**
 * ranked_snapshot exhausted completeness (a ranked snapshot with anonymous
 * placeholder rows): one snapshot, ranks exactly 1..N, no identity repeated,
 * placeholders counted apart and never rejected.
 */

import {
  leaderboardExhaustionDeclarationSchema,
  type LeaderboardExhaustionDeclaration,
} from '../../acquisition-exhaustion'
import { attemptBoundEvidenceForCapture } from '../../testing/attempt-bound-evidence'
import { captureNumericLeaderboard, type LeaderboardCapture } from '../capture'
import { allowlistedPublicRequest } from '../replay-capture'
import type { FetchSession } from '../types'

const PAGE_SIZE = 100
const TS = 1_795_996_800_000

const declaration: LeaderboardExhaustionDeclaration = {
  completeness_mode: 'exhausted',
  list_path: [],
  row_key_path: ['2'],
  end_signal: { kind: 'short_page' },
  board_version: { kind: 'first_page_reread' },
  max_duplicate_rows: 0,
  ranked_snapshot: {
    kind: 'contiguous_rank',
    timestamp_path: ['0'],
    rank_path: ['3'],
    placeholder_keys: ['-'],
  },
}

const session = { paced: async <T>(fn: () => Promise<T>) => fn() } as unknown as FetchSession
const source = {
  id: 33,
  slug: 'synthetic_ranked',
  adapter_slug: 'synthetic',
  page_size: PAGE_SIZE,
  pagination_kind: 'numeric',
} as const

type Row = [number, null, string, number, null, null, number]

/** n rows of one snapshot, ranks 1..n; the names in `anonymous` positions are "-". */
function snapshot(n: number, anonymous: number[] = []): Row[] {
  return Array.from({ length: n }, (_, index) => [
    TS,
    null,
    anonymous.includes(index + 1) ? '-' : `user${index + 1}`,
    index + 1,
    null,
    null,
    1_000 - index,
  ])
}

async function capture(first: unknown, reread: unknown = first) {
  const answers = [first, reread]
  let call = 0
  const result = (await captureNumericLeaderboard({
    session,
    fetcher: async () => ({ status: 200, json: answers[call++] }),
    buildRequest: (pageIndex) => ({
      url: `https://board.example/hist?page=${pageIndex}`,
      method: 'GET',
      headers: {},
    }),
    projectPublicRequest: allowlistedPublicRequest({ query: ['page'] }),
    pageBinding: { location: 'query', key: 'page' },
    extractMeta: (payload) => ({
      rowCount: (payload as unknown[]).length,
      reportedPopulation: null,
      reportedPageCount: null,
      reportedCurrentPage: null,
      reportedPageSize: null,
    }),
    pageSize: PAGE_SIZE,
    safetyPageCap: 1,
    exhaustion: declaration,
  })) as LeaderboardCapture
  return result
}

/** Accepted rows as the parser yields them: every non-placeholder row. */
function evidence(result: LeaderboardCapture, rows: Row[], registered = declaration) {
  return attemptBoundEvidenceForCapture({
    capture: result,
    source,
    timeframe: 7,
    acceptedPopulation: new Set(rows.filter((row) => row[2] !== '-').map((row) => row[2])).size,
    rejectedRowCount: 0,
    registeredExhaustion: registered,
  })
}

describe('ranked_snapshot completeness', () => {
  it('binds one snapshot ranked 1..N with placeholders counted apart', async () => {
    const rows = snapshot(40, [7, 19, 40])
    const result = await capture(rows)
    expect(result.terminationReason).toBe('short_page')
    expect(result.completeness?.row_keys).toEqual({ observed: 37, distinct: 37, duplicate: 0 })
    expect(result.completeness?.ranked_snapshot).toEqual({
      placeholder_rows: 3,
      snapshot_timestamps: 1,
      latest_timestamp: TS,
      rank_min: 1,
      rank_max: 40,
      distinct_ranks: 40,
    })
    const bound = evidence(result, rows)
    expect(bound.built.manifest.population).toMatchObject({
      observed_row_count: 40,
      accepted_population: 37,
      rejected_row_count: 0,
      deduplicated_row_count: 3,
    })
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  it('binds a snapshot without placeholders', async () => {
    const rows = snapshot(25)
    expect(evidence(await capture(rows), rows).trustBound).toBe(true)
  })

  it('refuses a rank gap', async () => {
    const rows = snapshot(40, [7]).map((row) =>
      row[3] >= 20 ? ([...row.slice(0, 3), row[3] + 1, ...row.slice(4)] as Row) : row
    )
    const result = await capture(rows)
    expect(result.completeness?.ranked_snapshot).toMatchObject({ rank_max: 41, distinct_ranks: 40 })
    expect(evidence(result, rows).trustBound).toBe(false)
  })

  it('refuses a rank that does not start at 1', async () => {
    const rows = snapshot(40).map((row) => [...row.slice(0, 3), row[3] + 1, ...row.slice(4)] as Row)
    expect(evidence(await capture(rows), rows).trustBound).toBe(false)
  })

  it('refuses a repeated rank', async () => {
    const rows = snapshot(40)
    rows[10] = [...rows[10].slice(0, 3), 10, ...rows[10].slice(4)] as Row
    expect(evidence(await capture(rows), rows).trustBound).toBe(false)
  })

  it('refuses rows from two snapshots', async () => {
    const rows = snapshot(40)
    rows[39] = [TS - 604_800_000, ...rows[39].slice(1)] as Row
    const result = await capture(rows)
    expect(result.completeness?.ranked_snapshot).toMatchObject({
      snapshot_timestamps: 2,
      latest_timestamp: TS,
    })
    expect(evidence(result, rows).trustBound).toBe(false)
  })

  it('refuses an identity read twice', async () => {
    const rows = snapshot(40)
    rows[30] = [...rows[30].slice(0, 2), 'user5', ...rows[30].slice(3)] as Row
    const result = await capture(rows)
    expect(result.completeness?.row_keys).toEqual({ observed: 40, distinct: 39, duplicate: 1 })
    expect(evidence(result, rows).trustBound).toBe(false)
  })

  it('refuses a response at the page-size ceiling (the snapshot may continue)', async () => {
    const rows = snapshot(PAGE_SIZE, [3])
    const result = await capture(rows)
    expect(result.terminationReason).toBe('safety_limit')
    expect(evidence(result, rows).trustBound).toBe(false)
  })

  it('refuses a board that changed on the re-read', async () => {
    const rows = snapshot(40, [7])
    const moved = [rows[1], rows[0], ...rows.slice(2)]
    expect(evidence(await capture(rows, moved), rows).trustBound).toBe(false)
  })

  it('refuses a placeholder that changed into a name on the re-read', async () => {
    const rows = snapshot(40, [7])
    const named = rows.map((row) =>
      row[2] === '-' ? ([...row.slice(0, 2), 'user7', ...row.slice(3)] as Row) : row
    )
    expect(evidence(await capture(rows, named), rows).trustBound).toBe(false)
  })

  it('refuses when the source has no registered contract', async () => {
    const rows = snapshot(40, [7])
    const result = await capture(rows)
    expect(
      attemptBoundEvidenceForCapture({
        capture: result,
        source,
        timeframe: 7,
        acceptedPopulation: 39,
        rejectedRowCount: 0,
        registeredExhaustion: null,
      }).trustBound
    ).toBe(false)
  })

  it('fails the page when a row has no integer rank or timestamp', async () => {
    const rows = snapshot(10)
    rows[4] = [...rows[4].slice(0, 3), '5' as unknown as number, ...rows[4].slice(4)] as Row
    await expect(capture(rows)).rejects.toMatchObject({
      capture: { terminationReason: 'upstream_error' },
    })
  })

  it('declares ranked_snapshot only with short_page, re-read, no duplicates, no merge', () => {
    expect(leaderboardExhaustionDeclarationSchema.parse(declaration)).toEqual(declaration)
    for (const variant of [
      { ...declaration, max_duplicate_rows: 1 },
      { ...declaration, end_signal: { kind: 'page_count', path: ['pages'] } },
      { ...declaration, board_version: { kind: 'token', path: ['v'] } },
      {
        ...declaration,
        ranked_snapshot: { ...declaration.ranked_snapshot!, placeholder_keys: [] },
      },
    ]) {
      expect(() => leaderboardExhaustionDeclarationSchema.parse(variant)).toThrow()
    }
  })
})
