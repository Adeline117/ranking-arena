/**
 * The source answered, and the answer is "this trader does not make this data
 * public" (e.g. a copy-trading leader who set their orders private). It is a
 * definite upstream answer, not an upstream failure: callers skip the surface
 * for that trader without counting an error, backing off, or feeding the
 * source circuit / cycle failure rate (#843).
 *
 * Adapters raise it (or a subclass naming the source-specific code) only for
 * an exact, recognised "not public" answer. Anything ambiguous stays an
 * ordinary error so real outages remain visible.
 */
export class SourceDeclinedError extends Error {
  readonly code = 'SOURCE_DECLINED_NOT_PUBLIC'

  constructor(
    message: string,
    /** Upstream business code that carried the answer, when the source has one. */
    readonly upstreamCode: number | string | null = null
  ) {
    super(message)
    this.name = 'SourceDeclinedError'
  }
}

/** True for a SourceDeclinedError or any subclass of it. */
export function isSourceDeclined(err: unknown): err is SourceDeclinedError {
  return err instanceof SourceDeclinedError
}
