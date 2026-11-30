import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ARTICLES, getArticleBySlug, pickLocalized } from '../articles'
import { getServerTranslation } from '@/lib/i18n/server'
import { BASE_URL } from '@/lib/constants/urls'
import { JsonLd } from '@/app/components/Providers/JsonLd'
import { generateArticleSchema } from '@/lib/seo/structured-data'
import { renderArticle, LEARN_ARTICLE_CSS } from '../article-markdown'
import { tokens } from '@/lib/design-tokens'

export const revalidate = 3600
// 文章是代码里的固定集合：未列出的 slug 直接返回真 404，而不是 200 的未找到页。
export const dynamicParams = false

export function generateStaticParams() {
  return ARTICLES.map((a) => ({ slug: a.slug }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const article = getArticleBySlug(slug)
  if (!article) return { title: 'Not Found', robots: { index: false, follow: false } }
  const { lang } = await getServerTranslation()
  const title = pickLocalized(article.title, lang)
  const description = pickLocalized(article.excerpt, lang)
  const canonicalUrl = `${BASE_URL}/learn/${slug}`
  const ogTitle = `${title} | Arena Learn`
  // Dynamic per-article card via the generic OG route (title + Arena Learn subtitle).
  const ogImageUrl = `${BASE_URL}/api/og?title=${encodeURIComponent(title)}&subtitle=${encodeURIComponent('Arena Learn')}`
  return {
    // `absolute` opts out of the root layout template ('%s | Arena'); this page
    // uses its own 'Arena Learn' branding suffix and must not have ' | Arena'
    // appended on top of it.
    title: { absolute: ogTitle },
    description,
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: ogTitle,
      description,
      url: canonicalUrl,
      siteName: 'Arena',
      type: 'article',
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title: ogTitle,
      description: description.length > 160 ? description.slice(0, 157) + '...' : description,
      images: [ogImageUrl],
      creator: '@arenafi',
      site: '@arenafi',
    },
  }
}

export default async function LearnArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const article = getArticleBySlug(slug)
  if (!article) {
    notFound()
  }

  const { t, lang } = await getServerTranslation()

  // Dynamic import: keeps the sanitize-html parser off this page's cold-start
  // path so a sanitizer load failure can never turn the notFound() above into a 500.
  const { sanitizeHtml } = await import('@/lib/utils/sanitize')

  const { html, headings } = renderArticle(pickLocalized(article.content, lang))
  const showToc = headings.length >= 3

  const articleJsonLd = generateArticleSchema(
    slug,
    pickLocalized(article.title, lang),
    pickLocalized(article.excerpt, lang),
    `${BASE_URL}/learn/${slug}`
  )

  // Prev / next navigation derived from the canonical ARTICLES order
  const idx = ARTICLES.findIndex((a) => a.slug === slug)
  const prev = idx > 0 ? ARTICLES[idx - 1] : null
  const next = idx >= 0 && idx < ARTICLES.length - 1 ? ARTICLES[idx + 1] : null

  const tocCardStyle = {
    padding: '16px 18px',
    borderRadius: tokens.radius.lg,
    border: '1px solid var(--color-border-primary)',
    background: 'var(--color-bg-secondary)',
  } as const
  const tocLabelStyle = {
    fontSize: tokens.typography.fontSize.xs,
    fontWeight: tokens.typography.fontWeight.bold,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: 'var(--color-text-tertiary)',
    marginBottom: 12,
  } as const
  const tocList = (
    <ol>
      {headings.map((h) => (
        <li key={h.id} style={{ margin: '6px 0', marginLeft: h.level === 3 ? 12 : 0 }}>
          <a
            href={`#${h.id}`}
            style={{
              display: 'inline-block',
              padding: '3px 0',
              fontSize: h.level === 3 ? 13 : 14,
              lineHeight: 1.5,
              color: 'var(--color-text-secondary)',
              textDecoration: 'none',
            }}
          >
            {h.text}
          </a>
        </li>
      ))}
    </ol>
  )

  return (
    <div style={{ maxWidth: 1040, margin: '0 auto', padding: '40px 20px 80px' }}>
      <JsonLd data={articleJsonLd} />
      <style
        dangerouslySetInnerHTML={{
          __html: `
.learnArticleGrid{display:grid;grid-template-columns:1fr;gap:32px}
.learnArticleMain{max-width:720px;width:100%;margin:0 auto;min-width:0}
.learnArticleMain h1,.learnArticleMain h2,.learnArticleMain h3{scroll-margin-top:88px}
.learnToc{align-self:start}
.learnToc ol{list-style:none;margin:0;padding:0}
@media(min-width:1000px){
  .learnArticleGrid.hasToc{grid-template-columns:minmax(0,720px) 220px;justify-content:center}
  .learnToc{position:sticky;top:88px}
}
@media(max-width:999px){.learnToc{order:-1}}
.learnTocSummary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;min-height:28px}
.learnTocSummary::-webkit-details-marker{display:none}
.learnTocSummary::after{content:'+';font-size:16px;color:var(--color-text-tertiary)}
.learnTocDetails[open] .learnTocSummary::after{content:'−'}
@media(min-width:1000px){.learnTocDetails{display:none}}
@media(max-width:999px){.learnTocDesktop{display:none}}
${LEARN_ARTICLE_CSS}
`,
        }}
      />

      <Link
        href="/learn"
        style={{
          display: 'inline-block',
          fontSize: 14,
          color: 'var(--color-accent-primary, #8B6FA8)',
          textDecoration: 'none',
          marginBottom: 24,
        }}
      >
        ← {t('back')}
      </Link>

      <div className={`learnArticleGrid${showToc ? ' hasToc' : ''}`}>
        {/* Defense-in-depth: content is static markdown from ../articles.ts,
            but we sanitize anyway to guard against future content source changes. */}
        <article
          className="learnArticleMain"
          dangerouslySetInnerHTML={{
            __html: sanitizeHtml(html, {
              allowedTags: [
                'p',
                'br',
                'strong',
                'em',
                'b',
                'i',
                'h1',
                'h2',
                'h3',
                'ul',
                'ol',
                'li',
                'blockquote',
                'a',
                'code',
                'pre',
                'span',
              ],
              allowedAttr: ['href', 'target', 'rel', 'class', 'id'],
            }),
          }}
        />

        {showToc && (
          <>
            {/* Desktop: sticky sidebar. */}
            <aside className="learnToc learnTocDesktop" style={tocCardStyle}>
              <div style={tocLabelStyle}>{t('learnOnThisPage')}</div>
              {tocList}
            </aside>
            {/* Mobile: collapsed by default so the TOC doesn't push the article a full screen down. */}
            <details className="learnToc learnTocDetails" style={tocCardStyle}>
              <summary className="learnTocSummary" style={{ ...tocLabelStyle, marginBottom: 0 }}>
                {t('learnOnThisPage')}
              </summary>
              <div style={{ marginTop: 12 }}>{tocList}</div>
            </details>
          </>
        )}
      </div>

      {(prev || next) && (
        <nav
          style={{
            display: 'flex',
            gap: 16,
            marginTop: 48,
            paddingTop: 24,
            borderTop: '1px solid var(--color-border-primary, rgba(255,255,255,0.1))',
          }}
        >
          {prev && (
            <Link
              href={`/learn/${prev.slug}`}
              style={{
                flex: 1,
                display: 'block',
                padding: '14px 18px',
                borderRadius: 12,
                border: '1px solid var(--color-border-primary, rgba(255,255,255,0.1))',
                background: 'var(--color-bg-secondary, #1a1a2e)',
                textDecoration: 'none',
                textAlign: 'left',
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--color-text-tertiary, #888)',
                  marginBottom: 4,
                }}
              >
                ← {t('prev')}
              </div>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  color: 'var(--color-text-primary, #fff)',
                }}
              >
                {pickLocalized(prev.title, lang)}
              </div>
            </Link>
          )}
          {next && (
            <Link
              href={`/learn/${next.slug}`}
              style={{
                flex: 1,
                display: 'block',
                padding: '14px 18px',
                borderRadius: 12,
                border: '1px solid var(--color-border-primary, rgba(255,255,255,0.1))',
                background: 'var(--color-bg-secondary, #1a1a2e)',
                textDecoration: 'none',
                textAlign: 'right',
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--color-text-tertiary, #888)',
                  marginBottom: 4,
                }}
              >
                {t('next')} →
              </div>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  color: 'var(--color-text-primary, #fff)',
                }}
              >
                {pickLocalized(next.title, lang)}
              </div>
            </Link>
          )}
        </nav>
      )}
    </div>
  )
}
