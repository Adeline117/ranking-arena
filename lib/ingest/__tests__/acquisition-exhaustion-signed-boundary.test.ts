/**
 * signed_boundary (#715): the non-zero population of a board read in two
 * segments, value descending then ascending, each to its first page holding
 * a row of the other sign or zero. Shapes are the bitget_futures probe of
 * 2026-11-30 (pages of 30; 30D: 405 rows above zero, 701 below, three
 * identical reads; seven traders lead two portfolios).
 */

import { createHash } from 'crypto'
import {
  SIGNED_BOUNDARY_TERMINATION_REASON,
  exhaustionBindingIssues,
  exhaustionCompletenessHolds,
  leaderboardExhaustionCompletenessSchema,
  leaderboardExhaustionDeclarationSchema,
  signedBoundaryPageFacts,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
  type LeaderboardExhaustionManifestFacts,
} from '../acquisition-exhaustion'

const PAGE_SIZE = 30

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

const sha = (value: string) => createHash('sha256').update(value).digest('hex')

/** One page: its row count, in-scope rows, rows before the first out-of-scope row. */
interface PageShape {
  rows: number
  inScope: number
  leading?: number
  orderBreaks?: number
}

interface Board {
  descending: PageShape[]
  ascending: PageShape[]
  /** Distinct in-scope row keys (default: every in-scope row). */
  distinct?: number
  identities?: number
  accepted?: number
  deduplicated?: number
  rejected?: number
  termination?: string
  /** Edit the re-reads after they are built from the pages. */
  rereads?: (
    rereads: Extract<
      LeaderboardExhaustionCompleteness['board_version'],
      { kind: 'segment_reread' }
    >['rereads']
  ) => void
  declaration?: LeaderboardExhaustionDeclaration
}

/** Full pages wholly in scope, then a boundary page. */
function segment(inScope: number): PageShape[] {
  const full = Math.floor(inScope / PAGE_SIZE)
  return [
    ...Array.from({ length: full }, () => ({ rows: PAGE_SIZE, inScope: PAGE_SIZE })),
    { rows: PAGE_SIZE, inScope: inScope % PAGE_SIZE },
  ]
}

function build(board: Board): {
  completeness: LeaderboardExhaustionCompleteness
  facts: LeaderboardExhaustionManifestFacts
} {
  const shaped = [
    ...board.descending.map((page, index) => ({ ...page, segment: 1 as const, index })),
    ...board.ascending.map((page, index) => ({ ...page, segment: 2 as const, index })),
  ]
  const pages = shaped.map((page, index) => ({
    ordinal: index + 1,
    request_sha256: sha(`request ${index}`),
    response_sha256: sha(`response ${index}`),
    row_count: page.rows,
    row_keys_sha256: sha(`keys ${index}`),
    end_signal_value: null,
    version_token_sha256: null,
    segment: page.segment,
    segment_page_index: page.index + 1,
    in_scope_rows: page.inScope,
    leading_in_scope_rows: page.leading ?? page.inScope,
    order_breaks: page.orderBreaks ?? 0,
    in_scope_keys_sha256: sha(`in scope ${index}`),
  }))
  const observed = pages.reduce((sum, page) => sum + page.row_count, 0)
  const inScope = pages.reduce((sum, page) => sum + page.in_scope_rows, 0)
  const distinct = board.distinct ?? inScope
  const identities = board.identities ?? distinct
  const rereads = ([1, 2] as const).flatMap((segmentNo) => {
    const own = pages.filter((page) => page.segment === segmentNo)
    return (own.length === 1 ? [own[0]] : [own[0], own[own.length - 1]]).map((page) => ({
      segment: page.segment,
      segment_page_index: page.segment_page_index,
      request_sha256: sha(`reread ${page.ordinal}`),
      response_sha256: sha(`reread response ${page.ordinal}`),
      http_status: 200,
      leading_in_scope_rows: page.leading_in_scope_rows,
      in_scope_keys_sha256: page.in_scope_keys_sha256,
    }))
  })
  board.rereads?.(rereads)
  const declaration = board.declaration ?? DECLARATION
  const completeness = leaderboardExhaustionCompletenessSchema.parse({
    data_contract: 'arena.ingest.leaderboard-exhaustion-completeness@1',
    declaration,
    pages,
    scope: { in_scope_rows: inScope, excluded_rows: observed - inScope },
    row_keys: { observed: inScope, distinct, duplicate: inScope - distinct },
    ...(declaration.identity_merge === undefined
      ? {}
      : { identity_merge: { identities, merged_rows: distinct - identities } }),
    board_version: { kind: 'segment_reread', rereads },
  })
  const facts: LeaderboardExhaustionManifestFacts = {
    termination_reason: board.termination ?? SIGNED_BOUNDARY_TERMINATION_REASON,
    configured_page_size: PAGE_SIZE,
    population_report_state: 'unknown',
    source_pages: pages.map((page) => ({
      ordinal: page.ordinal,
      request_sha256: page.request_sha256,
      payload_sha256: page.response_sha256,
      source_row_count: page.row_count,
    })),
    observed_row_count: observed,
    accepted_population: board.accepted ?? identities,
    rejected_row_count: board.rejected ?? 0,
    // Excluded and merged rows are both deduplicated in the outcome.
    deduplicated_row_count: board.deduplicated ?? distinct - identities + (observed - inScope),
  }
  return { completeness, facts }
}

function holds(board: Board): boolean {
  const { completeness, facts } = build(board)
  return exhaustionCompletenessHolds(completeness, facts)
}

/** The measured 30D board: 405 above zero, 701 below, 7 traders with two portfolios. */
const MEASURED_30D: Board = {
  descending: segment(405),
  ascending: segment(701),
  identities: 405 + 701 - 7,
}

describe('signed_boundary declaration', () => {
  it('goes only with segment_reread and no duplicate allowance', () => {
    const base = JSON.parse(JSON.stringify(DECLARATION))
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({
        ...base,
        board_version: { kind: 'first_page_reread' },
      }).success
    ).toBe(false)
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({ ...base, max_duplicate_rows: 1 }).success
    ).toBe(false)
  })

  it('is the only declaration that may name a fallback row key', () => {
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({
        completeness_mode: 'exhausted',
        list_path: ['data', 'rows'],
        row_key_path: ['traderUid'],
        row_key_fallback_path: ['portfolioId'],
        end_signal: { kind: 'short_page' },
        board_version: { kind: 'first_page_reread' },
        max_duplicate_rows: 0,
      }).success
    ).toBe(false)
  })

  it('segment_reread goes only with signed_boundary', () => {
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({
        completeness_mode: 'exhausted',
        list_path: ['data', 'rows'],
        row_key_path: ['traderUid'],
        end_signal: { kind: 'short_page' },
        board_version: { kind: 'segment_reread' },
        max_duplicate_rows: 0,
      }).success
    ).toBe(false)
  })
})

describe('signed_boundary page facts', () => {
  const rows = (values: number[]) => values.map((value, index) => ({ key: `k${index}`, value }))

  it('counts the in-scope prefix and the rows past the boundary', () => {
    expect(signedBoundaryPageFacts(1, rows([5, 2, 0.01, 0, 0]), null)).toEqual({
      in_scope_rows: 3,
      leading_in_scope_rows: 3,
      order_breaks: 0,
      in_scope_keys: ['k0', 'k1', 'k2'],
    })
    expect(signedBoundaryPageFacts(2, rows([-9, -1, 0, 0]), -10)).toMatchObject({
      in_scope_rows: 2,
      leading_in_scope_rows: 2,
      order_breaks: 0,
    })
  })

  it('records a zero inside the in-scope run and any row out of order', () => {
    // A zero between non-zero rows: leading stops at it, the later row still counts.
    expect(signedBoundaryPageFacts(1, rows([5, 0, 3]), null)).toMatchObject({
      in_scope_rows: 2,
      leading_in_scope_rows: 1,
      order_breaks: 1,
    })
    // Out of order across the page break.
    expect(signedBoundaryPageFacts(1, rows([7, 6]), 5).order_breaks).toBe(1)
    expect(signedBoundaryPageFacts(2, rows([-7, -8]), null).order_breaks).toBe(1)
  })

  it('refuses a value that is not a number', () => {
    expect(() => signedBoundaryPageFacts(1, rows([Number.NaN]), null)).toThrow(/finite/)
  })
})

describe('signed_boundary completeness', () => {
  it('holds for the measured boards (both segments to a boundary, re-read unchanged)', () => {
    expect(holds(MEASURED_30D)).toBe(true)
    expect(holds({ descending: segment(491), ascending: segment(459), identities: 950 - 5 })).toBe(
      true
    )
    expect(
      holds({ descending: segment(588), ascending: segment(1044), identities: 1632 - 6 })
    ).toBe(true)
    // A boundary on page one of a segment: one re-read for that segment.
    expect(holds({ descending: segment(12), ascending: segment(701) })).toBe(true)
    // A boundary as the first row of a page that follows a full in-scope page.
    expect(holds({ descending: segment(60), ascending: segment(701) })).toBe(true)
  })

  it('refuses a segment without its boundary', () => {
    // Descending: the last page read is wholly in scope (no boundary seen).
    const noDescendingBoundary = {
      ...MEASURED_30D,
      descending: [...segment(405).slice(0, -1), { rows: PAGE_SIZE, inScope: PAGE_SIZE }],
      identities: undefined,
    }
    expect(holds(noDescendingBoundary)).toBe(false)
    // Ascending: ended on a short page with every row in scope.
    expect(
      holds({
        ...MEASURED_30D,
        ascending: [...segment(701).slice(0, -1), { rows: 11, inScope: 11 }],
        identities: undefined,
      })
    ).toBe(false)
    // No ascending segment at all.
    expect(() => holds({ descending: segment(405), ascending: [] })).toThrow()
  })

  it('refuses a zero inside the in-scope run, or rows out of order', () => {
    const descending = segment(405)
    // An in-scope row after the boundary on the boundary page.
    descending[descending.length - 1] = { rows: PAGE_SIZE, inScope: 15, leading: 14 }
    expect(holds({ ...MEASURED_30D, descending, identities: undefined })).toBe(false)
    // A page before the boundary page with an out-of-scope row.
    const early = segment(405)
    early[3] = { rows: PAGE_SIZE, inScope: 29, leading: 10 }
    expect(holds({ ...MEASURED_30D, descending: early, identities: undefined })).toBe(false)
    // Facts that contradict themselves: every row in scope, yet a boundary at row 10.
    const contradictory = segment(405)
    contradictory[3] = { rows: PAGE_SIZE, inScope: PAGE_SIZE, leading: 10 }
    expect(holds({ ...MEASURED_30D, descending: contradictory })).toBe(false)
    // An order break.
    const broken = segment(701)
    broken[5] = { ...broken[5], orderBreaks: 1 }
    expect(holds({ ...MEASURED_30D, ascending: broken })).toBe(false)
    // A short page before the boundary page.
    const short = segment(405)
    short[2] = { rows: 29, inScope: 29 }
    expect(holds({ ...MEASURED_30D, descending: short, identities: undefined })).toBe(false)
  })

  it('refuses a re-read that differs', () => {
    expect(
      holds({
        ...MEASURED_30D,
        rereads: (rereads) => {
          rereads[1] = { ...rereads[1], in_scope_keys_sha256: sha('moved') }
        },
      })
    ).toBe(false)
    expect(
      holds({
        ...MEASURED_30D,
        rereads: (rereads) => {
          rereads[3] = {
            ...rereads[3],
            leading_in_scope_rows: rereads[3].leading_in_scope_rows - 1,
          }
        },
      })
    ).toBe(false)
    expect(
      holds({
        ...MEASURED_30D,
        rereads: (rereads) => {
          rereads[0] = { ...rereads[0], http_status: 503 }
        },
      })
    ).toBe(false)
    expect(holds({ ...MEASURED_30D, rereads: (rereads) => void rereads.pop() })).toBe(false)
  })

  it('refuses a duplicate, a rejected row, or accepted rows that do not match', () => {
    expect(holds({ ...MEASURED_30D, distinct: 1105, identities: 1098 })).toBe(false)
    expect(holds({ ...MEASURED_30D, rejected: 1 })).toBe(false)
    expect(holds({ ...MEASURED_30D, accepted: 1100 })).toBe(false)
    expect(holds({ ...MEASURED_30D, deduplicated: 0 })).toBe(false)
  })

  it('refuses any termination but cursor_exhausted', () => {
    for (const termination of [
      'short_page',
      'empty_page',
      'reported_page_count_reached',
      'caller_limit',
      'unknown',
      'scope_boundary_reached',
    ]) {
      expect(holds({ ...MEASURED_30D, termination })).toBe(false)
    }
  })

  it('binds the excluded rows into the observed count', () => {
    const { completeness, facts } = build(MEASURED_30D)
    expect(completeness.scope).toEqual({
      in_scope_rows: 1106,
      excluded_rows: 14 * PAGE_SIZE + 24 * PAGE_SIZE - 1106,
    })
    expect(exhaustionBindingIssues(completeness, facts)).toEqual([])
    expect(
      exhaustionBindingIssues(
        { ...completeness, scope: { in_scope_rows: 1106, excluded_rows: 0 } },
        facts
      )
    ).toContain('in-scope and excluded rows must equal the observed row count')
    const { scope: _scope, ...withoutScope } = completeness
    expect(exhaustionBindingIssues(withoutScope, facts)).toContain(
      'scope evidence is recorded exactly when the declaration is signed_boundary'
    )
  })
})
