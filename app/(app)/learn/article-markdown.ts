/**
 * Minimal markdown renderer for learn articles (content is static, from
 * ./articles.ts). Emits CLASS-based markup only: the page sanitizer strips
 * `style` attributes, so the previous inline-styled output rendered as an
 * unstyled wall of text (headings at body size, lists without markers).
 * Visual styling lives in LEARN_ARTICLE_CSS, scoped to `.learnArticleMain`.
 */

export interface Heading {
  level: number
  text: string
  id: string
}

/**
 * Slugify heading text into a stable, XSS-safe anchor id.
 * Output is restricted to [a-z0-9-] plus CJK, so it can never inject markup.
 */
function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^\w一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return base || 'section'
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function inlineFormat(text: string): string {
  // Escape HTML first to prevent XSS (defense-in-depth)
  let result = escapeHtml(text)
  result = result.replace(/`([^`]+)`/g, '<code>$1</code>')
  result = result.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  return result
}

type ListKind = 'ul' | 'ol' | null

export function renderArticle(md: string): { html: string; headings: Heading[] } {
  const lines = md.split('\n')
  const html: string[] = []
  const headings: Heading[] = []
  const usedIds = new Set<string>()
  let list: ListKind = null
  let inCodeBlock = false
  let codeContent: string[] = []

  const closeList = () => {
    if (list) {
      html.push(`</${list}>`)
      list = null
    }
  }
  const openList = (kind: Exclude<ListKind, null>) => {
    if (list === kind) return
    closeList()
    html.push(`<${kind}>`)
    list = kind
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        html.push(`<pre><code>${codeContent.join('\n')}</code></pre>`)
        codeContent = []
        inCodeBlock = false
      } else {
        closeList()
        inCodeBlock = true
      }
      continue
    }
    if (inCodeBlock) {
      codeContent.push(escapeHtml(line))
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      closeList()
      continue
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)/)
    if (headingMatch) {
      closeList()
      const level = headingMatch[1].length
      const text = headingMatch[2]
      const plain = text.replace(/`/g, '').replace(/\*\*/g, '').trim()
      let id = slugify(plain)
      if (usedIds.has(id)) {
        let n = 2
        while (usedIds.has(`${id}-${n}`)) n++
        id = `${id}-${n}`
      }
      usedIds.add(id)
      // TOC lists section headings only (skip the h1 article title)
      if (level >= 2) headings.push({ level, text: plain, id })
      html.push(`<h${level} id="${id}">${inlineFormat(text)}</h${level}>`)
      continue
    }

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      openList('ul')
      html.push(`<li>${inlineFormat(trimmed.slice(2))}</li>`)
      continue
    }

    const ordered = trimmed.match(/^\d+\.\s+(.+)/)
    if (ordered) {
      openList('ol')
      html.push(`<li>${inlineFormat(ordered[1])}</li>`)
      continue
    }

    closeList()

    if (trimmed.startsWith('> ')) {
      html.push(`<blockquote><p>${inlineFormat(trimmed.slice(2))}</p></blockquote>`)
      continue
    }

    // A paragraph that is only an inline-code expression is a formula: give it
    // its own centred, scrollable block instead of burying it in body text.
    if (/^`[^`]+`$/.test(trimmed)) {
      html.push(`<p class="learnFormula">${inlineFormat(trimmed)}</p>`)
      continue
    }

    html.push(`<p>${inlineFormat(trimmed)}</p>`)
  }

  closeList()
  return { html: html.join('\n'), headings }
}

/** Typography for rendered articles, scoped to the article container. */
export const LEARN_ARTICLE_CSS = `
.learnArticleMain{color:var(--color-text-primary);font-size:15px;line-height:1.8}
.learnArticleMain h1{font-size:28px;line-height:1.3;font-weight:800;margin:0 0 20px}
.learnArticleMain h2{font-size:21px;line-height:1.35;font-weight:700;margin:36px 0 12px;padding-top:4px}
.learnArticleMain h3{font-size:17px;line-height:1.4;font-weight:700;margin:24px 0 8px}
.learnArticleMain p{margin:12px 0}
.learnArticleMain strong{font-weight:700}
.learnArticleMain ul,.learnArticleMain ol{margin:10px 0 16px;padding-left:24px}
.learnArticleMain ul{list-style:disc}
.learnArticleMain ol{list-style:decimal}
.learnArticleMain li{margin:6px 0;padding-left:4px}
.learnArticleMain li::marker{color:var(--color-text-tertiary)}
.learnArticleMain code{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:0.88em;background:var(--color-bg-tertiary);padding:2px 6px;border-radius:4px}
.learnArticleMain pre{background:var(--color-bg-tertiary);padding:16px;border-radius:8px;overflow-x:auto;font-size:13px;line-height:1.6;margin:16px 0}
.learnArticleMain pre code{background:none;padding:0}
.learnArticleMain .learnFormula{margin:16px 0;padding:14px 16px;border-radius:8px;background:var(--color-bg-secondary);border:1px solid var(--color-border-primary);text-align:center;overflow-x:auto}
.learnArticleMain .learnFormula code{background:none;padding:0;font-size:15px;white-space:nowrap}
.learnArticleMain blockquote{margin:16px 0;padding:4px 16px;border-left:3px solid var(--color-brand);background:var(--color-bg-secondary);border-radius:0 8px 8px 0}
`

/**
 * Estimated reading minutes. CJK scripts have no word spaces, so counting
 * whitespace-separated "words" made every zh/ja article "1 min". CJK glyphs
 * are counted at ~400/min; everything else at ~200 words/min.
 */
export function readingMinutes(content: string): number {
  const cjk = content.match(/[぀-ヿ㐀-䶿一-鿿]/g)?.length ?? 0
  const rest = content.replace(/[぀-ヿ㐀-䶿一-鿿]/g, ' ')
  const words = rest.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
  // ceil: a 1.4-minute article is "2 min", not "1 min"
  return Math.max(1, Math.ceil(cjk / 400 + words / 200))
}
