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
      kucoin_futures: 'USDT',
      mexc_futures: 'USDT',
      okx_futures: 'USDT',
      okx_spot: 'USDT',
      bitfinex: 'USD',
    })
  })
})

describe('verifiedRegistryPnlCurrency', () => {
  it.each([
    // Contract says USDT, but no board payload names the unit.
    'binance_futures',
    // USDx and USDC sources: the unit is only in an adapter comment.
    'bybit_mt5',
    'gate_cfd',
    'gmx',
    'hyperliquid',
    // Contract USDC, field named total_pnl_usd: contradictory, never verified.
    'gtrade',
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
        registrySlugs: ['okx_futures', 'binance_futures'],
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
        { source: 'binance_futures', registry_slugs: ['binance_futures'] },
        { source: 'bitfinex', registry_slugs: ['bitfinex'] },
      ] as never,
      freshScoreRows: [
        row('okx', 'a', 'USDT'),
        row('okx', 'b', 'USDC'),
        row('binance_futures', 'c', 'USDT'),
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
