import { publicTraderName } from '../public-trader-name'

describe('publicTraderName (#1509)', () => {
  it('replaces an exchange-masked e-mail with the exchange and id tail', () => {
    expect(publicTraderName('ama***@gmail.com', 'kucoin', '1020034')).toBe('KuCoin #020034')
  })

  it('replaces a masked UID and an unregistered placeholder', () => {
    expect(publicTraderName('*******277', 'binance_futures', '4410277')).toBe('Binance #410277')
    expect(publicTraderName('中台未注册用户', 'okx_futures', '9988776655')).toBe('OKX #776655')
  })

  it('keeps real nicknames and whole wallet addresses for search', () => {
    expect(publicTraderName('Vip Whale', 'lbank', 'l-id')).toBe('Vip Whale')
    const wallet = '0x1234567890abcdef1234567890abcdef12345678'
    expect(publicTraderName(wallet, 'hyperliquid', wallet)).toBe(wallet)
  })
})
