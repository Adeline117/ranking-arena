import { formatStickerPreview } from '../stickers'

describe('formatStickerPreview (#1710)', () => {
  it('shows the sticker name instead of the raw token', () => {
    expect(formatStickerPreview('[sticker:rich]', 'en')).toBe('[Rich]')
    expect(formatStickerPreview('[sticker:rich]', 'zh')).toBe('[发财]')
    expect(formatStickerPreview('[sticker:rich]', 'ja')).toBe('[Rich]')
  })

  it('keeps surrounding text and drops unknown sticker ids', () => {
    expect(formatStickerPreview('gm [sticker:gm] all', 'en')).toBe('gm [GM] all')
    expect(formatStickerPreview('[sticker:nope]', 'en')).toBe('')
    expect(formatStickerPreview('plain text', 'en')).toBe('plain text')
  })
})
