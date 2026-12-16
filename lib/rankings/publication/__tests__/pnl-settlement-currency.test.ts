/**
 * #802: a public PnL carries a currency only when the source itself names it
 * (fixture or endpoint), the reviewed metric contract agrees and the row's
 * registry currency agrees.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  contractPnlCurrency,
  isPnlSettlementCurrency,
  PNL_SETTLEMENT_EVIDENCE,
  verifiedPnlCurrency,
  verifiedRegistryPnlCurrency,
} from '../pnl-settlement-currency'
import { classifyPublishableRow, pnlCurrencyByIdentity } from '../publish-season'
import { getRegisteredMetricSourceContract } from '@/lib/metric-trust'
import type { ScoredTrader } from '../score-traders'

const ADAPTERS = join(__dirname, '../../../ingest/adapters')

function rowsAt(node: unknown, path: readonly string[]): unknown[] {
  if (path.length === 0) return [node]
  const [head, ...rest] = path
  if (head === '*') {
    if (!Array.isArray(node)) throw new Error(`expected an array at '*'`)
    return node.flatMap((item) => rowsAt(item, rest))
  }
  if (node === null || typeof node !== 'object' || !(head in node)) {
    throw new Error(`missing key ${head}`)
  }
  return rowsAt((node as Record<string, unknown>)[head], rest)
}

describe('PNL_SETTLEMENT_EVIDENCE: every entry is backed by the file it names', () => {
  const entries = Object.entries(PNL_SETTLEMENT_EVIDENCE)

  it('is not empty and lists only the four registry currencies', () => {
    expect(entries.length).toBeGreaterThan(0)
    for (const [, evidence] of entries)
      expect(isPnlSettlementCurrency(evidence.currency)).toBe(true)
  })

  it.each(entries)('%s: the source names the currency of its PnL rows', (_slug, evidence) => {
    if (evidence.kind === 'row_field') {
      const payload = JSON.parse(readFileSync(join(ADAPTERS, evidence.fixture), 'utf8'))
      const rows = rowsAt(payload, evidence.rowsPath)
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect((row as Record<string, unknown>)[evidence.currencyKey]).toBe(evidence.currency)
      }
    } else if (evidence.kind === 'field_name') {
      expect(evidence.pnlKey.endsWith(`_${evidence.currency.toLowerCase()}`)).toBe(true)
      const pnlFields = getRegisteredMetricSourceContract(_slug)!.fields.filter(
        (field) => field.metric === 'pnl'
      )
      expect(pnlFields.length).toBeGreaterThan(0)
      for (const field of pnlFields) expect(field.fieldPath).toBe(`[].${evidence.pnlKey}`)
      const payload = JSON.parse(readFileSync(join(ADAPTERS, evidence.fixture), 'utf8'))
      const rows = rowsAt(payload, evidence.rowsPath)
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(Number.isFinite(Number((row as Record<string, unknown>)[evidence.pnlKey]))).toBe(
          true
        )
      }
    } else if (evidence.kind === 'doc') {
      const doc = JSON.parse(readFileSync(join(ADAPTERS, evidence.fixture), 'utf8')) as {
        url: string
        fetched_at_utc: string
        quote: string
      }
      const host = new URL(doc.url).hostname
      expect(host === evidence.officialHost || host.endsWith(`.${evidence.officialHost}`)).toBe(
        true
      )
      expect(Number.isNaN(Date.parse(doc.fetched_at_utc))).toBe(false)
      expect(doc.quote).toMatch(new RegExp(`\\b${evidence.currency}\\b`))
      // At most two sentences, copied verbatim.
      expect(doc.quote.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(2)
    } else {
      expect(readFileSync(join(ADAPTERS, evidence.file), 'utf8')).toContain(evidence.marker)
    }
  })

  it.each(entries)('%s: the reviewed metric contract declares the same PnL currency', (slug, e) => {
    expect(contractPnlCurrency(slug)).toBe(e.currency)
    expect(verifiedRegistryPnlCurrency(slug)).toBe(e.currency)
  })

  it('pins the verified set; a new source needs its own reviewed evidence', () => {
    expect(
      Object.fromEntries(entries.map(([slug, evidence]) => [slug, evidence.currency]))
    ).toEqual({
      binance_futures: 'USDT',
      kucoin_futures: 'USDT',
      mexc_futures: 'USDT',
      okx_futures: 'USDT',
      okx_spot: 'USDT',
      bitfinex: 'USD',
      gtrade: 'USD',
      gmx: 'USD',
    })
  })
})

/**
 * 2026-12-01 public board probe (one unauthenticated request per source, see
 * each fixture's `capture`): the PnL rows of these boards name no unit, and no
 * request asks for one, so they stay unverified. A row-level currency key
 * appearing here later is the signal to review the source for
 * PNL_SETTLEMENT_EVIDENCE.
 */
const UNIT_KEYS = [
  'currency',
  'ccy',
  'settleCoin',
  'settle',
  'quoteCoin',
  'marginCoin',
  'coin',
  'asset',
  'unit',
]
const PROBE = 'board-pnl-currency-probe-20261201.json'
const UNVERIFIED_PROBES: ReadonlyArray<[slug: string, adapterDir: string]> = [
  ['binance_spot', 'binance'],
  ['bybit_mt5', 'bybit-mt5'],
  ['bitget_futures', 'bitget'],
  ['bitget_spot', 'bitget'],
  ['bitget_cfd', 'bitget'],
  ['gate_futures', 'gate'],
  ['gate_cfd', 'gate'],
  ['htx_futures', 'htx'],
  ['htx_spot', 'htx'],
  ['blofin_futures', 'blofin'],
  ['blofin_spot', 'blofin'],
  ['btcc_futures', 'btcc'],
  ['bitunix_futures', 'bitunix'],
  ['lbank_futures', 'lbank'],
  ['toobit_futures', 'toobit'],
  ['xt_futures', 'xt'],
  ['phemex_futures', 'phemex'],
  ['hyperliquid', 'hyperliquid'],
  ['okx_web3_solana', 'okx-web3'],
  ['binance_web3_bsc', 'binance-web3'],
]

interface ProbeBoard {
  capture: { source: string; url: string; http_status: number }
  rows_path: string[]
  pnl_key: string
  payload: unknown
}

function probeBoard(slug: string, adapterDir: string): ProbeBoard {
  const doc = JSON.parse(
    readFileSync(join(ADAPTERS, adapterDir, '__tests__/fixtures', PROBE), 'utf8')
  ) as { boards: ProbeBoard[] }
  const board = doc.boards.find((b) => b.capture.source === slug)
  if (!board) throw new Error(`no probe board for ${slug}`)
  return board
}

describe('public board probe: PnL rows that do not name their unit', () => {
  it.each(UNVERIFIED_PROBES)('%s: PnL rows carry no unit and stay unverified', (slug, dir) => {
    const board = probeBoard(slug, dir)
    expect(board.capture.http_status).toBe(200)
    expect(new URL(board.capture.url).search).not.toMatch(/(currency|ccy|settle|coin)=/i)
    const rows = rowsAt(board.payload, board.rows_path.length ? [...board.rows_path, '*'] : ['*'])
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows as Record<string, unknown>[]) {
      expect(row).toHaveProperty(board.pnl_key)
      // lbank's `asset` is a balance number, not a unit: only a code counts.
      for (const key of UNIT_KEYS) expect(String(row[key] ?? '')).not.toMatch(/^[A-Za-z]{2,6}$/)
    }
    expect(verifiedRegistryPnlCurrency(slug)).toBeNull()
  })

  it('bitget: the PnL item only carries the display glyph "$", not a settlement code', () => {
    for (const slug of ['bitget_futures', 'bitget_spot', 'bitget_cfd']) {
      const rows = rowsAt(probeBoard(slug, 'bitget').payload, ['data', 'rows', '*'])
      for (const row of rows as Array<{ itemVoList: Array<Record<string, unknown>> }>) {
        // futures PnL is total_income; spot/cfd boards call it total_profit.
        const income = row.itemVoList.find((item) =>
          ['total_income', 'total_profit'].includes(String(item.showColumnCode))
        )
        expect(income?.quoteCoinSymbol).toBe('$')
        expect(isPnlSettlementCurrency(income?.quoteCoinSymbol)).toBe(false)
      }
    }
  })

  it('gtrade: total_pnl_usd is USD converted from collateral units, not total_pnl', () => {
    const rows = rowsAt(probeBoard('gtrade', 'gtrade').payload, ['*']) as Array<
      Record<string, number>
    >
    for (const row of rows) expect(row.total_pnl_usd).not.toBe(row.total_pnl)
    expect(contractPnlCurrency('gtrade')).toBe('USD')
    expect(verifiedPnlCurrency({ registrySlugs: ['gtrade'], rowCurrency: 'USD' })).toBe('USD')
    // Until the registry row is moved to USD (#1341 migration) nothing is shown.
    expect(verifiedPnlCurrency({ registrySlugs: ['gtrade'], rowCurrency: 'USDC' })).toBeNull()
  })

  it('gmx: the 1e30 board amounts are USD; nothing is shown until the registry row is USD', () => {
    expect(contractPnlCurrency('gmx')).toBe('USD')
    expect(verifiedPnlCurrency({ registrySlugs: ['gmx'], rowCurrency: 'USD' })).toBe('USD')
    expect(verifiedPnlCurrency({ registrySlugs: ['gmx'], rowCurrency: 'USDC' })).toBeNull()
  })

  it('phemex: "USD" sits only on copier/profit-share objects, never on the trader PnL', () => {
    const rows = rowsAt(probeBoard('phemex_futures', 'phemex').payload, ['data', 'rows', '*'])
    for (const row of rows as Array<Record<string, unknown>>) {
      const copy = row.copyTradeData as Record<string, { currency?: string }>
      expect(copy.copierRealizedPnl90d?.currency).toBe('USD')
      expect(typeof row.pnl90d).toBe('string')
    }
    expect(contractPnlCurrency('phemex_futures')).toBe('USDT')
  })
})

describe('verifiedRegistryPnlCurrency', () => {
  it.each([
    // Contract says USDT; no board payload or official document names the unit.
    'binance_spot',
    // USDx and USDC sources: the unit is only in an adapter comment.
    'bybit_mt5',
    'gate_cfd',
    'hyperliquid',
    // ROI-only contract.
    'bybit_copytrade',
    'unknown_source',
    'toString',
  ])('%s is not verified', (slug) => {
    expect(verifiedRegistryPnlCurrency(slug)).toBeNull()
  })
})

describe('verifiedPnlCurrency', () => {
  it('needs the row currency to equal the verified one', () => {
    expect(verifiedPnlCurrency({ registrySlugs: ['okx_futures'], rowCurrency: 'USDT' })).toBe(
      'USDT'
    )
    expect(verifiedPnlCurrency({ registrySlugs: ['bitfinex'], rowCurrency: 'USD' })).toBe('USD')
    // The registry row still says USDT (repo seed): no unit is shown.
    expect(verifiedPnlCurrency({ registrySlugs: ['bitfinex'], rowCurrency: 'USDT' })).toBeNull()
    expect(verifiedPnlCurrency({ registrySlugs: ['okx_futures'], rowCurrency: null })).toBeNull()
  })

  it('needs every registry slug of the alias verified with one currency', () => {
    expect(
      verifiedPnlCurrency({ registrySlugs: ['okx_futures', 'okx_spot'], rowCurrency: 'USDT' })
    ).toBe('USDT')
    expect(
      verifiedPnlCurrency({
        registrySlugs: ['okx_futures', 'binance_spot'],
        rowCurrency: 'USDT',
      })
    ).toBeNull()
    expect(
      verifiedPnlCurrency({ registrySlugs: ['okx_futures', 'bitfinex'], rowCurrency: 'USDT' })
    ).toBeNull()
    expect(verifiedPnlCurrency({ registrySlugs: [], rowCurrency: 'USDT' })).toBeNull()
  })
})

describe('pnlCurrencyByIdentity (publication evidence -> written pnl_currency)', () => {
  const row = (platform: string, traderKey: string, currency: string) =>
    ({ platform, trader_key: traderKey, currency }) as never

  it('keys only verified rows by alias and trader', () => {
    const map = pnlCurrencyByIdentity({
      aliases: [
        { source: 'okx', registry_slugs: ['okx_futures'] },
        { source: 'binance_spot', registry_slugs: ['binance_spot'] },
        { source: 'bitfinex', registry_slugs: ['bitfinex'] },
      ] as never,
      freshScoreRows: [
        row('okx', 'a', 'USDT'),
        row('okx', 'b', 'USDC'),
        row('binance_spot', 'c', 'USDT'),
        row('bitfinex', 'd', 'USD'),
        row('no_alias', 'e', 'USDT'),
      ],
    })
    expect(Object.fromEntries(map)).toEqual({
      'okx\u0000a': 'USDT',
      'bitfinex\u0000d': 'USD',
    })
  })
})

describe('classifyPublishableRow', () => {
  it('leaves pnl_currency to the publication (null until the evidence sets it)', () => {
    const trader = {
      source: 'okx',
      source_trader_id: 't1',
      arena_score: 70,
      roi: 12,
      pnl: 82_200,
      win_rate: null,
      max_drawdown: null,
      followers: 0,
      copiers: null,
      trades_count: null,
      handle: null,
      avatar_url: null,
      score_completeness: 'minimal',
      metrics_estimated: false,
      is_outlier: false,
    } as unknown as ScoredTrader
    const verdict = classifyPublishableRow(trader, 'roi_pnl')
    expect(verdict).toMatchObject({ row: { pnl: 82_200, pnl_currency: null } })
  })
})
