import en from '../en'
import zh from '../zh'
import ja from '../ja'
import ko from '../ko'

/**
 * #850 vocabulary: a private read-only exchange API key is 「绑定」 (connect);
 * 「认领」 (claim) is the public profile. The linked-accounts upsell (ProGate
 * `linkedAccountsDesc`) describes exchange accounts, so each locale uses the
 * same verb as its own "connect exchange account" action.
 */
describe('linked-accounts gate benefit vocabulary', () => {
  const benefits = (dictionary: typeof en) => [
    dictionary.gateBenefitLinkedMultiAccount,
    dictionary.gateBenefitLinkedUnifiedPnl,
  ]

  it('zh says 绑定, never 关联 or 认领', () => {
    for (const copy of benefits(zh)) {
      expect(copy).toContain('绑定')
      expect(copy).not.toMatch(/关联|认领/)
    }
    expect(zh.bindExchangeAccount).toContain('绑定')
  })

  it('en says connect, never link or claim', () => {
    for (const copy of benefits(en)) {
      expect(copy).toMatch(/connect/i)
      expect(copy).not.toMatch(/\blink|claim/i)
    }
    expect(en.bindExchangeAccount).toMatch(/connect/i)
  })

  it.each([
    ['ja', ja, '連携'],
    ['ko', ko, '연결'],
  ] as const)('%s reuses its own connect-exchange verb', (_locale, dictionary, verb) => {
    expect(dictionary.bindExchangeAccount).toContain(verb)
    for (const copy of benefits(dictionary as typeof en)) expect(copy).toContain(verb)
  })
})
