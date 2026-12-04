import enCore from '../en-core'
import zhCore from '../zh-core'
import en from '../en'
import zh from '../zh'
import ja from '../ja'
import ko from '../ko'

describe('homepage trust copy', () => {
  const subtitles = [
    enCore.heroSubtitle,
    zhCore.heroSubtitle,
    en.heroSubtitle,
    zh.heroSubtitle,
    ja.heroSubtitle,
    ko.heroSubtitle,
  ]

  it('promises neither a fixed recompute cadence nor real-time rankings (#694)', () => {
    for (const subtitle of subtitles) {
      expect(subtitle).toContain('{boards}')
      expect(subtitle).toMatch(/exchange leaderboards|交易所榜单|取引所ランキング|거래소 리더보드/i)
      expect(subtitle).not.toMatch(/real[- ]?time|实时|リアルタイム|실시간/i)
      expect(subtitle).not.toMatch(
        /every\s*\d+\s*hours?|每\s*\d+\s*小时|\d+\s*時間ごと|\d+\s*시간마다/i
      )
    }
  })

  it('keeps core and full dictionaries aligned', () => {
    expect(enCore.heroSubtitle).toBe(en.heroSubtitle)
    expect(zhCore.heroSubtitle).toBe(zh.heroSubtitle)
    expect(enCore.heroSubtitleNoCount).toBe(en.heroSubtitleNoCount)
    expect(zhCore.heroSubtitleNoCount).toBe(zh.heroSubtitleNoCount)
  })
})
