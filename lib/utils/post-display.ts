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
/** A title ending in one of these is a label prefix ("爆仓记录："). */
const TRAILING_SEPARATOR = /[:：\-—|·,，.。/]$/u

/**
 * Body text to show under a title without repeating it. Removes the repeat only
 * when it is unambiguous:
 *  (a) the title is a body excerpt (ends with "…") and the body starts with it;
 *  (b) the title is a label ending in a separator ("爆仓记录：") and the body
 *      starts with it;
 *  (c) the body's first line, trimmed, equals the title exactly.
 * A plain prefix match is NOT enough: title "BTC" must keep body "BTC 突破了".
 * Returns '' when nothing but the title remains.
 */
export function stripDuplicatedTitle(body?: string | null, title?: string | null): string {
  const text = (body ?? '').trim()
  const normalized = normalizePostTitle(title)
  const isExcerpt = normalized.endsWith('…')
  const head = isExcerpt ? normalized.slice(0, -1).trim() : normalized
  if (!text || !head) return text

  if ((isExcerpt || TRAILING_SEPARATOR.test(head)) && text.startsWith(head)) {
    return text.slice(head.length).replace(LEADING_SEPARATORS, '')
  }

  const newline = text.indexOf('\n')
  const firstLine = (newline === -1 ? text : text.slice(0, newline)).trim()
  if (firstLine === head) return newline === -1 ? '' : text.slice(newline + 1).trim()
  return text
}

/**
 * Longest leftover of a body, after an excerpt title, that is folded back into
 * the title instead of standing alone under it.
 */
const ORPHAN_REMAINDER_MAX_LEN = 24

/**
 * Title and body to show together. When the title is an excerpt of the body
 * ("…in a whil…") and only a few characters of the body remain, the leftover
 * used to be printed alone on the next line (a single "e", #874). In that case
 * the whole body becomes the title and there is no body.
 */
export function resolvePostTitleAndBody(
  title?: string | null,
  body?: string | null
): { title: string; body: string } {
  const displayTitle = resolvePostDisplayTitle(title, body)
  const text = (body ?? '').trim()
  const rest = stripDuplicatedTitle(text, displayTitle)
  const isOrphan =
    displayTitle.endsWith('…') &&
    rest.length > 0 &&
    rest.length < text.length &&
    rest.length <= ORPHAN_REMAINDER_MAX_LEN &&
    !text.includes('\n')
  return isOrphan ? { title: text, body: '' } : { title: displayTitle, body: rest }
}
