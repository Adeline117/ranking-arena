/**
 * #1621 PR-D: the helpers the leaderboard style filter shares with the trader
 * page chips — category ids, the label keys (present in all four locales) and
 * the jsonb containment value the SQL filter sends.
 */
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import {
  STYLE_CATEGORIES,
  STYLE_CATEGORY_IDS,
  STYLE_CATEGORY_LABEL_KEYS,
  isStyleCategory,
  styleCategoryContainment,
} from '@/lib/rankings/trading-style-categories'

describe('style category filter helpers', () => {
  it('lists the eight unified categories', () => {
    expect([...STYLE_CATEGORY_IDS]).toEqual([
      'intraday',
      'short_term',
      'swing',
      'high_frequency',
      'high_leverage',
      'low_leverage',
      'conservative',
      'aggressive',
    ])
  })

  it('accepts only known category ids', () => {
    for (const id of STYLE_CATEGORY_IDS) expect(isStyleCategory(id)).toBe(true)
    for (const bad of ['scalper', 'holding', 'toString', '__proto__', '', null, 1]) {
      expect(isStyleCategory(bad)).toBe(false)
    }
  })

  it('builds a one-key containment object under the category dimension', () => {
    expect(styleCategoryContainment('short_term')).toEqual({ holding: 'short_term' })
    expect(styleCategoryContainment('aggressive')).toEqual({ risk: 'aggressive' })
    for (const id of STYLE_CATEGORY_IDS) {
      expect(styleCategoryContainment(id)).toEqual({ [STYLE_CATEGORIES[id]]: id })
    }
  })

  it.each([
    ['en', en],
    ['zh', zh],
    ['ja', ja],
    ['ko', ko],
  ] as const)('has every label and the filter note in %s', (_name, dict) => {
    const d = dict as Record<string, string>
    for (const key of [...Object.values(STYLE_CATEGORY_LABEL_KEYS), 'styleCategoryFilterNote']) {
      expect(typeof d[key]).toBe('string')
      expect(d[key].length).toBeGreaterThan(0)
    }
  })
})
