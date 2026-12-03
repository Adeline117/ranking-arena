import en from '../en'
import ja from '../ja'
import ko from '../ko'
import zh from '../zh'

describe('source population scope copy (#715)', () => {
  const dictionaries = { en, zh, ja, ko }

  it.each(Object.entries(dictionaries))(
    '%s names the source and says only traders with a non-zero ROI are included',
    (_locale, dictionary) => {
      const copy = dictionary.sourceScopeNonZeroRoi
      expect(copy).toContain('{name}')
      expect(copy).toContain('ROI')
      expect(copy).toMatch(/0/)
    }
  )
})
