/**
 * Unified post display-title resolution.
 *
 * Before this, the hot page had three disagreeing behaviors: the server
 * mapper (page.tsx) normalized the literal 'Untitled' to '', the client
 * mapper (useHotPageData) baked the localized t('noTitle') placeholder INTO
 * the data, PostCard filtered the English literals 'Untitled'/'untitled'
 * only, and PostDetailModal rendered post.title raw — so the modal showed
 * "Untitled" (and set it as the dialog's aria-label) while the list card
 * showed a body excerpt for the same post.
 *
 * Rules enforced here:
 * - Placeholder titles ('Untitled', case-insensitive) and whitespace-only
 *   titles are treated as EMPTY at the data layer — display placeholders
 *   (t('noTitle')) belong at render points, never in stored/mapped data.
 * - When a post has no real title, surfaces fall back to a body excerpt.
 */

/** Truncation length for body-as-title fallback (matches hot PostCard). */
const TITLE_FALLBACK_MAX_LEN = 80

/**
 * Normalize a raw post title: returns '' for null/whitespace-only titles and
 * for the legacy 'Untitled' placeholder some write paths persisted. Trigger
 * on emptiness downstream — never string-match localized placeholders.
 */
export function normalizePostTitle(title?: string | null): string {
  const trimmed = (title ?? '').trim()
  if (!trimmed || trimmed.toLowerCase() === 'untitled') return ''
  return trimmed
}

/**
 * Resolve the title to display for a post: the real title when present,
 * otherwise an excerpt of the body. Returns '' only when both are empty —
 * callers needing a guaranteed non-empty string (e.g. dialog aria-label)
 * should append `|| t('noTitle')` at the render point.
 */
export function resolvePostDisplayTitle(
  title?: string | null,
  body?: string | null,
  maxLen = TITLE_FALLBACK_MAX_LEN
): string {
  const normalized = normalizePostTitle(title)
  if (normalized) return normalized
  const excerpt = (body ?? '').trim()
  if (!excerpt) return ''
  return excerpt.length > maxLen ? `${excerpt.slice(0, maxLen)}…` : excerpt
}

/** Separators left between a title and the rest of a body that repeats it. */
const LEADING_SEPARATORS = /^[\s:：\-—|·,，.。/]+/u

/**
 * Body text to show under a title without repeating it. Bot/auto posts store
 * the title again as the body's first line ("爆仓记录：" + "爆仓记录：$BTC…"),
 * and title-less posts show a body excerpt as their title — either way the card
 * printed the same words twice. Returns '' when the body is just the title.
 */
export function stripDuplicatedTitle(body?: string | null, title?: string | null): string {
  const text = (body ?? '').trim()
  // A body-excerpt title ends with "…": compare on its visible prefix.
  const head = normalizePostTitle(title).replace(/…$/u, '').trim()
  if (!text || !head) return text
  if (!text.startsWith(head)) return text
  return text.slice(head.length).replace(LEADING_SEPARATORS, '')
}
