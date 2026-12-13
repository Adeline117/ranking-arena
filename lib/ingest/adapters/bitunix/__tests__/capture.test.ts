/**
 * bitunix_futures live-board completeness (#1060): the board is read to its
 * short final page and proven complete by bounded drift of data.total. Shapes
 * are the refusals the worker logged 2026-12-04..12 under the total mode.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import { BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION, bitunixAdapter } from '..'
import type { SourceRow } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import { isPartitionedNumericLeaderboardCapture } from '../../../fetch/capture'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'

type Row = Record<string, unknown>
const PAGE = 200

const fixture = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'trader-list-30d-p1.json'), 'utf8')
) as { data: { records: Row[] } }

/** `count` distinct traders shaped like the recorded first row. */
function traders(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    ...fixture.data.records[0],
    uid: 300_000_000 + index,
    nickname: `trader-${index}`,
  }))
}

const src = {
  id: 27,
  slug: 'bitunix_futures',
  adapter_slug: 'bitunix',
  currency: 'USDT',
  page_size: PAGE,
  pagination_kind: 'numeric',
  timeframes_native: [7, 30, 90],
  meta: {},
} as unknown as SourceRow

const paged = (rows: readonly Row[]): Row[][] =>
  Array.from({ length: Math.ceil(rows.length / PAGE) }, (_, index) =>
    rows.slice(index * PAGE, (index + 1) * PAGE)
  )

/** Capture `pages` with `totalOn(page)` as the total that page reports; parse, validate, bind. */
async function evidence(pages: readonly Row[][], totalOn: (page: number) => number) {
  const requested: number[] = []
  const api = {
    post: async (_url: string, options: { data: { page: number } }) => {
      const page = options.data.page
      requested.push(page)
      const total = totalOn(page)
      return {
        status: () => 200,
        json: async () => ({
          ...fixture,
          data: {
            page,
            total,
            // Still served by the exchange; the capture no longer reads it.
            totalPage: Math.ceil(total / PAGE),
            records: pages[page - 1] ?? [],
          },
        }),
      }
    },
  }
  const live = {
    sourceSlug: src.slug,
    api: async () => api,
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const capture = await bitunixAdapter.captureLeaderboard!(live, src, 30)
  if (isPartitionedNumericLeaderboardCapture(capture)) throw new Error('identity capture')
  const rows = capture.parsePages.flatMap(
    (page) =>
      bitunixAdapter.parseLeaderboard(page.payload, {
        sourceSlug: src.slug,
        currency: 'USDT',
        tfLabelMap: {},
        scrapedAt: '2026-12-12T00:00:00.000Z',
        meta: {},
      }).rows
  )
  const validated = validateLeaderboardRows(rows)
  return {
    requested,
    capture,
    validated,
    bound: attemptBoundEvidenceForCapture({
      capture,
      source: src,
      timeframe: 30,
      acceptedPopulation: validated.valid.length,
      rejectedRowCount: validated.rejects.length,
      registeredExhaustion: BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION,
    }),
  }
}

describe('bitunix captureLeaderboard live-board completeness (#1060)', () => {
  it('declares a live board: short_page end, 0.25% total drift, at most 20 rows', () => {
    expect(BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION).toEqual({
      completeness_mode: 'exhausted',
      list_path: ['data', 'records'],
      row_key_path: ['uid'],
      end_signal: { kind: 'short_page' },
      board_version: { kind: 'reported_total_drift', path: ['data', 'total'], max_drift_bps: 25 },
      max_duplicate_rows: 20,
    })
  })

  it('binds the common refusal: 25 pages, the total one row apart (4870..4871)', async () => {
    const { requested, capture, validated, bound } = await evidence(paged(traders(4871)), (page) =>
      page < 12 ? 4870 : 4871
    )

    expect(requested).toHaveLength(25)
    expect(capture.terminationReason).toBe('short_page')
    expect(capture.completeness?.row_keys).toEqual({ observed: 4871, distinct: 4871, duplicate: 0 })
    expect(capture.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 4870, max: 4871, last: 4871 },
    })
    expect(validated.valid).toHaveLength(4871)
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
    expect(bound.projection).toMatchObject({ exhaustionVerified: true })
  })

  it('binds the largest observed movement (4827..4830) and a board that crossed a page-count boundary', async () => {
    const moved = await evidence(paged(traders(4830)), (page) => (page < 20 ? 4827 : 4830))
    expect(moved.bound.trustBound).toBe(true)

    // 4799 -> 4801 changes totalPage from 24 to 25 mid-crawl; it is not read.
    const crossed = await evidence(paged(traders(4801)), (page) => (page < 10 ? 4799 : 4801))
    expect(crossed.capture.terminationReason).toBe('short_page')
    expect(crossed.bound.trustBound).toBe(true)
  })

  it('binds one trader read twice under a steady total (4872 read, 4871 distinct)', async () => {
    const distinct = traders(4871)
    const served = [...distinct.slice(0, 1000), distinct[999], ...distinct.slice(1000)]
    const { capture, validated, bound } = await evidence(paged(served), () => 4872)

    expect(capture.completeness?.row_keys).toEqual({ observed: 4872, distinct: 4871, duplicate: 1 })
    expect(validated.valid).toHaveLength(4871)
    expect(bound.trustBound).toBe(true)
  })

  it('at 4,860 rows the allowance is 12: a 12-row swing binds, 13 does not', async () => {
    const rows = paged(traders(4860))
    const within = await evidence(rows, (page) => (page < 12 ? 4872 : 4860))
    expect(within.bound.trustBound).toBe(true)

    const beyond = await evidence(rows, (page) => (page < 12 ? 4873 : 4860))
    expect(beyond.bound.trustBound).toBe(false)
  })

  it('reads a board ending on a full page through to the empty page', async () => {
    const { requested, capture, bound } = await evidence(paged(traders(400)), () => 400)

    expect(requested).toEqual([1, 2, 3])
    expect(capture.terminationReason).toBe('empty_page')
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })
})
