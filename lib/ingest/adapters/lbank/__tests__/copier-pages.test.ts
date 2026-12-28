/**
 * LBank copier pagination stops at the reported page count (#1718).
 *
 * RAW 2026-12-27 (raw_objects 9164883): total=100, pages=5, size=20, pages
 * 1–5 served 20/20/20/20/7 distinct rows, and page 6 repeated page 5. The old
 * loop kept paging while rows < total and failed on page 7 with a misleading
 * "exceed the reported total".
 */

import { lbankAdapter } from '..'
import type { SourceRow } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import type { RawPage } from '../../../core/types'

const FOLLOWERS = 'https://www.lbank.com/lbk-api/futures-follow-center/trader/stat/v1/followers'

function rows(page: number, count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `LBA****${String(page * 100 + i).padStart(3, '0')}`,
    totalProfit: String(page * 1000 + i),
    totalVol: String(page * 10_000 + i),
    transactionNum: page * 10 + i,
    followDays: i + 1,
  }))
}

/** Serves `counts[p-1]` rows on page p; past the last page it repeats it. */
function session(requests: number[], total: number, counts: number[]): FetchSession {
  const pages = counts.length
  const answer = (url: string) => {
    const current = Number(new URL(url).searchParams.get('current'))
    requests.push(current)
    const served = Math.min(current, pages)
    const json = {
      code: 200,
      data: { total, pages, size: 20, current, records: rows(served, counts[served - 1]) },
    }
    return { status: () => 200, json: async () => json }
  }
  return {
    sourceSlug: 'lbank_futures',
    page: async () => ({ goto: async () => undefined }),
    api: async () => ({
      get: async (url: string) => answer(url),
      post: async (url: string) => answer(url),
    }),
    capture: async () => ({
      first: async () => ({ template: { url: '', method: 'GET', headers: { source: '4' } } }),
      dispose: () => undefined,
    }),
    paced: async <T>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
}

const src = {
  id: 41,
  slug: 'lbank_futures',
  adapter_slug: 'lbank',
  product_type: 'futures',
  leaderboard_url: 'https://www.lbank.com/copy-trading?tab=all',
  currency: 'USDT',
  tf_label_map: {},
  page_size: 20,
  pagination_kind: 'numeric',
  meta: {},
} as unknown as SourceRow

async function collect(s: FetchSession): Promise<RawPage[]> {
  const out: RawPage[] = []
  for await (const page of lbankAdapter.getHistory!(s, src, 'LBA4I67385', 'copiers', null)) {
    out.push(page)
  }
  return out
}

describe('lbank copier pagination', () => {
  it('stops at the reported page count when the rows match the total', async () => {
    const requests: number[] = []
    const pages = await collect(session(requests, 87, [20, 20, 20, 20, 7]))
    expect(pages.map((p) => p.pageIndex)).toEqual([1, 2, 3, 4, 5])
    expect(requests).toEqual([1, 2, 3, 4, 5])
    expect(pages[0].url.startsWith(FOLLOWERS)).toBe(true)
  })

  it('fails with the real cause when the pages end short of the total, without paging past them', async () => {
    const requests: number[] = []
    await expect(collect(session(requests, 100, [20, 20, 20, 20, 7]))).rejects.toThrow(
      'copier list ended at reported page 5 with 87 rows, short of the reported total 100'
    )
    expect(requests).toEqual([1, 2, 3, 4, 5])
  })

  it('still accepts a single full page that matches the total', async () => {
    const requests: number[] = []
    const pages = await collect(session(requests, 20, [20]))
    expect(pages).toHaveLength(1)
    expect(requests).toEqual([1])
  })
})
