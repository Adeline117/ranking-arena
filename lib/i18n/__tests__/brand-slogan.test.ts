import enCore from '../en-core'
import zhCore from '../zh-core'
import en from '../en'
import zh from '../zh'
import ja from '../ja'
import ko from '../ko'

// #906: the footer, offline page, login page and about page each used to show
// a different slogan. They now share one per language.
describe('brand slogan', () => {
  it.each([
    ['en', en],
    ['zh', zh],
    ['ja', ja],
    ['ko', ko],
  ] as const)('%s shows one slogan on the footer, offline, login and about pages', (_, dict) => {
    const slogan = dict.footerSlogan
    expect(slogan.length).toBeGreaterThan(0)
    expect(dict.aboutSubtitle).toBe(slogan)
    expect(dict.arenaTagline.replace(/^Arena\s*[-—]\s*/, '')).toBe(slogan)
    expect(dict.loginSubtitle.replace(/^Arena\s*[-—]\s*/, '')).toBe(slogan)
  })

  it('names the product as a crypto trader leaderboard', () => {
    expect(en.footerSlogan).toBe('Crypto Trader Leaderboard')
    expect(zh.footerSlogan).toBe('加密交易员排行榜')
  })

  it('keeps core and full dictionaries aligned', () => {
    expect(enCore.footerSlogan).toBe(en.footerSlogan)
    expect(zhCore.footerSlogan).toBe(zh.footerSlogan)
    expect(enCore.arenaTagline).toBe(en.arenaTagline)
    expect(zhCore.arenaTagline).toBe(zh.arenaTagline)
  })
})
