import { renderArticle, readingMinutes } from './article-markdown'
import { ARTICLES } from './articles'

describe('learn article markdown', () => {
  it('emits semantic, class-based markup (no inline styles the sanitizer would strip)', () => {
    const { html, headings } = renderArticle(
      [
        '# T',
        '## Part A',
        'Body **bold**',
        '- a',
        '- b',
        '1. one',
        '2. two',
        '> tip',
        '`x = y`',
      ].join('\n')
    )
    expect(html).not.toContain('style=')
    expect(html).toContain('<h2 id="part-a">Part A</h2>')
    expect(html).toContain('<ul>\n<li>a</li>\n<li>b</li>\n</ul>')
    expect(html).toContain('<ol>\n<li>one</li>\n<li>two</li>\n</ol>')
    expect(html).toContain('<blockquote><p>tip</p></blockquote>')
    expect(html).toContain('<p class="learnFormula"><code>x = y</code></p>')
    expect(headings).toEqual([{ level: 2, text: 'Part A', id: 'part-a' }])
  })

  it('escapes HTML in content', () => {
    expect(renderArticle('<script>x</script>').html).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>')
  })

  it('estimates CJK reading time by characters, not spaces', () => {
    expect(readingMinutes('字'.repeat(2000))).toBe(5)
    expect(readingMinutes(Array(600).fill('word').join(' '))).toBe(3)
    const longestZh = ARTICLES.map((a) => a.content.zh).sort((a, b) => b.length - a.length)[0]
    expect(readingMinutes(longestZh)).toBeGreaterThan(1)
  })
})
