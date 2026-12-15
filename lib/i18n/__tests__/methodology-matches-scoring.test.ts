/**
 * The methodology copy states the numbers the publisher uses (ledger R-08, #1303).
 * Reads exported values only: the V4 config, the publication display weight
 * and each language's translation entries.
 */
import en from '@/lib/i18n/en'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import zh from '@/lib/i18n/zh'
import { PUBLICATION_DISPLAY_PCT } from '@/lib/utils/arena-score'

const LANGUAGES = { en, zh, ja, ko } as const

describe('methodology copy matches the live scoring (R-08)', () => {
  const percentile = Math.round(PUBLICATION_DISPLAY_PCT * 100)
  const blend = `${percentile}/${100 - percentile}`

  it.each(Object.entries(LANGUAGES))(
    '%s states the display blend the publisher uses',
    (_, dictionary) => {
      expect(dictionary.scoreV4DisplayDesc).toContain(blend)
      expect(dictionary.scoreV4DisplayDesc).not.toContain('70/30')
    }
  )

  it.each(Object.entries(LANGUAGES))(
    '%s describes no V3 mechanism or per-exchange weighting',
    (_, dictionary) => {
      for (const text of [dictionary.methodologySec6List, dictionary.methodologyKeyPoint4]) {
        expect(text.toLowerCase()).not.toContain('tanh')
      }
      const removed = [
        'methodologySec3Intro',
        'methodologyFormulaReturnLabel',
        'methodologySec3Tanh',
        'methodologySec3Confidence',
      ]
      for (const key of removed) expect(dictionary).not.toHaveProperty(key)
    }
  )
})
