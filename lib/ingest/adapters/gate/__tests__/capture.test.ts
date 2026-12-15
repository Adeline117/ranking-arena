/**
 * Gate board capture warms the session on the API origin.
 *
 * Replay is in-page same-origin fetch against www.gate.com. Live probe
 * 2026-11-15: the gate_cfd seed board URL (w.gate.com) no longer resolves,
 * so warming there failed before any board request; warming on
 * www.gate.com/zh/copytrading/tradfi captured the TradFi board (total 425,
 * last page 36 held the expected 5 rows).
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import {
  GATE_CFD_LEADERBOARD_EXHAUSTION,
  GATE_FUTURES_LEADERBOARD_EXHAUSTION,
  gateAdapter,
} from '..'
import type { SourceRow } from '../../../core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../../fetch/types'
import { isPartitionedNumericLeaderboardCapture } from '../../../fetch/capture'
import { validateLeaderboardRows } from '../../../staging/validate'
import { attemptBoundEvidenceForCapture } from '../../../testing/attempt-bound-evidence'

function cfdBoard(): Record<string, unknown> {
  const payload = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'leaderboard-cfd-p1.json'), 'utf8')
  ) as { data: Record<string, unknown> & { lists: unknown[] } }
  payload.data.totalcount = payload.data.lists.length
  payload.data.pagecount = 1
  return payload
}

function session(visited: string[]): FetchSession {
  let origin: string | null = null
  const page = {
    goto: async (url: string) => {
      visited.push(url)
      if (new URL(url).hostname !== 'www.gate.com') {
        throw new Error(`page.goto: net::ERR_NAME_NOT_RESOLVED at ${url}`)
      }
      origin = new URL(url).origin
    },
    waitForLoadState: async () => undefined,
  }
  return {
    sourceSlug: 'gate_cfd',
    page: async () => page,
    pageFetch: async (request: ReplayRequestTemplate) => {
      if (origin !== new URL(request.url).origin) throw new TypeError('Failed to fetch')
      return { status: 200, json: cfdBoard() }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
}

function source(leaderboardUrl: string | null): SourceRow {
  return {
    id: 41,
    slug: 'gate_cfd',
    adapter_slug: 'gate',
    leaderboard_url: leaderboardUrl,
    currency: 'USDx',
    page_size: 12,
    pagination_kind: 'numeric',
    meta: { boardKey: 'cfd' },
  } as unknown as SourceRow
}

describe('gate captureLeaderboard warm origin', () => {
  it('captures the CFD board when the configured board host is off the API origin', async () => {
    const visited: string[] = []
    const capture = await gateAdapter.captureLeaderboard!(
      session(visited),
      source('https://w.gate.com/zh/copytrading/tradfi'),
      30
    )
    if (isPartitionedNumericLeaderboardCapture(capture)) throw new Error('identity capture')
    expect(visited).toEqual(['https://www.gate.com/zh/copytrading/tradfi'])
    // Exhausted mode (#944): the board ends at its short final page.
    expect(capture.terminationReason).toBe('short_page')
    expect(capture.parsePages).toHaveLength(1)
  })

  it('keeps a configured board URL that is already on the API origin', async () => {
    const visited: string[] = []
    await gateAdapter.captureLeaderboard!(
      session(visited),
      source('https://www.gate.com/en/copytrading/tradfi'),
      30
    )
    expect(visited).toEqual(['https://www.gate.com/en/copytrading/tradfi'])
  })
})

type Row = Record<string, unknown>
const PAGE = 12

function boardFixture(board: 'futures' | 'cfd'): { payload: Record<string, unknown>; row: Row } {
  const payload = JSON.parse(
    readFileSync(
      join(
        __dirname,
        'fixtures',
        board === 'cfd' ? 'leaderboard-cfd-p1.json' : 'leaderboard-fut-p1.json'
      ),
      'utf8'
    )
  ) as { data: Record<string, unknown> }
  const key = board === 'cfd' ? 'lists' : 'list'
  return { payload, row: (payload.data[key] as Row[])[0] }
}

/** `count` distinct leaders shaped like the recorded first row. */
function leaders(board: 'futures' | 'cfd', count: number): Row[] {
  const { row } = boardFixture(board)
  return Array.from({ length: count }, (_, index) => ({ ...row, leader_id: 100_000 + index }))
}

function boardSource(board: 'futures' | 'cfd'): SourceRow {
  return {
    id: board === 'cfd' ? 41 : 40,
    slug: board === 'cfd' ? 'gate_cfd' : 'gate_futures',
    adapter_slug: 'gate',
    leaderboard_url: 'https://www.gate.com/en/copytrading',
    currency: 'USDT',
    page_size: PAGE,
    pagination_kind: 'numeric',
    timeframes_native: [7, 30, 90],
    meta: { boardKey: board },
  } as unknown as SourceRow
}

/**
 * Capture `pages` (the rows each request returns) with `totalOn(page)` as the
 * total that page reports; parse, validate and bind as Tier-A does.
 */
async function evidence(
  board: 'futures' | 'cfd',
  pages: readonly Row[][],
  totalOn: (page: number) => number,
  /** Replace the `data` object of one page's answer (to drop or null its row array). */
  dataOf?: (page: number, data: Record<string, unknown>) => Record<string, unknown> | null
) {
  const src = boardSource(board)
  const { payload } = boardFixture(board)
  const key = board === 'cfd' ? 'lists' : 'list'
  const requested: number[] = []
  const live = {
    sourceSlug: src.slug,
    page: async () => ({ goto: async () => undefined, waitForLoadState: async () => undefined }),
    pageFetch: async (request: ReplayRequestTemplate) => {
      const page = Number(new URL(request.url).searchParams.get('page'))
      requested.push(page)
      const total = totalOn(page)
      const data: Record<string, unknown> = {
        page,
        pagesize: PAGE,
        pagecount: Math.ceil(total / PAGE),
        totalcount: total,
        [key]: pages[page - 1] ?? [],
      }
      return { status: 200, json: { ...payload, data: dataOf ? dataOf(page, data) : data } }
    },
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
  const capture = await gateAdapter.captureLeaderboard!(live, src, 30)
  if (isPartitionedNumericLeaderboardCapture(capture)) throw new Error('identity capture')
  const rows = capture.parsePages.flatMap(
    (page) =>
      gateAdapter.parseLeaderboard(page.payload, {
        sourceSlug: src.slug,
        currency: 'USDT',
        tfLabelMap: {},
        scrapedAt: '2026-12-05T00:00:00.000Z',
        meta: src.meta,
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
      registeredExhaustion:
        board === 'cfd' ? GATE_CFD_LEADERBOARD_EXHAUSTION : GATE_FUTURES_LEADERBOARD_EXHAUSTION,
    }),
  }
}

const paged = (rows: readonly Row[]): Row[][] =>
  Array.from({ length: Math.ceil(rows.length / PAGE) }, (_, index) =>
    rows.slice(index * PAGE, (index + 1) * PAGE)
  )

describe('gate captureLeaderboard live-board completeness (#944)', () => {
  it('declares both boards: short_page end, 1% total drift, at most 30 rows', () => {
    const declaration = (collection: string) => ({
      completeness_mode: 'exhausted',
      list_path: ['data', collection],
      row_key_path: ['leader_id'],
      end_signal: { kind: 'short_page' },
      board_version: {
        kind: 'reported_total_drift',
        path: ['data', 'totalcount'],
        max_drift_bps: 100,
      },
      max_duplicate_rows: 30,
    })
    expect(GATE_FUTURES_LEADERBOARD_EXHAUSTION).toEqual(declaration('list'))
    expect(GATE_CFD_LEADERBOARD_EXHAUSTION).toEqual(declaration('lists'))
  })

  it('binds a board whose total moved within 1% while it was paged (cfd 90d, manifest 6921128)', async () => {
    // 39 pages, 463 rows, totals 461..463, nothing read twice.
    const { capture, validated, bound } = await evidence(
      'cfd',
      paged(leaders('cfd', 463)),
      (page) => (page < 10 ? 461 : page < 20 ? 462 : 463)
    )

    expect(capture.terminationReason).toBe('short_page')
    expect(capture.completeness?.row_keys).toEqual({ observed: 463, distinct: 463, duplicate: 0 })
    expect(capture.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 461, max: 463, last: 463 },
    })
    expect(validated.valid).toHaveLength(463)
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
    expect(bound.projection).toMatchObject({ exhaustionVerified: true })
  })

  it('binds a board on which three leaders were read twice (futures 30d, manifest 6878583)', async () => {
    // 566 rows served, 563 distinct, totals 563..566, last 566: the gap between
    // the last total and the distinct rows is 3, within the 5-row allowance.
    const distinct = leaders('futures', 563)
    const served = [...distinct.slice(0, 300), ...distinct.slice(297, 300), ...distinct.slice(300)]
    const { capture, validated, bound } = await evidence('futures', paged(served), (page) =>
      Math.min(566, 563 + Math.floor(page / 12))
    )

    expect(capture.completeness?.row_keys).toEqual({ observed: 566, distinct: 563, duplicate: 3 })
    expect(validated.valid).toHaveLength(563)
    expect(bound.trustBound).toBe(true)
  })

  it('refuses a board whose total moved by more than 1% (futures 30d, manifest 6940015)', async () => {
    // 530 rows, totals 546 -> 530 on pages 5-8: 16 rows against an allowance of 5.
    const { capture, bound } = await evidence('futures', paged(leaders('futures', 530)), (page) =>
      page < 5 ? 546 : page < 8 ? 540 : 530
    )

    expect(capture.completeness?.board_version).toEqual({
      kind: 'reported_total_drift',
      reported_totals: { min: 530, max: 546, last: 530 },
    })
    expect(bound.trustBound).toBe(false)
  })

  it('at 511 rows the allowance is 5: a 5-row swing binds, the 6-row swing of manifest 6960957 does not', async () => {
    const rows = paged(leaders('futures', 511))
    const within = await evidence('futures', rows, (page) => (page < 15 ? 516 : 511))
    expect(within.bound.trustBound).toBe(true)

    const beyond = await evidence('futures', rows, (page) => (page < 15 ? 517 : 511))
    expect(beyond.bound.trustBound).toBe(false)
  })

  it('reads a board ending on a full page through to the empty page', async () => {
    const { requested, capture, bound } = await evidence(
      'futures',
      paged(leaders('futures', 24)),
      () => 24
    )

    expect(requested).toEqual([1, 2, 3])
    expect(capture.terminationReason).toBe('empty_page')
    expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
  })

  describe('a board ending on a full page, answered past its end without a row array (#1085)', () => {
    // 576 traders = 48 full pages; the worker asks for page 49 (production,
    // 2026-12-13: "upstream 200 ... page=49 ... must contain data.list").
    const board = paged(leaders('futures', 576))
    const without = (shape: 'null' | 'absent') => (page: number, data: Record<string, unknown>) => {
      if (page <= 48) return data
      const rest = { ...data }
      if (shape === 'null') rest.list = null
      else delete rest.list
      return rest
    }

    it.each(['null', 'absent'] as const)(
      'reads a %s row array past the reported total as the empty page that ends the board',
      async (shape) => {
        const { requested, capture, validated, bound } = await evidence(
          'futures',
          board,
          () => 576,
          without(shape)
        )

        expect(requested).toHaveLength(49)
        expect(capture.terminationReason).toBe('empty_page')
        expect(capture.completeness?.row_keys).toEqual({
          observed: 576,
          distinct: 576,
          duplicate: 0,
        })
        expect(validated.valid).toHaveLength(576)
        expect(bound).toMatchObject({ completenessMode: 'exhausted', trustBound: true })
      }
    )

    it('works for the CFD board (data.lists) too', async () => {
      const { capture, bound } = await evidence(
        'cfd',
        paged(leaders('cfd', 24)),
        () => 24,
        (page, data) => (page <= 2 ? data : { ...data, lists: null })
      )
      expect(capture.terminationReason).toBe('empty_page')
      expect(bound.trustBound).toBe(true)
    })

    it('still fails a page inside the reported total that has no row array', async () => {
      await expect(
        evidence(
          'futures',
          board,
          () => 576,
          (page, data) => (page === 20 ? { ...data, list: null } : data)
        )
      ).rejects.toThrow(/must contain data\.list \(data has keys \[.*\]; data\.list is null\)/)
    })

    it('still fails when the total says another page exists', async () => {
      // Page 49 is within ceil(577 / 12) = 49: a missing array there is not the end.
      await expect(evidence('futures', board, () => 577, without('null'))).rejects.toThrow(
        'must contain data.list'
      )
    })

    it('still fails without a usable total, and names the shape it saw', async () => {
      await expect(
        evidence(
          'futures',
          board,
          () => 576,
          (page, data) => (page <= 48 ? data : { page: data.page, pagesize: data.pagesize })
        )
      ).rejects.toThrow('data has keys [page, pagesize]; data.list is absent')
      await expect(
        evidence(
          'futures',
          board,
          () => 576,
          (page, data) => (page <= 48 ? data : null)
        )
      ).rejects.toThrow('data is null; data.list is absent')
      await expect(
        evidence(
          'futures',
          board,
          () => 0,
          (page, data) => (page === 1 ? { ...data, list: null } : data)
        )
      ).rejects.toThrow('must contain data.list')
    })
  })
})
