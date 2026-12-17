import en from '../en'
import ja from '../ja'
import ko from '../ko'
import zh from '../zh'

// #1579: reaction buttons build their label as t('reactWithEmoji').replace('{emoji}', …)
describe('reactWithEmoji', () => {
  it.each([
    ['en', en],
    ['zh', zh],
    ['ja', ja],
    ['ko', ko],
  ])('%s keeps the {emoji} placeholder', (_lang, dict) => {
    const label = (dict as Record<string, string>).reactWithEmoji
    expect(label).toContain('{emoji}')
    expect(label.replace('{emoji}', '👍')).toContain('👍')
  })
})
