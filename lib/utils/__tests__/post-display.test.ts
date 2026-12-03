import {
  normalizePostTitle,
  resolvePostDisplayTitle,
  resolvePostTitleAndBody,
  stripDuplicatedTitle,
} from '../post-display'

describe('normalizePostTitle（锁住 "Untitled" 不一致历史 bug）', () => {
  it('null/空/纯空白 → 空字符串', () => {
    expect(normalizePostTitle(null)).toBe('')
    expect(normalizePostTitle(undefined)).toBe('')
    expect(normalizePostTitle('   ')).toBe('')
  })

  it('legacy "Untitled" 占位（大小写不敏感）→ 空字符串', () => {
    expect(normalizePostTitle('Untitled')).toBe('')
    expect(normalizePostTitle('untitled')).toBe('')
    expect(normalizePostTitle('  UNTITLED  ')).toBe('')
  })

  it('真实标题 → trim 后返回', () => {
    expect(normalizePostTitle('  My Post  ')).toBe('My Post')
    expect(normalizePostTitle('未命名的想法')).toBe('未命名的想法') // 非字面 "Untitled" 不误伤
  })
})

describe('resolvePostDisplayTitle', () => {
  it('有真实标题 → 用标题', () => {
    expect(resolvePostDisplayTitle('Real Title', 'body text')).toBe('Real Title')
  })

  it('标题是占位但有正文 → 用正文摘要', () => {
    expect(resolvePostDisplayTitle('Untitled', 'This is the body')).toBe('This is the body')
  })

  it('正文超长 → 截断加省略号', () => {
    const longBody = 'x'.repeat(100)
    const out = resolvePostDisplayTitle(null, longBody)
    expect(out.length).toBe(81) // 80 + …
    expect(out.endsWith('…')).toBe(true)
  })

  it('标题和正文都空 → 空字符串（调用方在渲染点补 t(noTitle)）', () => {
    expect(resolvePostDisplayTitle('Untitled', '')).toBe('')
    expect(resolvePostDisplayTitle(null, null)).toBe('')
  })

  it('自定义 maxLen', () => {
    expect(resolvePostDisplayTitle(null, 'abcdefghij', 5)).toBe('abcde…')
  })
})

describe('stripDuplicatedTitle', () => {
  it('drops a body prefix that repeats the title', () => {
    expect(stripDuplicatedTitle('爆仓记录：$BTC 多单 61234 爆仓', '爆仓记录：')).toBe(
      '$BTC 多单 61234 爆仓'
    )
    // Title without a trailing separator and a different first line: keep as is.
    expect(stripDuplicatedTitle('爆仓记录：$BTC', '爆仓记录')).toBe('爆仓记录：$BTC')
  })

  it('does not strip a plain word prefix (title "BTC", body "BTC 突破了")', () => {
    expect(stripDuplicatedTitle('BTC 突破了', 'BTC')).toBe('BTC 突破了')
    expect(stripDuplicatedTitle('Bitcoin rally continues', 'Bitcoin')).toBe(
      'Bitcoin rally continues'
    )
  })

  it('strips a first line that equals the title', () => {
    expect(stripDuplicatedTitle('Weekly recap\nBTC +5% this week', 'Weekly recap')).toBe(
      'BTC +5% this week'
    )
    expect(stripDuplicatedTitle('  BTC  \n突破了', 'BTC')).toBe('突破了')
  })

  it('returns empty when the body is only the title', () => {
    expect(stripDuplicatedTitle('Weekly recap', 'Weekly recap')).toBe('')
  })

  it('handles a body-excerpt title ending with an ellipsis', () => {
    expect(stripDuplicatedTitle('abcdef ghi', 'abcdef…')).toBe('ghi')
  })

  it('keeps bodies that do not start with the title, and untitled posts', () => {
    expect(stripDuplicatedTitle('Something else', 'Title')).toBe('Something else')
    expect(stripDuplicatedTitle('Body', 'Untitled')).toBe('Body')
    expect(stripDuplicatedTitle('Body', null)).toBe('Body')
  })
})

// #874: /hot printed "…in a whil…" and then a lone "e" on the next line.
describe('resolvePostTitleAndBody', () => {
  const sentence =
    'btc 73k eth finally showing some life. 7% day. havent seen eth do that in a while'

  it('folds a few leftover characters back into the title', () => {
    expect(sentence.length).toBe(81)
    // Untitled post: the title is an 80-character excerpt of the body.
    expect(resolvePostTitleAndBody(null, sentence)).toEqual({ title: sentence, body: '' })
    // Stored excerpt title written by an older client.
    expect(resolvePostTitleAndBody(`${sentence.slice(0, 80)}…`, sentence)).toEqual({
      title: sentence,
      body: '',
    })
  })

  it('keeps a real remainder under an excerpt title', () => {
    const long = `${sentence} and then it kept going for the rest of the afternoon session`
    const result = resolvePostTitleAndBody(null, long)
    expect(result.title).toBe(`${long.slice(0, 80)}…`)
    expect(result.body).toBe('e and then it kept going for the rest of the afternoon session')
  })

  it('leaves titled posts and label titles as they were', () => {
    expect(resolvePostTitleAndBody('Weekly recap', 'BTC +5% this week')).toEqual({
      title: 'Weekly recap',
      body: 'BTC +5% this week',
    })
    expect(resolvePostTitleAndBody('爆仓记录：', '爆仓记录：$BTC')).toEqual({
      title: '爆仓记录：',
      body: '$BTC',
    })
    expect(resolvePostTitleAndBody('Weekly recap', 'Weekly recap')).toEqual({
      title: 'Weekly recap',
      body: '',
    })
  })
})
