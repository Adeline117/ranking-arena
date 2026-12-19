/**
 * Classifies a failed leaderboard capture and produces a bounded, scrubbed
 * description of it, so the cause of a failed attempt can be read from the
 * database instead of from a worker host's local logs (#1643).
 *
 * The attempt ledger's `reason_code` column is limited by a CHECK constraint
 * to a fixed list. The finer class produced here is therefore carried in the
 * attempt's diagnostic RAW object (`arena.raw_objects.meta.failure_diagnosis`)
 * and only mapped onto a ledger value the constraint already accepts.
 *
 * Pure module: no I/O, no clock, no environment access.
 */
import type {
  LeaderboardAcquisitionFailureStage,
  LeaderboardAcquisitionReasonCode,
} from './acquisition-attempts'

export const CAPTURE_FAILURE_DIAGNOSIS_VERSION = 1 as const
export const CAPTURE_FAILURE_TEXT_MAX_LENGTH = 500
const CAPTURE_FAILURE_NAME_MAX_LENGTH = 80
const MAX_CHAIN_NODES = 24
const MAX_CHAIN_DEPTH = 6
// Every regex below — classification and scrubbing alike — runs on error text
// of unbounded size (a browser log can be megabytes). Each message is cut to
// this length when it is read off the error, before any pattern sees it, so
// the failure path cannot stall the worker's event loop.
const MAX_SCRUB_INPUT_LENGTH = 8_000

export type CaptureFailureClass =
  /** The local browser could not be started (nothing was sent upstream). */
  | 'browser_launch_failed'
  /** Upstream refused the request: HTTP 401/403. */
  | 'blocked_403'
  /** Upstream answered with a human-verification page. */
  | 'captcha_challenge'
  /** Upstream throttled the request: HTTP 429. */
  | 'rate_limited'
  /** The source circuit was open; no request was sent. */
  | 'circuit_open'
  | 'timeout'
  | 'upstream_5xx'
  /** DNS, connection or transport failure before an HTTP answer. */
  | 'network_error'
  | 'parse_error'
  /** The snapshot was recorded but failed its population count check. */
  | 'count_gate_rejected'
  /** A definite upstream "this data is not public" answer. */
  | 'source_declined'
  | 'unknown'

export interface CaptureFailureDiagnosis {
  version: typeof CAPTURE_FAILURE_DIAGNOSIS_VERSION
  failure_class: CaptureFailureClass
  /** Constructor/`name` of the outermost error, scrubbed and bounded. */
  error_name: string
  /** Scrubbed error text, at most CAPTURE_FAILURE_TEXT_MAX_LENGTH characters. */
  error_text: string
  /** HTTP status carried by a typed upstream error, when there is one. */
  http_status: number | null
}

type ProcessingFailureReasonCode = Exclude<
  LeaderboardAcquisitionReasonCode,
  'legacy_unverified' | 'lease_lost' | 'worker_crash' | 'stale_timeout'
>

interface ErrorLike {
  name: string
  message: string
  status: number | null
  code: string | null
  cause: unknown
  errors: readonly unknown[]
}

function readField(value: object, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function boundedText(value: string): string {
  return value.length > MAX_SCRUB_INPUT_LENGTH ? value.slice(0, MAX_SCRUB_INPUT_LENGTH) : value
}

function toErrorLike(value: unknown): ErrorLike {
  if (typeof value !== 'object' || value === null) {
    return {
      name: typeof value,
      message: value === undefined ? '' : boundedText(String(value)),
      status: null,
      code: null,
      cause: undefined,
      errors: [],
    }
  }
  const name = readField(value, 'name')
  const message = readField(value, 'message')
  const status = readField(value, 'status')
  const code = readField(value, 'code')
  const errors = readField(value, 'errors')
  return {
    name: typeof name === 'string' && name.length > 0 ? boundedText(name) : 'Error',
    message: typeof message === 'string' ? boundedText(message) : '',
    status:
      typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
        ? status
        : null,
    code: typeof code === 'string' ? code : null,
    cause: readField(value, 'cause'),
    errors: Array.isArray(errors) ? errors : [],
  }
}

/** Outermost error first, then causes and aggregated errors, breadth-first. */
function flattenErrorChain(root: unknown): ErrorLike[] {
  const chain: ErrorLike[] = []
  const seen = new Set<unknown>()
  let frontier: unknown[] = [root]
  for (let depth = 0; depth < MAX_CHAIN_DEPTH && frontier.length > 0; depth += 1) {
    const next: unknown[] = []
    for (const value of frontier) {
      if (chain.length >= MAX_CHAIN_NODES) return chain
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) continue
        seen.add(value)
      }
      const node = toErrorLike(value)
      chain.push(node)
      if (node.cause !== undefined && node.cause !== null) next.push(node.cause)
      next.push(...node.errors)
    }
    frontier = next
  }
  return chain
}

const BROWSER_LAUNCH_PATTERN =
  /mach_port_rendezvous|bootstrap_check_in|browserType\.launch|Failed to launch|Executable doesn't exist|ProcessSingleton|SingletonLock|browser (?:process )?(?:exited|crashed) (?:during|before) launch/i
const CAPTCHA_PATTERN =
  /captcha|cf[-_]chl|cf-mitigated|turnstile|geetest|just a moment|verify (?:that )?you are (?:a )?human|human verification|人机验证|安全验证/i
const COUNT_GATE_PATTERN = /count check FAILED/
// Linear by construction: each quantified run is followed by a token the run
// itself cannot match, so there is nothing to backtrack over.
const STATUS_CONTEXT = String.raw`(?:HTTP|status(?:[ _-]?code)?|replay|upstream|blocked upstream|got|returned|responded(?: with)?|response)\s*(?:[:=(]\s*)?`
const STATUS_5XX_PATTERN = new RegExp(
  `${STATUS_CONTEXT}5\\d\\d\\b|\\b5\\d\\d (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)`,
  'i'
)
const STATUS_BLOCKED_PATTERN = new RegExp(
  `${STATUS_CONTEXT}(?:401|403)\\b|\\b403 Forbidden|\\b401 Unauthorized`,
  'i'
)
const STATUS_RATE_LIMIT_PATTERN = new RegExp(`${STATUS_CONTEXT}429\\b|too many requests`, 'i')
const TIMEOUT_PATTERN = /time(?:d)? ?out|ETIMEDOUT|ESOCKETTIMEDOUT|deadline exceeded/i
const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])
const NETWORK_PATTERN =
  /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|net::ERR_|getaddrinfo/i
const PARSE_PATTERN =
  /Unexpected token|Unexpected end of JSON|is not valid JSON|JSON\.parse|failed to parse/i

/** Classes that describe only the transport, not what the upstream or host did. */
const GENERIC_FAILURE_CLASSES: ReadonlySet<CaptureFailureClass> = new Set<CaptureFailureClass>([
  'timeout',
  'network_error',
  'parse_error',
])

function classifyByStatus(status: number): CaptureFailureClass | null {
  if (status === 401 || status === 403) return 'blocked_403'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'upstream_5xx'
  return null
}

function classifyOne(error: ErrorLike): CaptureFailureClass {
  const { name, message } = error
  if (name === 'CircuitOpenError') return 'circuit_open'
  if (name === 'SourceDeclinedError' || error.code === 'SOURCE_DECLINED_NOT_PUBLIC') {
    return 'source_declined'
  }
  // A launch failure is local: check it before anything that would attribute
  // the failure to the upstream (a launch log can contain the word "timeout").
  if (BROWSER_LAUNCH_PATTERN.test(message)) return 'browser_launch_failed'
  if (CAPTCHA_PATTERN.test(message)) return 'captcha_challenge'
  if (COUNT_GATE_PATTERN.test(message)) return 'count_gate_rejected'
  if (error.status !== null) {
    const byStatus = classifyByStatus(error.status)
    if (byStatus) return byStatus
  }
  if (STATUS_BLOCKED_PATTERN.test(message)) return 'blocked_403'
  if (STATUS_RATE_LIMIT_PATTERN.test(message)) return 'rate_limited'
  if (STATUS_5XX_PATTERN.test(message)) return 'upstream_5xx'
  if (name === 'TimeoutError' || TIMEOUT_PATTERN.test(message)) return 'timeout'
  if (error.code === 'UND_ERR_CONNECT_TIMEOUT' || error.code === 'ETIMEDOUT') return 'timeout'
  if ((error.code && NETWORK_CODES.has(error.code)) || NETWORK_PATTERN.test(message)) {
    return 'network_error'
  }
  if (name === 'SyntaxError' || name === 'ZodError' || PARSE_PATTERN.test(message)) {
    return 'parse_error'
  }
  return 'unknown'
}

// --- scrubbing --------------------------------------------------------------

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const LONE_SURROGATE_PATTERN =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const SENSITIVE_HEADER_NAMES = String.raw`(?:set-cookie|cookie|proxy-authorization|authorization|x-[\w-]*(?:token|key|secret|sign|signature|auth)[\w-]*|[\w-]*(?:access|api)-(?:key|sign|signature|passphrase|token)[\w-]*)`
/** `"cookie": "a=b; c=d"` — a quoted header value. */
const QUOTED_HEADER_PATTERN = new RegExp(
  `(["']?)\\b(${SENSITIVE_HEADER_NAMES})\\1\\s*[:=]\\s*(?:"[^"\\n]*"|'[^'\\n]*')`,
  'gi'
)
/** `Cookie: a=b; c=d` — an unquoted header value runs to the end of its line. */
const LINE_HEADER_PATTERN = new RegExp(`\\b(${SENSITIVE_HEADER_NAMES})\\s*[:=][^\\n]*`, 'gi')
const URL_PATTERN = /\b([a-z][a-z0-9+.-]{1,15}):\/\/[^\s"'<>`)\]]+/gi
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic|Digest)\s+[A-Za-z0-9._~+/=-]{4,}/gi
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g
const SECRET_ASSIGNMENT_PATTERN =
  /\b((?:[\w-]*(?:api[_-]?key|access[_-]?key|token|secret|password|passwd|passphrase|signature|session[_-]?id|credential)[\w-]*)|key|pwd|sid|sign|auth|cf_clearance)(["']?\s*[=:]\s*)(?!\[redacted)(?:"[^"\n]*"|'[^'\n]*'|[^\s&;,"')\]}]+)/gi
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g
const HOME_PATH_PATTERN = /(\/(?:Users|home)\/)[^/\s"'`:]+/g
const WINDOWS_HOME_PATTERN = /([A-Za-z]:\\Users\\)[^\\\s"'`:]+/g
const LONG_HEX_PATTERN = /(?<![A-Za-z0-9])[A-Fa-f0-9]{32,}(?![A-Za-z0-9])/g
const LONG_OPAQUE_PATTERN =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g

function scrubUrl(match: string): string {
  let url = match
  let trailing = ''
  const trailingMatch = /[.,;:!?]+$/.exec(url)
  if (trailingMatch) {
    trailing = trailingMatch[0]
    url = url.slice(0, -trailing.length)
  }
  const schemeEnd = url.indexOf('://') + 3
  let rest = url.slice(schemeEnd)
  const cut = rest.search(/[?#]/)
  const hadQuery = cut !== -1
  if (hadQuery) rest = rest.slice(0, cut)
  const pathStart = rest.indexOf('/')
  const authority = pathStart === -1 ? rest : rest.slice(0, pathStart)
  const path = pathStart === -1 ? '' : rest.slice(pathStart)
  const at = authority.lastIndexOf('@')
  const host = at === -1 ? authority : `[redacted]@${authority.slice(at + 1)}`
  return `${url.slice(0, schemeEnd)}${host}${path}${hadQuery ? '?[redacted]' : ''}${trailing}`
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  let head = text.slice(0, Math.max(0, maxLength - 1))
  // Never end on half of a surrogate pair: strict canonical JSON rejects it.
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1)
  return `${head}…`
}

/**
 * Bounded, single-line, well-formed text with URL query strings, URL
 * credentials, cookies, authorization headers, tokens, e-mail addresses and
 * home-directory user names removed. Over-redaction is intended: the text is
 * stored in the database and read by operators, never parsed back.
 */
export function scrubFailureText(
  value: unknown,
  maxLength: number = CAPTURE_FAILURE_TEXT_MAX_LENGTH
): string {
  if (!Number.isInteger(maxLength) || maxLength < 1) {
    throw new RangeError('[ingest] failure text max length must be a positive integer')
  }
  let text = typeof value === 'string' ? value : value == null ? '' : String(value)
  if (text.length > MAX_SCRUB_INPUT_LENGTH) text = text.slice(0, MAX_SCRUB_INPUT_LENGTH)
  text = text
    .replace(ANSI_PATTERN, '')
    .replace(LONE_SURROGATE_PATTERN, '\uFFFD')
    // Header values are redacted while line structure is still intact.
    .replace(QUOTED_HEADER_PATTERN, '$1$2$1: [redacted]')
    .replace(LINE_HEADER_PATTERN, '$1: [redacted]')
    .replace(URL_PATTERN, scrubUrl)
    .replace(AUTH_SCHEME_PATTERN, '$1 [redacted]')
    .replace(JWT_PATTERN, '[redacted-jwt]')
    .replace(SECRET_ASSIGNMENT_PATTERN, '$1$2[redacted]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(HOME_PATH_PATTERN, '$1[user]')
    .replace(WINDOWS_HOME_PATTERN, '$1[user]')
    .replace(LONG_HEX_PATTERN, '[redacted-hex]')
    .replace(LONG_OPAQUE_PATTERN, '[redacted-token]')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  return truncate(text, maxLength)
}

function chainText(chain: readonly ErrorLike[]): string {
  const parts: string[] = []
  let joined = ''
  for (const node of chain) {
    const message = node.message.trim()
    if (message.length === 0 || joined.includes(message)) continue
    parts.push(parts.length === 0 ? message : `${node.name}: ${message}`)
    joined = parts.join('\n')
    if (joined.length > MAX_SCRUB_INPUT_LENGTH) break
  }
  // Newlines keep header redaction line-scoped; the scrubber flattens them.
  return parts.join('\n| caused by ')
}

/**
 * Diagnose one failure from the whole error chain (causes and aggregated
 * errors), outermost first.
 */
export function diagnoseCaptureFailure(cause: unknown): CaptureFailureDiagnosis {
  const chain = flattenErrorChain(cause)
  // A generic transport wrapper ("fetch failed", a timeout) must not hide a
  // cause that names what happened: the first specific class anywhere in the
  // chain wins, then the first generic one.
  let failureClass: CaptureFailureClass = 'unknown'
  for (const node of chain) {
    const nodeClass = classifyOne(node)
    if (nodeClass === 'unknown') continue
    if (!GENERIC_FAILURE_CLASSES.has(nodeClass)) {
      failureClass = nodeClass
      break
    }
    if (failureClass === 'unknown') failureClass = nodeClass
  }
  const outermost = chain[0]
  return {
    version: CAPTURE_FAILURE_DIAGNOSIS_VERSION,
    failure_class: failureClass,
    error_name: scrubFailureText(outermost?.name ?? 'unknown', CAPTURE_FAILURE_NAME_MAX_LENGTH),
    error_text: scrubFailureText(chainText(chain)),
    http_status: chain.find((node) => node.status !== null)?.status ?? null,
  }
}

/**
 * Map a diagnosis onto a `reason_code` the ledger's CHECK constraint already
 * accepts. Only the two generic pre-capture defaults are refined; a
 * stage-specific reason (parse, validation, manifest, RAW persistence,
 * finalisation) is always kept, because it records where processing stopped.
 */
export function ledgerReasonCodeForCaptureFailure(
  stageReason: ProcessingFailureReasonCode,
  failureStage: LeaderboardAcquisitionFailureStage,
  failureClass: CaptureFailureClass
): ProcessingFailureReasonCode {
  if (failureStage !== 'session_open' && failureStage !== 'upstream_fetch') return stageReason
  if (stageReason !== 'unknown_failure' && stageReason !== 'upstream_unavailable') {
    return stageReason
  }
  switch (failureClass) {
    case 'blocked_403':
    case 'captcha_challenge':
    case 'rate_limited':
    case 'circuit_open':
      return 'upstream_blocked'
    case 'upstream_5xx':
      return 'upstream_http_error'
    case 'timeout':
    case 'network_error':
      return 'upstream_unavailable'
    case 'browser_launch_failed':
      // A local runtime failure must not be attributed to the upstream.
      return 'unknown_failure'
    case 'parse_error':
    case 'count_gate_rejected':
    case 'source_declined':
    case 'unknown':
      return stageReason
  }
}
