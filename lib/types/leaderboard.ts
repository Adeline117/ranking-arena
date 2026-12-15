/**
 * 平台标识与交易品类映射。
 *
 * `Platform` 用于榜单接口的入参校验；`PLATFORM_CATEGORY` 把带市场类型的
 * 平台标识映射到合约 / 现货 / 链上三类，供榜单分类页签使用。
 */

// ============================================
// Platform & Market Type Definitions
// ============================================

/** All supported platforms (CEX + DEX + Data Sources) */
export const PLATFORMS = [
  // CEX
  'binance',
  'bybit',
  'bitget',
  'mexc',
  'coinex',
  'okx',
  'kucoin',
  'bitmart',
  'phemex',
  'htx',
  'weex',
  'bingx',
  'gateio',
  'xt',
  'lbank',
  'blofin',
  // DEX / On-chain / Perp
  'gmx',
  'dydx',
  'hyperliquid',
  'gains',
  // Data/Intelligence (enrichment only)
  'nansen',
  'dune',
  // Dune on-chain leaderboards
  'dune_gmx',
  'dune_hyperliquid',
  'dune_uniswap',
  'dune_defi',
  // Wallet (mapped/degraded)
  'okx_wallet',
] as const

export type Platform = (typeof PLATFORMS)[number]

/** Trading category */
export type TradingCategory = 'futures' | 'spot' | 'onchain'

/**
 * Granular platform identifiers (combines platform + market type).
 */
export const GRANULAR_PLATFORMS = [
  'binance_futures',
  'binance_spot',
  'binance_web3',
  'bybit',
  'bybit_mt5',
  'bitget_futures',
  'bitget_spot',
  'bitget_cfd',
  'bitget_bots_futures',
  'bitget_bots_spot',
  'mexc',
  'coinex',
  'okx',
  'okx_futures',
  'okx_web3',
  'okx_web3_solana',
  'okx_wallet',
  'kucoin',
  'gmx',
  'gtrade',
  'dydx',
  'hyperliquid',
  'bitmart',
  'bitmart_futures',
  'phemex',
  'htx',
  'htx_futures',
  'htx_spot',
  'weex',
  'bingx',
  'gateio',
  'gate_cfd',
  'xt',
  'xt_spot',
  'pionex',
  'kwenta',
  'mux',
  'gains',
  'lbank',
  'blofin',
  'blofin_spot',
  'bybit_spot',
  'jupiter_perps',
  'aevo',
  'etoro',
  'drift',
  'bitunix',
  'btcc',
  'bitfinex',
  'toobit',
  'toobit_futures',
  'web3_bot',
  'crypto_com',
  // Dune on-chain leaderboards
  'dune_gmx',
  'dune_hyperliquid',
  'dune_uniswap',
  'dune_defi',
  // New platforms (Wave 2)
  'woox',
  'polymarket',
  'copin',
  'okx_spot',
  'paradex',
  'vertex',
  'apex_pro',
  'rabbitx',
  'synthetix',
  'perpetual_protocol',
  'bingx_spot',
] as const

export type GranularPlatform = (typeof GRANULAR_PLATFORMS)[number]

/** Platform -> category mapping (for granular platform IDs) */
export const PLATFORM_CATEGORY: Record<GranularPlatform, TradingCategory> = {
  binance_futures: 'futures',
  binance_spot: 'spot',
  binance_web3: 'onchain',
  bybit: 'futures',
  bybit_mt5: 'futures',
  bitget_futures: 'futures',
  bitget_spot: 'spot',
  bitget_cfd: 'futures',
  bitget_bots_futures: 'futures',
  bitget_bots_spot: 'spot',
  mexc: 'futures',
  coinex: 'futures',
  okx: 'futures',
  okx_futures: 'futures',
  okx_web3: 'onchain',
  okx_web3_solana: 'onchain',
  okx_wallet: 'onchain',
  kucoin: 'futures',
  gmx: 'onchain',
  gtrade: 'onchain',
  dydx: 'onchain',
  hyperliquid: 'onchain',
  bitmart: 'futures',
  bitmart_futures: 'futures',
  phemex: 'futures',
  htx: 'futures',
  htx_futures: 'futures',
  htx_spot: 'spot',
  weex: 'futures',
  bingx: 'futures',
  gateio: 'futures',
  gate_cfd: 'futures',
  xt: 'futures',
  xt_spot: 'spot',
  pionex: 'futures',
  kwenta: 'onchain',
  gains: 'onchain',
  mux: 'onchain',
  lbank: 'futures',
  blofin: 'futures',
  blofin_spot: 'spot',
  bybit_spot: 'spot',
  jupiter_perps: 'onchain',
  aevo: 'onchain',
  etoro: 'spot',
  drift: 'onchain',
  bitunix: 'futures',
  btcc: 'futures',
  bitfinex: 'futures',
  toobit: 'futures',
  toobit_futures: 'futures',
  web3_bot: 'onchain',
  crypto_com: 'futures',
  // Dune on-chain leaderboards
  dune_gmx: 'onchain',
  dune_hyperliquid: 'onchain',
  dune_uniswap: 'spot',
  dune_defi: 'onchain',
  // New platforms (Wave 2)
  woox: 'futures',
  polymarket: 'onchain',
  copin: 'onchain',
  okx_spot: 'spot',
  bingx_spot: 'spot',
  paradex: 'onchain',
  vertex: 'onchain',
  apex_pro: 'onchain',
  rabbitx: 'onchain',
  synthetix: 'onchain',
  perpetual_protocol: 'onchain',
}
