/**
 * Classify why a Tier-A leaderboard round failed, to decide whether a delayed
 * re-run of the round can be expected to succeed (#1036, #1043 option B).
 *
 * A failed Tier-A job otherwise waits for the next scheduler tick, a full
 * cadence (5h for most sources). Two kinds of failure clear up on their own
 * well before that and are worth one more look half an hour later:
 *
 * - transient: the infrastructure failed, not the source. Database connect,
 *   lock and statement timeouts, dropped connections, upstream 5xx, a page
 *   fetch deadline, a worker restart (stalled job).
 * - board_shift: the acquisition trust gate refused a capture because the
 *   live board was recomputed while it was being paged: duplicate rows, the
 *   end signal does not hold, the reported total drifted, the first page
 *   re-read differs. A later capture usually lands between recomputes (bingx
 *   90d passes the gate on about one attempt in three, #1043).
 *
 * Everything else is never re-run here:
 *
 * - blocked: 401/403/429 or an open circuit. Re-running would hammer a
 *   source that is already pushing back (anti-block rules).
 * - count_gated: the snapshot was recorded but held by the count check; the
 *   held/shift logic decides over cycles, not a re-run.
 * - authority: the execution lost its lease or region authority.
 * - deterministic: parser or schema failures, a structural trust-gate
 *   failure (rejected rows, binding issues), and every unrecognised error.
 *
 * The verdict for a whole failure is retryable only when every leaf in its
 * cause tree (AggregateError members and `cause` chains) is transient or
 * board_shift. One non-retryable leaf, an unknown one included, vetoes the
 * re-run: a round that mixes a block on one window with a timeout on another
 * waits for its cadence like before.
 *
 * Matching is by error name, numeric status and message, never instanceof,
 * so this module loads no fetch or database runtime. All message matching for
 * this decision lives here and is covered by tier-a-retry-classifier tests.
 */

import { classifyRepublishPublicationError } from './tier-a-window-republish'

export type TierAFailureClass =
  | 'transient'
  | 'board_shift'
  | 'blocked'
  | 'count_gated'
  | 'authority'
  | 'deterministic'

export interface TierAFailureVerdict {
  retryable: boolean
  /** Distinct leaf classes found, in first-seen order. */
  classes: TierAFailureClass[]
}

const RETRYABLE: ReadonlySet<TierAFailureClass> = new Set(['transient', 'board_shift'])

const BLOCKED_ERROR_NAMES = new Set([
  'BlockedUpstreamError',
  'CapturedBlockedHttpResponseError',
  'CircuitOpenError',
])
const BLOCKED_STATUSES = new Set([401, 403, 429])
const BLOCKED_MESSAGE =
  /blocked upstream \((401|403|429)\)|\bupstream (401|403|429)\b|circuit open for/i

const COUNT_GATED_MESSAGE = /count check FAILED/

const TRUST_GATE_MESSAGE = /acquisition trust gate FAILED/
/**
 * Exhaustion reasons (lib/ingest/acquisition-exhaustion.ts,
 * leaderboardExhaustionFailureReasons) that mean the board moved under the
 * crawl. Any other reason (binding issues, rejected rows, population report
 * state, no accepted rows) is structural and is not re-run.
 */
const BOARD_SHIFT_REASONS = [
  /^duplicate rows \d+ > declared \d+$/,
  /^end signal \S+ does not hold:/,
  /^reported_total_drift does not hold:/,
  /^board version \S+ does not hold$/,
  /^first page re-read (failed|differs)/,
  /^distinct row keys \d+ != accepted population \d+$/,
  /^duplicate row keys \d+ != deduplicated rows \d+$/,
]

const TRANSIENT_ERROR_NAMES = new Set(['PageFetchDeadlineError', 'ContextResetDeadlineError'])
const TRANSIENT_MESSAGE =
  /job stalled more than allowable limit|\[ingest\] capture timeout \(|EAUTHTIMEOUT|timeout while waiting for message|lock timeout|\bupstream 5\d\d\b|\breplay 5\d\d\b/i

function field(value: object, key: string): unknown {
  return (value as Record<string, unknown>)[key]
}

function messageOf(value: object): string {
  const message = field(value, 'message')
  return typeof message === 'string' ? message : ''
}

function nameOf(value: object): string {
  const name = field(value, 'name')
  return typeof name === 'string' ? name : ''
}

/** The `exhaustion=[...]` reasons of a trust-gate message, or null if none. */
function exhaustionReasons(message: string): string[] | null {
  const start = message.indexOf('exhaustion=[')
  if (start < 0) return null
  const end = message.lastIndexOf(']')
  if (end <= start) return null
  return message
    .slice(start + 'exhaustion=['.length, end)
    .split('; ')
    .map((reason) => reason.trim())
    .filter((reason) => reason.length > 0)
}

function classifyTrustGate(message: string): TierAFailureClass {
  const reasons = exhaustionReasons(message)
  if (reasons === null || reasons.length === 0) return 'deterministic'
  const allShift = reasons.every((reason) =>
    BOARD_SHIFT_REASONS.some((pattern) => pattern.test(reason))
  )
  return allShift ? 'board_shift' : 'deterministic'
}

/**
 * A node whose own type settles its class regardless of what it wraps, or
 * null when its children decide. Message rules apply to leaves only: wrapper
 * messages repeat their inner messages (innerErrorDetail), and parsing a
 * joined detail would misread a mix of failures as one.
 */
function decisiveClass(value: object): TierAFailureClass | null {
  const name = nameOf(value)
  if (BLOCKED_ERROR_NAMES.has(name)) return 'blocked'
  if (name === 'LeaderboardCaptureUpstreamError') {
    const status = field(value, 'status')
    if (typeof status === 'number') {
      if (BLOCKED_STATUSES.has(status)) return 'blocked'
      if (status >= 500 && status <= 599) return 'transient'
      return 'deterministic'
    }
    return null // no canonical response: the cause says why
  }
  if (name === 'UpstreamGoneError') return 'deterministic'
  return null
}

function leafClass(value: object): TierAFailureClass {
  const message = messageOf(value)
  if (COUNT_GATED_MESSAGE.test(message)) return 'count_gated'
  if (TRUST_GATE_MESSAGE.test(message)) return classifyTrustGate(message)
  if (BLOCKED_MESSAGE.test(message)) return 'blocked'
  if (TRANSIENT_ERROR_NAMES.has(nameOf(value)) || TRANSIENT_MESSAGE.test(message)) {
    return 'transient'
  }
  const shared = classifyRepublishPublicationError(value)
  if (shared === 'transient') return 'transient'
  if (shared === 'authority') return 'authority'
  return 'deterministic'
}

function children(value: object): unknown[] {
  const out: unknown[] = []
  if (value instanceof AggregateError) out.push(...value.errors)
  else {
    const errors = field(value, 'errors')
    if (Array.isArray(errors)) out.push(...errors)
  }
  const cause = field(value, 'cause')
  if (cause !== undefined && cause !== null) out.push(cause)
  return out
}

const MAX_DEPTH = 8

export function classifyTierAFailure(error: unknown): TierAFailureVerdict {
  const classes: TierAFailureClass[] = []
  const seen = new Set<unknown>()
  const note = (cls: TierAFailureClass): void => {
    if (!classes.includes(cls)) classes.push(cls)
  }
  const visit = (value: unknown, depth: number): void => {
    if (value === null || value === undefined) return
    if (typeof value !== 'object') {
      note(TRANSIENT_MESSAGE.test(String(value)) ? 'transient' : 'deterministic')
      return
    }
    if (seen.has(value)) return
    seen.add(value)
    const decisive = decisiveClass(value)
    if (decisive !== null) {
      note(decisive)
      return
    }
    const inner = depth < MAX_DEPTH ? children(value) : []
    if (inner.length === 0) {
      note(leafClass(value))
      return
    }
    for (const child of inner) visit(child, depth + 1)
  }
  visit(error, 0)
  if (classes.length === 0) classes.push('deterministic')
  return { retryable: classes.every((cls) => RETRYABLE.has(cls)), classes }
}
