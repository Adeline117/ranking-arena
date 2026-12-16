/**
 * Verified settlement currency of a published ranking PnL (#802).
 *
 * `public.leaderboard_ranks.pnl` is the source's native PnL number. Before
 * #802 the public view carried no unit, so the website either hid it or
 * labelled every value "$". The scoring worker now writes
 * `leaderboard_ranks.pnl_currency` (20261130224628) in the same row as the
 * pnl, and only when three independent records agree:
 *
 *   1. settlement evidence below — a reviewed entry naming the adapter test
 *      fixture (or endpoint template) in which the source itself states the
 *      unit of the PnL payload. `__tests__/pnl-settlement-currency.test.ts`
 *      re-reads every named file and fails when the marker is absent or
 *      names another currency;
 *   2. the reviewed metric contract (`lib/metric-trust.ts`): every PnL field
 *      of the source declares exactly that one currency;
 *   3. the row's registry currency (`arena.sources.currency`, carried on every
 *      publication score row).
 *
 * Rule 1b (owner, 2026-12-01): when the source's own payload names no unit,
 * an official product document on the exchange's own domain that states the
 * currency the board's product settles in may stand in for (1). It still needs
 * (2) and (3); third-party sites, blogs, comments and UI glyphs (bitget's "$")
 * are not evidence.
 *
 * An alias (public `source`) that groups several registry slugs is verified
 * only when every slug is. Anything else is NULL: the website shows the PnL as
 * unknown ("—" + pnlCurrencyUnverified) instead of guessing a unit. A source
 * without its own currency marker (the adapter only documents the unit in a
 * comment, or the marker sits on another surface such as positions) is not
 * verified, however plausible the unit is.
 */

import { getRegisteredMetricSourceContract } from '@/lib/metric-trust'
import { isPnlSettlementCurrency, type PnlSettlementCurrency } from '@/lib/utils/pnl-currency'

// Units a public PnL may be labelled with (equal to the arena.sources CHECK);
// shared with the website readers.
export {
  isPnlSettlementCurrency,
  PNL_SETTLEMENT_CURRENCIES,
  type PnlSettlementCurrency,
} from '@/lib/utils/pnl-currency'

/**
 * Where the source states the PnL unit. Paths are relative to
 * lib/ingest/adapters/.
 *   - row_field: every row of the board payload that carries the PnL has
 *     `currencyKey` equal to the currency (`rowsPath` segments, '*' = each
 *     array element).
 *   - endpoint: the adapter's board request names the unit
 *     (`marker` occurs verbatim in `file`).
 *   - field_name: every board row's PnL key itself names the unit.
 */
export type PnlSettlementEvidence =
  | {
      kind: 'row_field'
      currency: PnlSettlementCurrency
      fixture: string
      rowsPath: readonly string[]
      currencyKey: string
    }
  | {
      kind: 'endpoint'
      currency: PnlSettlementCurrency
      file: string
      marker: string
    }
  /**
   * The PnL key of every board row names its unit (`total_pnl_usd`): the
   * source labels the value itself, and the reviewed contract reads exactly
   * that key. `pnlKey` ends in `_<currency>` (lower case).
   */
  | {
      kind: 'field_name'
      currency: PnlSettlementCurrency
      fixture: string
      rowsPath: readonly string[]
      pnlKey: string
    }
  /**
   * Rule 1b: `fixture` snapshots an official document (url, fetched_at_utc,
   * verbatim `quote`); the url's host is `officialHost` or a subdomain of it
   * and the quote names the currency.
   */
  | {
      kind: 'doc'
      currency: PnlSettlementCurrency
      fixture: string
      officialHost: string
    }

/**
 * Reviewed per registry slug. Adding a source requires a fixture (or endpoint)
 * in which the source names the unit of the PnL rows themselves.
 */
export const PNL_SETTLEMENT_EVIDENCE: Readonly<Record<string, PnlSettlementEvidence>> =
  Object.freeze({
    // TradePilot board: each leader row carries `"currency": "USDT"` next to
    // thirtyDayPnl.
    kucoin_futures: {
      kind: 'row_field',
      currency: 'USDT',
      fixture: 'kucoin/__tests__/fixtures/leaderboard-p1.json',
      rowsPath: ['data', 'items', '*'],
      currencyKey: 'currency',
    },
    // traders v2 board: each row carries `"currency": "USDT"` next to pnl.
    mexc_futures: {
      kind: 'row_field',
      currency: 'USDT',
      fixture: 'mexc/__tests__/fixtures/traders-v2-p1.json',
      rowsPath: ['data', 'content', '*'],
      currencyKey: 'currency',
    },
    // public-lead-traders (instType=SWAP): each rank row carries `"ccy":
    // "USDT"`; the adapter documents pnl as a USDT string (okx/parsers.ts).
    okx_futures: {
      kind: 'row_field',
      currency: 'USDT',
      fixture: 'okx/__tests__/fixtures/board-capture-swap.json',
      rowsPath: ['pages', '*', 'data', '*', 'ranks', '*'],
      currencyKey: 'ccy',
    },
    okx_spot: {
      kind: 'row_field',
      currency: 'USDT',
      fixture: 'okx/__tests__/fixtures/board-capture-spot.json',
      rowsPath: ['pages', '*', 'data', '*', 'ranks', '*'],
      currencyKey: 'ccy',
    },
    // Rule 1b: the board rows name no unit (board-pnl-currency-probe-20261201),
    // but Binance's own copy-trading rules state the futures product only
    // trades USDT contracts.
    binance_futures: {
      kind: 'doc',
      currency: 'USDT',
      fixture: 'binance/__tests__/fixtures/pnl-currency-doc-20261201.json',
      officialHost: 'binance.com',
    },
    // The board's PnL is total_pnl_usd: the indexer converts each trade's
    // realized PnL from its collateral (DAI / USDC / ETH) at that trade's
    // collateralPriceUsd (total_pnl stays in collateral units). The profile
    // replay reproduces it exactly (gtrade/__tests__/parsers.test.ts).
    gtrade: {
      kind: 'field_name',
      currency: 'USD',
      fixture: 'gtrade/__tests__/fixtures/leaderboard-all.json',
      rowsPath: ['90', '*'],
      pnlKey: 'total_pnl_usd',
    },
    // Rule 1b: GMX v2 keeps every USD amount as 30-decimal fixed point;
    // realizedPnl and its fee/impact components are such amounts, so the
    // board PnL is USD whatever the position's collateral token (#1369).
    gmx: {
      kind: 'doc',
      currency: 'USD',
      fixture: 'gmx/__tests__/fixtures/pnl-currency-doc-20261216.json',
      officialHost: 'docs.gmx.io',
    },
    // plu_diff rankings are requested per quote currency: `…:tGLOBAL:USD/hist`.
    bitfinex: {
      kind: 'endpoint',
      currency: 'USD',
      file: 'bitfinex/index.ts',
      marker: '${symbol}:USD/hist',
    },
  })

/** The one currency every PnL field of the reviewed contract declares, else null. */
export function contractPnlCurrency(registrySlug: string): PnlSettlementCurrency | null {
  const contract = getRegisteredMetricSourceContract(registrySlug)
  if (!contract) return null
  const currencies = new Set<string>()
  let pnlFields = 0
  for (const field of contract.fields) {
    if (field.metric !== 'pnl') continue
    pnlFields += 1
    for (const currency of field.currencies) currencies.add(currency)
  }
  if (pnlFields === 0 || currencies.size !== 1) return null
  const [currency] = currencies
  return isPnlSettlementCurrency(currency) ? currency : null
}

/** The verified currency of one registry slug (evidence ∧ contract), else null. */
export function verifiedRegistryPnlCurrency(registrySlug: string): PnlSettlementCurrency | null {
  const evidence = Object.prototype.hasOwnProperty.call(PNL_SETTLEMENT_EVIDENCE, registrySlug)
    ? PNL_SETTLEMENT_EVIDENCE[registrySlug]
    : undefined
  if (!evidence) return null
  return contractPnlCurrency(registrySlug) === evidence.currency ? evidence.currency : null
}

/**
 * The currency to write next to one published pnl: every registry slug of the
 * row's alias is verified with the same currency, and the row's registry
 * currency equals it. Otherwise null.
 */
export function verifiedPnlCurrency(input: {
  registrySlugs: readonly string[]
  rowCurrency: string | null | undefined
}): PnlSettlementCurrency | null {
  if (input.registrySlugs.length === 0) return null
  let verified: PnlSettlementCurrency | null = null
  for (const slug of input.registrySlugs) {
    const currency = verifiedRegistryPnlCurrency(slug)
    if (currency === null) return null
    if (verified !== null && verified !== currency) return null
    verified = currency
  }
  return verified !== null && input.rowCurrency === verified ? verified : null
}
