import type { SavedFilter } from '../premium/AdvancedFilter'

/**
 * `/api/saved-filters` is served through `withAuth`, which wraps a handler's
 * return value as `{ success, data }`. These readers are the only place that
 * knows that envelope, so a caller cannot read the wrong level again.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asSavedFilter(value: unknown): SavedFilter | null {
  if (!isRecord(value)) return null
  const { id, name, description, filter_config, is_default, use_count, last_used_at } = value
  if (typeof id !== 'string' || typeof name !== 'string') return null
  if (!isRecord(filter_config)) return null
  return {
    id,
    name,
    // The stored config was validated by the API on write; its keys are all optional.
    filter_config,
    ...(typeof description === 'string' ? { description } : {}),
    ...(typeof is_default === 'boolean' ? { is_default } : {}),
    ...(typeof use_count === 'number' ? { use_count } : {}),
    ...(typeof last_used_at === 'string' ? { last_used_at } : {}),
  }
}

function payload(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  return body.data
}

/** The row returned by POST, or null when the response carries none. */
export function readSavedFilter(body: unknown): SavedFilter | null {
  return asSavedFilter(payload(body)?.filter)
}

/** The rows returned by GET. Malformed rows are dropped, never rendered. */
export function readSavedFilterList(body: unknown): SavedFilter[] {
  const filters = payload(body)?.filters
  if (!Array.isArray(filters)) return []
  return filters.map(asSavedFilter).filter((f): f is SavedFilter => f !== null)
}
