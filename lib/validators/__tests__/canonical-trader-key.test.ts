import { canonicalTraderKey, traderKeyLookupForms } from '../wallet-identity'

describe('canonicalTraderKey', () => {
  it('lowercases an EVM-shaped address on any source', () => {
    expect(canonicalTraderKey('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01')).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01'
    )
  })

  it('keeps every other key as written', () => {
    expect(canonicalTraderKey('CryptoKing_88')).toBe('CryptoKing_88')
    expect(canonicalTraderKey('0xAbC')).toBe('0xAbC')
  })
})

describe('traderKeyLookupForms', () => {
  it('matches both the written and the canonical spelling of a mixed-case address', () => {
    expect(traderKeyLookupForms('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01')).toEqual([
      '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
      '0xabcdef0123456789abcdef0123456789abcdef01',
    ])
  })

  it('returns a single form when the key is already canonical', () => {
    expect(traderKeyLookupForms('0xabcdef0123456789abcdef0123456789abcdef01')).toEqual([
      '0xabcdef0123456789abcdef0123456789abcdef01',
    ])
    expect(traderKeyLookupForms('CryptoKing_88')).toEqual(['CryptoKing_88'])
  })
})
