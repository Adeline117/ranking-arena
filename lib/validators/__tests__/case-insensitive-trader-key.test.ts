import { isCaseInsensitiveTraderKey } from '../wallet-identity'

describe('isCaseInsensitiveTraderKey', () => {
  it('treats an EVM address in any letter case as case-insensitive', () => {
    expect(isCaseInsensitiveTraderKey('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01')).toBe(true)
    expect(isCaseInsensitiveTraderKey('0xabcdef0123456789abcdef0123456789abcdef01')).toBe(true)
  })

  it('keeps every other key exact', () => {
    expect(isCaseInsensitiveTraderKey('CryptoKing_88')).toBe(false)
    expect(isCaseInsensitiveTraderKey('0xAbC')).toBe(false)
    expect(isCaseInsensitiveTraderKey('0x%bcdef0123456789abcdef0123456789abcdef01')).toBe(false)
  })
})
