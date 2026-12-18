/**
 * "View on exchange" URL generation — shared by ExchangeLinksBar and
 * TraderDataSourceLine.
 *
 * CEX: the trader's own copy-trading page on the exchange
 * DEX: explorer / portfolio page for the trader's address
 *
 * Names. One board has two names: the registry slug the ingest side and the
 * trader page use (`btcc_futures`, `bybit_copytrade`, `gate_futures`) and the
 * public name rankings are published under (`btcc`, `bybit`, `gateio`;
 * `arena.sources.meta.legacy_platform`). Callers pass either one, so every
 * template is listed under both.
 *
 * Rules for editing (#1635):
 *  - A URL shape comes from evidence in the repo: an adapter header comment
 *    ("Profile URL: ...") or the address an adapter itself navigates to. Do
 *    not write a shape from memory.
 *  - The trader id is the one stored as the source trader id. A page routed
 *    by another key (HTX userSign, Bitget CFD portfolioId) has no template
 *    until that key reaches the page.
 *  - A source with no trustworthy per-trader page gets no template and a row
 *    in SOURCES_WITHOUT_PROFILE_PAGE with the reason. A listing or home page
 *    is not a substitute: the link says "this trader on the exchange".
 *  - copy-trade.test.ts fails when an active source has neither.
 */

type UrlBuilder = (traderId: string, traderHandle?: string) => string | null

const enc = encodeURIComponent

// --- CEX builders -----------------------------------------------------------

// lib/ingest/adapters/binance/index.ts: "/en/copy-trading/lead-details/{leadPortfolioId} — verified live"
const binanceFutures: UrlBuilder = (id) =>
  `https://www.binance.com/en/copy-trading/lead-details/${enc(id)}?type=um`
const binanceSpot: UrlBuilder = (id) =>
  `https://www.binance.com/en/copy-trading/lead-details/${enc(id)}`

// leaderMark is base64 ("e+EN9W...=="): unencoded, a "+" reads as a space.
const bybitCopyTrade: UrlBuilder = (id) =>
  `https://www.bybit.com/copyTrade/trade-center/detail?leaderMark=${enc(id)}`

const bitget: UrlBuilder = (id) => `https://www.bitget.com/en/copy-trading/trader?id=${enc(id)}`

const okx: UrlBuilder = (id) => `https://www.okx.com/copy-trading/trader/${enc(id)}`

const gateFutures: UrlBuilder = (id) => `https://www.gate.io/strategybot/trader/${enc(id)}`

const xtFutures: UrlBuilder = (id) => `https://www.xt.com/en/copy-trading/trader/${enc(id)}`

/**
 * lib/ingest/adapters/bingx/index.ts detailUrl(): the address the adapter
 * itself opens. A trader id is the account "{uid}_{apiIdentity}"; a bare uid
 * (stored before #711) has no route without its apiIdentity.
 */
const bingx =
  (accountEnum: 'BINGX_SWAP_FUTURES' | 'BINGX_SPOT'): UrlBuilder =>
  (id) => {
    const match = /^([0-9]{1,20})_([0-9]{1,20})$/.exec(id)
    if (!match) return null
    return `https://bingx.com/en/CopyTrading/${match[1]}?accountEnum=${accountEnum}&apiIdentity=${match[2]}`
  }

// lib/ingest/adapters/phemex/index.ts: "Profile URL: /copy-trading/follower-view/home?id={userId}"
const phemex: UrlBuilder = (id) =>
  `https://phemex.com/copy-trading/follower-view/home?id=${enc(id)}`

// lib/ingest/adapters/blofin/index.ts: "/copy-trade/details/{uid}?module=futures" and "?module=spot"
const blofin =
  (module: 'futures' | 'spot'): UrlBuilder =>
  (id) =>
    `https://blofin.com/copy-trade/details/${enc(id)}?module=${module}`

// lib/ingest/adapters/btcc/index.ts: "Profile URL: /en-US/copy-trading/{traderId}"
const btcc: UrlBuilder = (id) => `https://www.btcc.com/en-US/copy-trading/${enc(id)}`

// lib/ingest/adapters/bitunix/index.ts: "Profile URL: /zh-tw/copy-trading/profile/{uid}"
const bitunix: UrlBuilder = (id) => `https://www.bitunix.com/zh-tw/copy-trading/profile/${enc(id)}`

// lib/ingest/adapters/kucoin/index.ts: "Profile URL: /copytrading/trader-profile/{leadConfigId}"
const kucoin: UrlBuilder = (id) => `https://www.kucoin.com/copytrading/trader-profile/${enc(id)}`

// lib/ingest/adapters/bitmart/index.ts: "Profile URL: /en-US/ai/copy-trading/master-detail/{uuid}"
const bitmart: UrlBuilder = (id) =>
  `https://www.bitmart.com/en-US/ai/copy-trading/master-detail/${enc(id)}`

// lib/ingest/adapters/lbank/index.ts: "Profile URL: /copy-trading/lead-trader/{openId}"
const lbank: UrlBuilder = (id) => `https://www.lbank.com/copy-trading/lead-trader/${enc(id)}`

const CEX_URLS: Record<string, UrlBuilder> = {
  binance_futures: binanceFutures,
  binance_spot: binanceSpot,
  bybit_copytrade: bybitCopyTrade,
  bybit: bybitCopyTrade,
  bitget_futures: bitget,
  bitget_spot: bitget,
  okx_futures: okx,
  okx_spot: okx,
  gate_futures: gateFutures,
  gateio: gateFutures,
  bingx_futures: bingx('BINGX_SWAP_FUTURES'),
  bingx: bingx('BINGX_SWAP_FUTURES'),
  bingx_spot: bingx('BINGX_SPOT'),
  phemex_futures: phemex,
  phemex: phemex,
  blofin_futures: blofin('futures'),
  blofin: blofin('futures'),
  blofin_spot: blofin('spot'),
  xt_futures: xtFutures,
  xt: xtFutures,
  btcc_futures: btcc,
  btcc: btcc,
  bitunix_futures: bitunix,
  bitunix: bitunix,
  kucoin_futures: kucoin,
  kucoin: kucoin,
  bitmart_futures: bitmart,
  bitmart: bitmart,
  lbank_futures: lbank,
  lbank: lbank,

  // Names of sources that are retired or predate the registry slugs. Their
  // trader pages no longer resolve; kept so archived rows still build a URL.
  binance: binanceSpot,
  bybit_spot: bybitCopyTrade,
  bitget: bitget,
  okx: okx,
  okx_web3: (id) => `https://www.okx.com/web3/dex/portfolio/${enc(id)}`,
  weex: (id) => `https://www.weex.com/zh-CN/copy-trading/trader/${enc(id)}`,
  etoro: (id, handle) => `https://www.etoro.com/people/${enc(handle || id)}/portfolio`,
}

// --- DEX builders -----------------------------------------------------------

const DEX_URLS: Record<string, UrlBuilder> = {
  hyperliquid: (id) => `https://app.hyperliquid.xyz/explorer/address/${enc(id)}`,
  gmx: (id) => `https://app.gmx.io/#/actions/v2/${enc(id)}`,
  drift: (id) => `https://app.drift.trade/overview?userAccount=${enc(id)}`,
  // Retired sources (see lib/constants/retired-sources.ts).
  dydx: (id) => `https://dydx.trade/portfolio/${enc(id)}`,
  jupiter_perps: (id) => `https://www.jup.ag/perps/${enc(id)}`,
  aevo: (id) => `https://app.aevo.xyz/portfolio/${enc(id)}`,
  vertex: (id) => `https://app.vertexprotocol.com/portfolio/${enc(id)}`,
}

/**
 * Sources with no per-trader page we can link to, and why. Keyed by every name
 * a caller may pass (registry slug and public name). Removing a row means
 * adding a template with repo evidence for its URL shape.
 */
export const SOURCES_WITHOUT_PROFILE_PAGE: Readonly<Record<string, string>> = Object.freeze({
  bybit_mt5:
    'No per-trader page URL is recorded in the repo; only the board https://www.bybit.com/copyMt5/.',
  bitget_cfd:
    'The page is /copy-trading/cfd-trader/{portfolioId}; the trader id is traderUid and portfolioId stays in traders.meta.',
  bitget_bots_futures:
    'The id is a bot strategyId; no public page shape is recorded for a strategy.',
  bitget_bots_spot: 'The id is a bot strategyId; no public page shape is recorded for a strategy.',
  gate_cfd: 'No per-trader TradFi page URL is recorded in the repo; only the board.',
  htx_futures:
    'The page is /copytrading/futures/trader/{userSign}; the trader id is uid. The former uid URL answers 404 (2026-12-17).',
  htx_spot:
    'The page is /copytrading/spot/trader/{userSign}; the trader id is uid and userSign stays in traders.meta.',
  mexc_futures:
    'futures.mexc.com/copy-trading/trader/{uid} redirects to /404 (2026-12-17); no per-trader shape is recorded for www.mexc.com.',
  mexc: 'Public name of mexc_futures.',
  binance_web3_bsc:
    'The wallet page answers an HTTP 202 challenge and its URL shape is not recorded; a wallet address does not fit the copy-trading page.',
  binance_web3: 'Public name of binance_web3_bsc.',
  okx_web3_solana: 'No per-wallet page URL is recorded for web3.okx.com; only the board.',
  toobit_futures: 'Only the board page is recorded; no per-trader page URL.',
  bitfinex: 'Bitfinex has no public per-username page; only the leaderboard.',
  gtrade:
    'No per-trader page is recorded; gains.trade/trading is the visitor’s own trading screen, whatever the query.',
  gains: 'Retired name of gtrade; the same screen, no per-trader page.',
  coinex_futures:
    'The exchange took its copy-trading board offline; the recorded profile URL redirects to the home page (2026-12-17).',
  coinex: 'Public name of coinex_futures.',
  xt_spot: 'Inactive source; no spot per-trader page URL is recorded.',
  paradex: 'Not an arena.sources board; no page URL is recorded.',
})

function build(
  table: Record<string, UrlBuilder>,
  source: string | undefined,
  traderId: string,
  traderHandle?: string
): string | null {
  if (!source || !traderId) return null
  const key = source.toLowerCase()
  if (!Object.prototype.hasOwnProperty.call(table, key)) return null
  return table[key](traderId, traderHandle)
}

/** The trader's copy-trading page on a CEX, or null when there is none. */
export function getCopyTradeUrl(
  source: string | undefined,
  traderId: string,
  traderHandle?: string
): string | null {
  return build(CEX_URLS, source, traderId, traderHandle)
}

/** The trader's explorer / portfolio page on a DEX, or null when there is none. */
export function getDexUrl(source: string | undefined, traderId: string): string | null {
  return build(DEX_URLS, source, traderId)
}

/** Whether a source has a per-trader URL template under this name. */
export function hasProfileUrlTemplate(source: string): boolean {
  const key = source.toLowerCase()
  return (
    Object.prototype.hasOwnProperty.call(CEX_URLS, key) ||
    Object.prototype.hasOwnProperty.call(DEX_URLS, key)
  )
}
