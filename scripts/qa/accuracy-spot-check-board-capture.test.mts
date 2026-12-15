/**
 * Board-mode completeness against the REAL adapter capture shapes (issue
 * #989): the adapter's own `captureLeaderboard` runs over a canned session
 * (no network), and the tool's `boardCaptureFacts` + `boardReadComplete` judge
 * the capture it returns. Guards the gap a unit test on hand-built capture
 * objects cannot see: which field of the real capture carries the board total.
 *
 *   node --import tsx --test scripts/qa/accuracy-spot-check-board-capture.test.mts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { RankingTimeframe, SourceRow } from '../../lib/ingest/core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../lib/ingest/fetch/types'
import { binanceWeb3Adapter } from '../../lib/ingest/adapters/binance-web3/index'
import { bitgetAdapter } from '../../lib/ingest/adapters/bitget/index'
import { kucoinAdapter } from '../../lib/ingest/adapters/kucoin/index'
import { mexcAdapter } from '../../lib/ingest/adapters/mexc/index'
import {
  PLATFORM_CATALOG,
  boardCaptureFacts,
  boardReadComplete,
} from './accuracy-spot-check-core.mjs'

type Answer = { status: number; json: unknown }
type Responder = (template: ReplayRequestTemplate) => Answer

/** A FetchSession that answers from `respond` and never touches a network. */
function cannedSession(slug: string, respond: Responder): FetchSession {
  const page = {
    goto: async () => null,
    waitForLoadState: async () => undefined,
    url: () => 'https://example.invalid/',
  }
  return {
    sourceSlug: slug,
    page: async () => page,
    pageFetch: async (template: ReplayRequestTemplate) => respond(template),
    paced: <T,>(fn: () => Promise<T>) => fn(),
  } as unknown as FetchSession
}

function sourceRow(platform: string): SourceRow {
  const entry = PLATFORM_CATALOG.find((e) => e.platform === platform)
  assert.ok(entry, platform)
  return {
    id: 0,
    slug: entry.slug,
    product_type: entry.productType,
    adapter_slug: entry.adapter,
    leaderboard_url: null,
    timeframes_native: [7, 30, 90],
    tf_label_map: {},
    currency: 'USDT',
    page_size: null,
    rate_budget_ms: 0,
    meta: { ...entry.meta },
  } as unknown as SourceRow
}

function verdict(platform: string, capture: unknown) {
  const entry = PLATFORM_CATALOG.find((e) => e.platform === platform)
  const facts = boardCaptureFacts(capture)
  return {
    facts,
    read: boardReadComplete({
      ...facts,
      partialCoverage: entry && 'boardPartial' in entry ? entry.boardPartial : null,
    }),
  }
}

// ── bitget_spot / bitget_cfd: declared reported_total_drift ──

function bitgetBoard(pages: number[], maxShowSizes: number): Responder {
  let next = 0
  return (template) => {
    const pageNo = Number((template.body as { pageNo: number }).pageNo)
    const count = pages[pageNo - 1] ?? 0
    const rows = Array.from({ length: count }, () => {
      next += 1
      return {
        traderUid: `b0${next.toString(16).padStart(18, '0')}`,
        portfolioId: String(1_400_000_000_000_000_000n + BigInt(next)),
      }
    })
    return {
      status: 200,
      json: { code: '200', data: { rows, totals: rows.length, nextFlag: count > 0, maxShowSizes } },
    }
  }
}

for (const platform of ['bitget_spot', 'bitget_cfd']) {
  test(`${platform}: two pages of 30 then an empty page, 5,416 reported, is not read whole`, async () => {
    const capture = await bitgetAdapter.captureLeaderboard!(
      cannedSession(platform, bitgetBoard([30, 30, 0], 5416)),
      sourceRow(platform),
      30 as RankingTimeframe
    )
    // The shape that hid the total: a natural ending, every per-page report cleared.
    assert.equal(capture.terminationReason, 'empty_page')
    assert.deepEqual(
      capture.sourcePages.map((page) => page.sourceReports.population.state),
      ['not_reported', 'not_reported', 'not_reported']
    )
    const { facts, read } = verdict(platform, capture)
    assert.equal(facts.reportedTotal, 5416)
    assert.equal(facts.sourceRows, 60)
    assert.equal(read.complete, false)
    assert.match(read.reason ?? '', /after 60 rows.*reports 5416/)
  })

  test(`${platform}: read to the reported total is read whole`, async () => {
    const capture = await bitgetAdapter.captureLeaderboard!(
      cannedSession(platform, bitgetBoard([30, 30, 16, 0], 76)),
      sourceRow(platform),
      30 as RankingTimeframe
    )
    const { facts, read } = verdict(platform, capture)
    assert.equal(facts.reportedTotal, 76)
    assert.equal(facts.sourceRows, 76)
    assert.deepEqual(read, { complete: true, reason: null })
  })
}

// ── mexc: declared reported_total_drift, plus the AI roster request ──

function mexcBoard(pages: number[], total: number): Responder {
  let next = 0
  return (template) => {
    const url = new URL(template.url)
    if (url.pathname.endsWith('/traders/ai')) {
      return { status: 200, json: { code: 0, success: true, data: { traders: [] } } }
    }
    const count = pages[Number(url.searchParams.get('page')) - 1] ?? 0
    const content = Array.from({ length: count }, () => ({ uid: String((next += 1)) }))
    return { status: 200, json: { code: 0, success: true, data: { content, total } } }
  }
}

test('mexc: two full pages then an empty page, 7,100 reported, is not read whole', async () => {
  const capture = await mexcAdapter.captureLeaderboard!(
    cannedSession('mexc', mexcBoard([100, 100, 0], 7100)),
    sourceRow('mexc'),
    7 as RankingTimeframe
  )
  assert.equal(capture.terminationReason, 'empty_page')
  assert.ok(capture.sourcePages.every((page) => page.sourceReports.population.state !== 'reported'))
  const { facts, read } = verdict('mexc', capture)
  assert.equal(facts.reportedTotal, 7100)
  assert.equal(facts.sourceRows, 200)
  assert.equal(read.complete, false)
})

test('mexc: read to the reported total is read whole', async () => {
  const capture = await mexcAdapter.captureLeaderboard!(
    cannedSession('mexc', mexcBoard([100, 100, 40], 240)),
    sourceRow('mexc'),
    7 as RankingTimeframe
  )
  const { read } = verdict('mexc', capture)
  assert.deepEqual(read, { complete: true, reason: null })
})

// ── kucoin: total mode (per-page population) ──

function kucoinBoard(pages: number[], totalNum: number): Responder {
  let next = 0
  return (template) => {
    const currentPage = Number((template.body as { currentPage: number }).currentPage)
    const count = pages[currentPage - 1] ?? 0
    const items = Array.from({ length: count }, () => ({ leadConfigId: (next += 1) }))
    return {
      status: 200,
      json: { success: true, data: { items, totalNum, totalPage: Math.ceil(totalNum / 100) } },
    }
  }
}

test('kucoin: the per-page total decides; a board cut short of it is not read whole', async () => {
  const whole = await kucoinAdapter.captureLeaderboard!(
    cannedSession('kucoin', kucoinBoard([100, 5], 105)),
    sourceRow('kucoin'),
    30 as RankingTimeframe
  )
  assert.deepEqual(verdict('kucoin', whole).read, { complete: true, reason: null })

  const short = await kucoinAdapter.captureLeaderboard!(
    cannedSession('kucoin', kucoinBoard([100, 0], 105)),
    sourceRow('kucoin'),
    30 as RankingTimeframe
  ).catch((error: { capture?: unknown }) => error.capture)
  const cut = verdict('kucoin', short)
  assert.equal(cut.facts.reportedTotal, 105)
  assert.equal(cut.read.complete, false)
})

// ── binance_web3: reports a page count, not a row total; uses global fetch ──

test('binance_web3: completeness is checked against the reported page count', async () => {
  const realFetch = globalThis.fetch
  const board = (pagesReported: number, served: number) =>
    (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const pageNo = Number(url.searchParams.get('pageNo'))
      const size = Number(url.searchParams.get('pageSize'))
      const rows =
        pageNo <= served
          ? Array.from({ length: size - 1 }, (_, i) => ({
              address: `0x${(pageNo * 1000 + i).toString(16).padStart(40, '0')}`,
            }))
          : []
      return new Response(
        JSON.stringify({
          code: '000000',
          data: { data: rows, pages: pagesReported, size, current: pageNo },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch
  try {
    globalThis.fetch = board(3, 3)
    const whole = await binanceWeb3Adapter.captureLeaderboard!(
      cannedSession('binance_web3', () => ({ status: 500, json: null })),
      sourceRow('binance_web3'),
      7 as RankingTimeframe
    )
    const done = verdict('binance_web3', whole)
    assert.equal(done.facts.reportedTotal, null)
    assert.equal(done.facts.reportedPageCount, 3)
    assert.equal(done.facts.pagesRead, 3)
    assert.deepEqual(done.read, { complete: true, reason: null })

    // 20 pages reported, an empty page answered at page 3.
    globalThis.fetch = board(20, 2)
    const cut = await binanceWeb3Adapter.captureLeaderboard!(
      cannedSession('binance_web3', () => ({ status: 500, json: null })),
      sourceRow('binance_web3'),
      7 as RankingTimeframe
    ).catch((error: { capture?: unknown }) => error.capture)
    const short = verdict('binance_web3', cut)
    assert.equal(short.facts.reportedPageCount, 20)
    assert.equal(short.read.complete, false)
  } finally {
    globalThis.fetch = realFetch
  }
})
