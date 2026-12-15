/**
 * 交易所API统一接口
 */

export * from './binance'
export * from './bybit'
export * from './bitget'
export * from './encryption'

export type Exchange =
  | 'binance'
  | 'bybit'
  | 'bitget'
  | 'mexc'
  | 'htx'
  | 'weex'
  | 'coinex'
  | 'okx'
  | 'kucoin'
  | 'gate'

export interface ExchangeConnection {
  id: string
  user_id: string
  exchange: Exchange
  exchange_user_id?: string
  is_active: boolean
  last_sync_at?: string
  last_sync_status?: 'success' | 'error' | 'pending'
  last_sync_error?: string
  created_at: string
  updated_at: string
}

export interface ExchangeCredentials {
  apiKey: string
  apiSecret: string
  passphrase?: string // Bitget 需要
}

export interface Trade {
  id: string
  symbol: string
  side: 'buy' | 'sell'
  quantity: number
  price: number
  fee: number
  pnl?: number
  executed_at: string
  holding_time_days?: number
}
