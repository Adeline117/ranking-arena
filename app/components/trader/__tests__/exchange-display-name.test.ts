import { exchangeDisplayName, knownExchangeName } from '../exchange-display-name'
import { EXCHANGE_NAMES } from '@/lib/constants/exchanges'

describe('exchange display name (#825)', () => {
  it('uses the configured name of a public source key', () => {
    expect(knownExchangeName('binance_futures')).toBe(EXCHANGE_NAMES.binance_futures)
    expect(knownExchangeName('BLOFIN')).toBe(EXCHANGE_NAMES.blofin)
  })

  it('maps a serving slug to its public exchange instead of showing the slug', () => {
    expect(exchangeDisplayName('blofin_futures')).toBe(EXCHANGE_NAMES.blofin)
    expect(exchangeDisplayName('bybit_copytrade')).toBe(EXCHANGE_NAMES.bybit)
    expect(exchangeDisplayName('gate_futures')).toBe(EXCHANGE_NAMES.gateio)
    expect(exchangeDisplayName('binance_web3_bsc')).toBe(EXCHANGE_NAMES.binance_web3)
  })

  it('never returns an internal slug for an unknown source', () => {
    expect(knownExchangeName('zzz_unknown')).toBeNull()
    expect(exchangeDisplayName('zzz_unknown')).toBe('Zzz Unknown')
    expect(exchangeDisplayName(null)).toBeNull()
  })
})
