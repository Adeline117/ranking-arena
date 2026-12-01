import en from '../en'
import ja from '../ja'
import ko from '../ko'
import zh from '../zh'

describe('exchange page trust copy', () => {
  const dictionaries = { en, zh, ja, ko }

  it.each(Object.entries(dictionaries))(
    '%s preserves the dynamic context',
    (_locale, dictionary) => {
      expect(dictionary.exchangePageSubtitle).toContain('{name}')
      expect(dictionary.exchangePageSubtitle).toContain('{type}')
      expect(dictionary.exchangePageSubtitle).toContain('{count}')
    }
  )

  it.each(Object.entries(dictionaries))(
    '%s keeps the dynamic context in the about copy',
    (_locale, dictionary) => {
      expect(dictionary.exchangePageAboutBody).toContain('{name}')
      expect(dictionary.exchangePageAboutBody).toContain('{type}')
      expect(dictionary.exchangePageAboutBody).toContain('{count}')
    }
  )

  it.each(Object.entries(dictionaries))(
    '%s does not claim a 30-minute or live feed',
    (_locale, dictionary) => {
      const copy = `${dictionary.exchangePageSubtitle} ${dictionary.exchangePageAboutBody}`

      expect(copy).not.toMatch(/30\s*(?:minutes?|mins?|分钟|分|분)/i)
      expect(copy).not.toMatch(/real[- ]?time|实时|ライブ\s*API|실시간/i)
      // No fixed recompute cadence either (#694): rows carry their own update time.
      expect(copy).not.toMatch(
        /every\s*\d+\s*hours?|每\s*\d+\s*小时|\d+\s*時間ごと|\d+\s*시간마다/i
      )
    }
  )
})
