/**
 * exhaustionCompletenessFailureReasons (#858): the trust gate's failure
 * message names the unmet exhaustion condition. It is diagnostic only, so the
 * tests pin two things: it agrees with exhaustionCompletenessHolds (empty
 * exactly when the proof holds), and each bounded-drift counterexample (drift
 * past the allowance, a missing page's worth of rows, duplicate rows, a board
 * that did not end) is still refused and is named with its numbers.
 */

import {
  LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
  exhaustionCompletenessFailureReasons,
  exhaustionCompletenessHolds,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
  type LeaderboardExhaustionManifestFacts,
} from '../acquisition-exhaustion'

// The bybit_mt5 shape: fixed pages, a short final page, a drifting total.
const DECLARATION: LeaderboardExhaustionDeclaration = {
  completeness_mode: 'exhausted',
  list_path: ['result', 'providerDetailsList'],
  row_key_path: ['providerMark'],
  end_signal: { kind: 'short_page' },
  board_version: {
    kind: 'reported_total_drift',
    path: ['result', 'totalCount'],
    max_drift_bps: 10,
  },
  max_duplicate_rows: 100,
}

const PAGE_SIZE = 16
const hex = (n: number) => n.toString(16).padStart(64, '1')

interface Board {
  /** Rows the capture read; pages are filled to PAGE_SIZE with a short last page. */
  observed: number
  duplicate?: number
  totals: { min: number; max: number; last: number }
  termination?: string
  /** Overrides the row count of the final page (16 = the board did not end). */
  lastPageRows?: number
}

function board(spec: Board): {
  completeness: LeaderboardExhaustionCompleteness
  facts: LeaderboardExhaustionManifestFacts
} {
  const duplicate = spec.duplicate ?? 0
  const fullPages = Math.floor(spec.observed / PAGE_SIZE)
  const tail = spec.lastPageRows ?? spec.observed - fullPages * PAGE_SIZE
  const rowCounts = [...Array.from({ length: fullPages }, () => PAGE_SIZE), tail]
  const observed = rowCounts.reduce((sum, n) => sum + n, 0)
  const pages = rowCounts.map((rowCount, index) => ({
    ordinal: index + 1,
    request_sha256: hex(index + 1),
    response_sha256: hex(index + 100_001),
    row_count: rowCount,
    row_keys_sha256: hex(index + 200_001),
    end_signal_value: null,
    version_token_sha256: null,
  }))
  return {
    completeness: {
      data_contract: LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
      declaration: DECLARATION,
      pages,
      row_keys: { observed, distinct: observed - duplicate, duplicate },
      board_version: { kind: 'reported_total_drift', reported_totals: spec.totals },
    },
    facts: {
      termination_reason: spec.termination ?? 'short_page',
      configured_page_size: PAGE_SIZE,
      population_report_state: 'unknown',
      source_pages: pages.map((page) => ({
        ordinal: page.ordinal,
        request_sha256: page.request_sha256,
        payload_sha256: page.response_sha256,
        source_row_count: page.row_count,
      })),
      observed_row_count: observed,
      accepted_population: observed - duplicate,
      rejected_row_count: 0,
      deduplicated_row_count: duplicate,
    },
  }
}

function judge(spec: Board): { holds: boolean; reasons: string[] } {
  const { completeness, facts } = board(spec)
  return {
    holds: exhaustionCompletenessHolds(completeness, facts),
    reasons: exhaustionCompletenessFailureReasons(completeness, facts),
  }
}

describe('exhaustionCompletenessFailureReasons', () => {
  it('is empty when the bounded-drift proof holds', () => {
    // 32,600 rows, total moved by 3 while paging: inside the 32-row allowance.
    const { holds, reasons } = judge({
      observed: 32_600,
      totals: { min: 32_599, max: 32_602, last: 32_601 },
    })
    expect(holds).toBe(true)
    expect(reasons).toEqual([])
  })

  it('names a reported total that drifted past the allowance (spread)', () => {
    const { holds, reasons } = judge({
      observed: 32_600,
      totals: { min: 32_560, max: 32_610, last: 32_600 },
    })
    expect(holds).toBe(false)
    expect(reasons).toEqual([
      'reported_total_drift does not hold: min=32560, max=32610, last=32600, spread=50, ' +
        'distinct=32600, gap to last=0, duplicate=0, allowance=32',
    ])
  })

  it('names rows missing against the last reported total (a skipped page range)', () => {
    // Three pages' worth of rows never read: the total is stable, the gap is not.
    const { holds, reasons } = judge({
      observed: 32_600 - 48,
      totals: { min: 32_600, max: 32_600, last: 32_600 },
    })
    expect(holds).toBe(false)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('distinct=32552, gap to last=48')
    expect(reasons[0]).toContain('allowance=32')
  })

  it('names duplicate rows past the allowance (a page read twice)', () => {
    const { holds, reasons } = judge({
      observed: 32_600 + 48,
      duplicate: 48,
      totals: { min: 32_600, max: 32_600, last: 32_600 },
    })
    expect(holds).toBe(false)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('duplicate=48, allowance=32')
  })

  it('names an end signal that does not hold (the last page was full)', () => {
    const { holds, reasons } = judge({
      observed: 32_592,
      lastPageRows: PAGE_SIZE,
      totals: { min: 32_608, max: 32_608, last: 32_608 },
    })
    expect(holds).toBe(false)
    expect(reasons).toEqual([
      'end signal short_page does not hold: termination=short_page, pages=2038, ' +
        'last page rows=16, page size=16',
    ])
  })

  it('names rejected rows and a count mismatch', () => {
    const { completeness, facts } = board({
      observed: 32_600,
      totals: { min: 32_600, max: 32_600, last: 32_600 },
    })
    const reasons = exhaustionCompletenessFailureReasons(completeness, {
      ...facts,
      rejected_row_count: 2,
      accepted_population: facts.accepted_population - 2,
    })
    expect(reasons).toEqual([
      'rejected rows 2',
      'distinct row keys 32600 != accepted population 32598',
    ])
  })

  it('agrees with the verdict across a sweep of drift, gap and duplicate sizes', () => {
    for (const spread of [0, 5, 32, 33, 200]) {
      for (const gap of [0, 16, 32, 33, 160]) {
        for (const duplicate of [0, 32, 33, 101]) {
          const spec: Board = {
            observed: 32_600 + duplicate,
            duplicate,
            totals: { min: 32_600 + gap - spread, max: 32_600 + gap, last: 32_600 + gap },
          }
          const { holds, reasons } = judge(spec)
          expect(reasons.length === 0).toBe(holds)
          expect(holds).toBe(spread <= 32 && gap <= 32 && duplicate <= 32)
        }
      }
    }
  })
})
