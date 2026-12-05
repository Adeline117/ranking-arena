const WINDOW_LABEL_KEY: Record<string, string> = {
  '7d': 'days7',
  '30d': 'days30',
  '90d': 'days90',
}

/**
 * The trader header's window label in the visitor's language ("90天", "90D").
 * It was the raw upper-cased window ("90D") in every language (#954). A window
 * with no dictionary entry, or a dictionary that has not loaded yet, keeps the
 * upper-cased form rather than printing a key.
 */
export function headlineWindowLabel(
  window: string | null | undefined,
  t: (key: string) => string
): string {
  const normalized = (window ?? '90d').toLowerCase()
  const key = WINDOW_LABEL_KEY[normalized]
  if (!key) return normalized.toUpperCase()
  const label = t(key)
  return label && label !== key ? label : normalized.toUpperCase()
}
