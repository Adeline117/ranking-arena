/**
 * reported_total_pages end signal (#712, bitmart_futures): the board reports
 * a row total that also counts rows it hides after pagination. The proof is
 * that pages 1..ceil(total / page size) were read, all reporting the same
 * total, that the page after them was empty, and that the rows read do not
 * exceed the total. Mirrors arena.leaderboard_exhaustion_completeness_holds.
 */

import {
  LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
  exhaustionCompletenessHolds,
  leaderboardExhaustionDeclarationSchema,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
  type LeaderboardExhaustionManifestFacts,
} from '../acquisition-exhaustion'

const DECLARATION: LeaderboardExhaustionDeclaration = {
  completeness_mode: 'exhausted',
  list_path: ['data', 'list'],
  row_key_path: ['uuid'],
  end_signal: { kind: 'reported_total_pages', path: ['data', 'total'] },
  board_version: { kind: 'first_page_reread' },
  max_duplicate_rows: 0,
}

const hex = (n: number) => n.toString(16).padStart(64, '1')

interface Board {
  rows: number[]
  totals: Array<number | null>
  termination?: string
  pageSize?: number | null
  rereadKeys?: string
  distinct?: number
}

function board(spec: Board): {
  completeness: LeaderboardExhaustionCompleteness
  facts: LeaderboardExhaustionManifestFacts
} {
  const observed = spec.rows.reduce((sum, n) => sum + n, 0)
  const distinct = spec.distinct ?? observed
  const pages = spec.rows.map((rowCount, index) => ({
    ordinal: index + 1,
    request_sha256: hex(index + 1),
    response_sha256: hex(index + 101),
    row_count: rowCount,
    row_keys_sha256: hex(index + 201),
    end_signal_value: spec.totals[index],
    version_token_sha256: null,
  }))
  return {
    completeness: {
      data_contract: LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
      declaration: DECLARATION,
      pages,
      row_keys: { observed, distinct, duplicate: observed - distinct },
      board_version: {
        kind: 'first_page_reread',
        reread: {
          request_sha256: hex(1),
          response_sha256: hex(101),
          http_status: 200,
          row_keys_sha256: spec.rereadKeys ?? hex(201),
        },
      },
    },
    facts: {
      termination_reason: spec.termination ?? 'empty_page',
      configured_page_size: spec.pageSize === undefined ? 20 : spec.pageSize,
      population_report_state: 'unknown',
      source_pages: pages.map((page) => ({
        ordinal: page.ordinal,
        request_sha256: page.request_sha256,
        payload_sha256: page.response_sha256,
        source_row_count: page.row_count,
      })),
      observed_row_count: observed,
      accepted_population: distinct,
      rejected_row_count: 0,
      deduplicated_row_count: observed - distinct,
    },
  }
}

const holds = (spec: Board) => {
  const { completeness, facts } = board(spec)
  return exhaustionCompletenessHolds(completeness, facts)
}

/** The SG probe shape: total 98, page size 20, 9/7/2/1/2 visible rows, page 6 empty. */
const PROBED: Board = { rows: [9, 7, 2, 1, 2, 0], totals: [98, 98, 98, 98, 98, 98] }

describe('reported_total_pages exhaustion proof', () => {
  it('holds for every page the total implies, then an empty page, re-read stable', () => {
    expect(holds(PROBED)).toBe(true)
  })

  it('holds when the empty page past the end reports no total', () => {
    expect(holds({ ...PROBED, totals: [98, 98, 98, 98, 98, null] })).toBe(true)
  })

  it('holds with an empty page inside the derived page count', () => {
    expect(holds({ rows: [9, 0, 2, 1, 2, 0], totals: Array(6).fill(98) })).toBe(true)
  })

  it('holds when every row is visible and the total fills the last page', () => {
    expect(holds({ rows: [20, 20, 0], totals: [40, 40, 40] })).toBe(true)
  })

  it('does not hold when a page the total implies was not read', () => {
    expect(holds({ rows: [9, 7, 2, 1, 0], totals: Array(5).fill(98) })).toBe(false)
  })

  it('does not hold when the page past the end holds rows', () => {
    expect(holds({ rows: [9, 7, 2, 1, 2, 1], totals: Array(6).fill(98) })).toBe(false)
    expect(holds({ ...PROBED, rows: [9, 7, 2, 1, 2, 1], termination: 'degenerate_page' })).toBe(
      false
    )
  })

  it('does not hold when a page was read past the empty page', () => {
    expect(holds({ rows: [9, 7, 2, 1, 2, 0, 0], totals: Array(7).fill(98) })).toBe(false)
  })

  it('does not hold when the re-read of page one differs', () => {
    expect(holds({ ...PROBED, rereadKeys: hex(999) })).toBe(false)
  })

  it('does not hold when the total moves between pages', () => {
    expect(holds({ ...PROBED, totals: [98, 98, 99, 98, 98, 98] })).toBe(false)
    expect(holds({ ...PROBED, totals: [98, 98, 98, 98, 98, 97] })).toBe(false)
  })

  it('does not hold when a page inside the board reports no total', () => {
    expect(holds({ ...PROBED, totals: [98, 98, null, 98, 98, 98] })).toBe(false)
  })

  it('does not hold when more rows were read than the total', () => {
    expect(holds({ rows: [20, 3, 0], totals: [22, 22, 22] })).toBe(false)
  })

  it('does not hold for a page holding more rows than the page size', () => {
    expect(holds({ rows: [21, 0], totals: [20, 20] })).toBe(false)
  })

  it('does not hold without a natural empty-page end or a page size', () => {
    expect(holds({ ...PROBED, termination: 'reported_page_count_reached' })).toBe(false)
    expect(holds({ ...PROBED, termination: 'caller_limit' })).toBe(false)
    expect(holds({ ...PROBED, pageSize: null })).toBe(false)
  })

  it('does not hold for a master listed twice', () => {
    expect(holds({ ...PROBED, distinct: 20 })).toBe(false)
  })

  it('refuses a declaration pairing it with a drifting total', () => {
    expect(leaderboardExhaustionDeclarationSchema.safeParse(DECLARATION).success).toBe(true)
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({
        ...DECLARATION,
        board_version: { kind: 'reported_total_drift', path: ['data', 'total'], max_drift_bps: 0 },
      }).success
    ).toBe(false)
    expect(
      leaderboardExhaustionDeclarationSchema.safeParse({
        ...DECLARATION,
        end_signal: { kind: 'reported_total_pages', path: [] },
      }).success
    ).toBe(false)
  })
})
