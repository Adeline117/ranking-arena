import {
  CAPTURE_FAILURE_TEXT_MAX_LENGTH,
  type CaptureFailureClass,
  diagnoseCaptureFailure,
  ledgerReasonCodeForCaptureFailure,
  scrubFailureText,
} from '../capture-failure-diagnosis'
import { LeaderboardCaptureUpstreamError } from '../fetch/capture'
import { CircuitOpenError } from '../fetch/circuit'
import { BlockedUpstreamError } from '../fetch/rate-limiter'
import { SourceDeclinedError } from '../fetch/source-declined'

// The exact Chromium line from the 2026-12-16 incident (worker error log),
// wrapped the way Playwright reports a browser that died during launch.
const CHROMIUM_1216_LINE =
  '[pid=24334][err] [1216/100542.838121:FATAL:base/apple/mach_port_rendezvous_mac.cc:159] ' +
  'Check failed: kr == KERN_SUCCESS. bootstrap_check_in ' +
  'org.chromium.Chromium.MachPortRendezvousServer.24334: unknown error code (141)'

function named(name: string, message: string, extra: Record<string, unknown> = {}): Error {
  const error = new Error(message)
  error.name = name
  return Object.assign(error, extra)
}

describe('diagnoseCaptureFailure', () => {
  it('classifies the 2026-12-16 Chromium launch failure as browser_launch_failed', () => {
    const error = new Error(
      'browserType.launch: Target page, context or browser has been closed\n' +
        'Browser logs:\n\n' +
        '<launching> /Users/someone/Library/Caches/ms-playwright/chromium-1200/chrome-mac/Chromium.app/Contents/MacOS/Chromium --headless\n' +
        `<launched> pid=24334\n${CHROMIUM_1216_LINE}\n` +
        'Call log:\n  - <launching> ... Timeout 180000ms'
    )
    const diagnosis = diagnoseCaptureFailure(error)
    expect(diagnosis.failure_class).toBe('browser_launch_failed')
    expect(diagnosis.error_text).toContain('mach_port_rendezvous_mac.cc:159')
    expect(diagnosis.error_text).toContain('unknown error code (141)')
    expect(diagnosis.error_text).not.toContain('someone')
    expect(diagnosis.error_text.length).toBeLessThanOrEqual(CAPTURE_FAILURE_TEXT_MAX_LENGTH)
    expect(diagnosis.http_status).toBeNull()
  })

  it('classifies the bare 12-16 Chromium line too', () => {
    expect(diagnoseCaptureFailure(new Error(CHROMIUM_1216_LINE)).failure_class).toBe(
      'browser_launch_failed'
    )
  })

  const cases: ReadonlyArray<[CaptureFailureClass, unknown]> = [
    ['browser_launch_failed', new Error("browserType.launch: Executable doesn't exist at /x")],
    ['blocked_403', new BlockedUpstreamError(403, 'https://api.example.com/board?page=1')],
    ['blocked_403', new Error('[ingest] leaderboard replay 403 for https://api.example.com/b')],
    ['rate_limited', new BlockedUpstreamError(429, 'https://api.example.com/board')],
    [
      'captcha_challenge',
      new BlockedUpstreamError(403, 'https://www.btcc.com/documentary/trader/page', 'challenge'),
    ],
    ['captcha_challenge', new Error('page title "Just a moment..." — challenge not solved')],
    ['captcha_challenge', new Error('geetest captcha required before leaderboard XHR')],
    ['circuit_open', new CircuitOpenError('btcc', Date.UTC(2026, 11, 16, 20, 0, 0))],
    ['timeout', named('TimeoutError', 'page.waitForResponse: Timeout 30000ms exceeded.')],
    ['timeout', new Error('The operation timed out')],
    ['upstream_5xx', new Error('[ingest] leaderboard replay 502 for https://api.example.com/b')],
    ['upstream_5xx', named('HttpError', 'bad gateway', { status: 503 })],
    ['network_error', new TypeError('fetch failed', { cause: named('Error', 'x', {}) })],
    [
      'network_error',
      named('Error', 'getaddrinfo ENOTFOUND api.example.com', { code: 'ENOTFOUND' }),
    ],
    ['parse_error', new SyntaxError('Unexpected token < in JSON at position 0')],
    ['parse_error', named('ZodError', 'Required at "data.list"')],
    [
      'count_gate_rejected',
      new Error(
        'count check FAILED: actual=12 baseline=480 — snapshot 91 recorded, serving keeps last good'
      ),
    ],
    ['source_declined', new SourceDeclinedError('leader set orders private', 40034)],
    ['unknown', new Error('something nobody anticipated')],
    ['unknown', 'a thrown string'],
    ['unknown', undefined],
  ]

  it.each(cases)('classifies %s', (expected, error) => {
    expect(diagnoseCaptureFailure(error).failure_class).toBe(expected)
  })

  it('reads the class from a wrapped cause when the wrapper says nothing', () => {
    const wrapper = new Error('[tier-a] btcc 30d failed', {
      cause: new BlockedUpstreamError(403, 'https://www.btcc.com/api/board'),
    })
    const diagnosis = diagnoseCaptureFailure(wrapper)
    expect(diagnosis.failure_class).toBe('blocked_403')
    expect(diagnosis.http_status).toBe(403)
    expect(diagnosis.error_name).toBe('Error')
    expect(diagnosis.error_text).toContain('caused by BlockedUpstreamError')
  })

  it('reads the class from aggregated errors', () => {
    const aggregate = new AggregateError(
      [new Error('first, uninformative'), new Error('upstream 500 from origin')],
      ''
    )
    expect(diagnoseCaptureFailure(aggregate).failure_class).toBe('upstream_5xx')
  })

  it('classifies a typed capture upstream error by its HTTP status', () => {
    const capture = {} as ConstructorParameters<typeof LeaderboardCaptureUpstreamError>[2]
    const error = new LeaderboardCaptureUpstreamError(
      502,
      'https://api.example.com/board',
      capture,
      new Error('bad gateway')
    )
    const diagnosis = diagnoseCaptureFailure(error)
    expect(diagnosis.failure_class).toBe('upstream_5xx')
    expect(diagnosis.http_status).toBe(502)
  })

  it('does not repeat a cause message the wrapper already quotes', () => {
    const inner = new Error('socket hang up')
    const outer = new Error(`request failed: ${inner.message}`, { cause: inner })
    expect(diagnoseCaptureFailure(outer).error_text).toBe('request failed: socket hang up')
  })

  it('survives a cyclic cause chain and hostile getters', () => {
    const a = new Error('a')
    const b = new Error('b', { cause: a })
    Object.assign(a, { cause: b })
    expect(diagnoseCaptureFailure(a).failure_class).toBe('unknown')

    const hostile = {
      get message(): string {
        throw new Error('getter exploded')
      },
    }
    expect(diagnoseCaptureFailure(hostile).failure_class).toBe('unknown')
  })

  it('classifies pathological whitespace runs in well under 100 ms', () => {
    for (const prefix of ['HTTP', 'status code', 'blocked upstream', 'got', 'time']) {
      const error = new Error(prefix + ' '.repeat(200_000))
      const startedAt = performance.now()
      const diagnosis = diagnoseCaptureFailure(error)
      expect(performance.now() - startedAt).toBeLessThan(100)
      expect(diagnosis.failure_class).toBe('unknown')
    }
    const nested = new Error('wrapper', {
      cause: new AggregateError(
        Array.from({ length: 40 }, () => new Error('status' + '\t'.repeat(200_000))),
        'HTTP' + ' '.repeat(200_000)
      ),
    })
    const startedAt = performance.now()
    diagnoseCaptureFailure(nested)
    expect(performance.now() - startedAt).toBeLessThan(100)
  })

  it.each([
    ['blocked_403', 'request failed: got 403 Forbidden'],
    ['blocked_403', 'server returned 401'],
    ['blocked_403', 'HTTP/1.1 403 Forbidden'],
    ['rate_limited', 'statusCode: 429'],
    ['rate_limited', 'status_code=429'],
    ['upstream_5xx', 'responded with 503'],
    ['upstream_5xx', 'origin said 502 Bad Gateway'],
    ['upstream_5xx', '504 Gateway Timeout'],
  ] as const)('reads %s from the free-text form %p', (expected, message) => {
    expect(diagnoseCaptureFailure(new Error(message)).failure_class).toBe(expected)
  })

  it('does not read a status out of unrelated numbers', () => {
    expect(diagnoseCaptureFailure(new Error('parsed 403 rows, expected 500')).failure_class).toBe(
      'unknown'
    )
  })

  it('prefers a specific cause over a generic outer transport error', () => {
    const status = (code: number) => Object.assign(new Error('upstream said no'), { status: code })
    expect(
      diagnoseCaptureFailure(new TypeError('fetch failed', { cause: status(403) })).failure_class
    ).toBe('blocked_403')
    expect(
      diagnoseCaptureFailure(new TypeError('fetch failed', { cause: status(429) })).failure_class
    ).toBe('rate_limited')
    expect(
      diagnoseCaptureFailure(new Error('The operation timed out', { cause: status(502) }))
        .failure_class
    ).toBe('upstream_5xx')
    expect(
      diagnoseCaptureFailure(
        new TypeError('fetch failed', {
          cause: new CircuitOpenError('btcc', Date.UTC(2026, 11, 16, 20, 0, 0)),
        })
      ).failure_class
    ).toBe('circuit_open')
    expect(
      diagnoseCaptureFailure(
        new AggregateError(
          [new Error('socket hang up'), new BlockedUpstreamError(403, 'https://x.test/b')],
          'fetch failed'
        )
      ).failure_class
    ).toBe('blocked_403')
    // Nothing more specific below: the generic outer class stands.
    expect(
      diagnoseCaptureFailure(
        new TypeError('fetch failed', { cause: new Error('The operation timed out') })
      ).failure_class
    ).toBe('network_error')
  })

  it('produces a plain JSON-serialisable, bounded record', () => {
    const diagnosis = diagnoseCaptureFailure(new Error('x'.repeat(5_000)))
    expect(JSON.parse(JSON.stringify(diagnosis))).toEqual(diagnosis)
    expect(diagnosis.error_text.length).toBeLessThanOrEqual(CAPTURE_FAILURE_TEXT_MAX_LENGTH)
    expect(Object.keys(diagnosis).sort()).toEqual(
      ['error_name', 'error_text', 'failure_class', 'http_status', 'version'].sort()
    )
  })
})

describe('scrubFailureText', () => {
  it('strips URL query strings, fragments and credentials but keeps host and path', () => {
    const text = scrubFailureText(
      'GET https://user:hunter2@api.example.com/v1/board?apiKey=abc123&sign=zzz#frag failed, ' +
        'then http://proxy.internal:8080/x.'
    )
    expect(text).toBe(
      'GET https://[redacted]@api.example.com/v1/board?[redacted] failed, ' +
        'then http://proxy.internal:8080/x.'
    )
  })

  it('redacts cookie and authorization headers', () => {
    const text = scrubFailureText(
      'request headers:\nCookie: sessionid=abc; cf_clearance=def\n' +
        'Authorization: Bearer abc.def.ghi\nAccept: application/json'
    )
    expect(text).toBe(
      'request headers: Cookie: [redacted] Authorization: [redacted] Accept: application/json'
    )
  })

  it('redacts quoted header values inside serialised objects', () => {
    const text = scrubFailureText(
      '{"cookie":"a=b; c=d","x-api-key":"k-123","accept":"*/*"} rejected'
    )
    expect(text).toBe('{"cookie": [redacted],"x-api-key": [redacted],"accept":"*/*"} rejected')
  })

  it('redacts bearer tokens, JWTs and secret assignments', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
    const text = scrubFailureText(
      `used Bearer abcdef123456 and ${jwt}; access_token=tok123, password: "p w", api-key=K9`
    )
    expect(text).not.toContain('abcdef123456')
    expect(text).not.toContain(jwt)
    expect(text).not.toContain('tok123')
    expect(text).not.toContain('p w')
    expect(text).not.toContain('K9')
    expect(text).toContain('access_token=[redacted]')
  })

  it('redacts exchange API-key headers and key assignments, including UUID values', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000'
    expect(
      scrubFailureText(
        `headers:\nACCESS-KEY: ${uuid}\nOK-ACCESS-KEY: ${uuid}\nOK-ACCESS-SIGN: abc=\nACCESS-PASSPHRASE: pp\nAccept: */*`
      )
    ).toBe(
      'headers: ACCESS-KEY: [redacted] OK-ACCESS-KEY: [redacted] OK-ACCESS-SIGN: [redacted] ' +
        'ACCESS-PASSPHRASE: [redacted] Accept: */*'
    )
    expect(scrubFailureText(`{"OK-ACCESS-KEY":"${uuid}","key":"${uuid}","n":1}`)).toBe(
      '{"OK-ACCESS-KEY": [redacted],"key":[redacted],"n":1}'
    )
    const assignments = scrubFailureText(
      `accessKey=${uuid} then key=${uuid}, access_key: ${uuid}; monkey=banana`
    )
    expect(assignments).not.toContain(uuid)
    expect(assignments).toBe(
      'accessKey=[redacted] then key=[redacted], access_key: [redacted]; monkey=banana'
    )
  })

  it('redacts e-mail addresses and home directory user names', () => {
    const text = scrubFailureText(
      'login as trader.one+x@example.co.uk failed; profile at /Users/jane/Library/x and /home/bob/.cache'
    )
    expect(text).toBe(
      'login as [redacted-email] failed; profile at /Users/[user]/Library/x and /home/[user]/.cache'
    )
  })

  it('redacts long hex and opaque token-like runs', () => {
    const hex = 'a'.repeat(8) + '0123456789abcdef'.repeat(3)
    const opaque = 'Zx9'.repeat(15)
    const text = scrubFailureText(`hash ${hex} token ${opaque} end`)
    expect(text).toBe('hash [redacted-hex] token [redacted-token] end')
  })

  it('flattens control characters and ANSI colour codes to one line', () => {
    expect(scrubFailureText('a\n\tb\r\n\u001b[31mred\u001b[0m\u0000c')).toBe('a b red c')
  })

  it('caps the length at 500 by default and marks the cut', () => {
    const text = scrubFailureText('word '.repeat(400))
    expect(text.length).toBe(CAPTURE_FAILURE_TEXT_MAX_LENGTH)
    expect(text.endsWith('…')).toBe(true)
    expect(scrubFailureText('abcdef', 4)).toBe('abc…')
  })

  it('never emits a lone surrogate, including at the cut', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    expect(scrubFailureText('bad \uD83D tail')).toBe('bad \uFFFD tail')
    const cut = scrubFailureText(`${'a'.repeat(8)}\u{1F600}${'b'.repeat(8)}`, 10)
    expect(lone.test(cut)).toBe(false)
    expect(cut.length).toBeLessThanOrEqual(10)
  })

  it('accepts non-string input and rejects a bad bound', () => {
    expect(scrubFailureText(null)).toBe('')
    expect(scrubFailureText(404)).toBe('404')
    expect(() => scrubFailureText('x', 0)).toThrow(RangeError)
  })

  it('leaves the 12-16 Chromium line readable', () => {
    expect(scrubFailureText(CHROMIUM_1216_LINE)).toBe(CHROMIUM_1216_LINE)
  })
})

describe('ledgerReasonCodeForCaptureFailure', () => {
  // Values the production CHECK on leaderboard_acquisition_outcomes.reason_code
  // accepts for a processing_failed outcome (migration 20260722030000).
  const allowed = new Set([
    'upstream_blocked',
    'upstream_http_error',
    'upstream_unavailable',
    'pagination_partial',
    'pagination_unknown',
    'population_partial',
    'population_unknown',
    'parse_failed',
    'validation_failed',
    'manifest_failed',
    'raw_persistence_failed',
    'attempt_finalize_failed',
    'unknown_failure',
  ])
  const classes: CaptureFailureClass[] = [
    'browser_launch_failed',
    'blocked_403',
    'captcha_challenge',
    'rate_limited',
    'circuit_open',
    'timeout',
    'upstream_5xx',
    'network_error',
    'parse_error',
    'count_gate_rejected',
    'source_declined',
    'unknown',
  ]

  it('only ever returns a value the existing CHECK constraint accepts', () => {
    for (const failureClass of classes) {
      for (const stage of ['session_open', 'upstream_fetch'] as const) {
        for (const reason of ['unknown_failure', 'upstream_unavailable'] as const) {
          expect(allowed.has(ledgerReasonCodeForCaptureFailure(reason, stage, failureClass))).toBe(
            true
          )
        }
      }
    }
  })

  it.each([
    ['blocked_403', 'upstream_blocked'],
    ['captcha_challenge', 'upstream_blocked'],
    ['rate_limited', 'upstream_blocked'],
    ['circuit_open', 'upstream_blocked'],
    ['upstream_5xx', 'upstream_http_error'],
    ['timeout', 'upstream_unavailable'],
    ['network_error', 'upstream_unavailable'],
    ['browser_launch_failed', 'unknown_failure'],
    ['unknown', 'unknown_failure'],
    ['parse_error', 'unknown_failure'],
  ] as const)('maps %s during upstream_fetch to %s', (failureClass, expected) => {
    expect(
      ledgerReasonCodeForCaptureFailure('unknown_failure', 'upstream_fetch', failureClass)
    ).toBe(expected)
  })

  it('does not blame the upstream for a local browser failure while opening the session', () => {
    expect(
      ledgerReasonCodeForCaptureFailure(
        'upstream_unavailable',
        'session_open',
        'browser_launch_failed'
      )
    ).toBe('unknown_failure')
    expect(
      ledgerReasonCodeForCaptureFailure('upstream_unavailable', 'session_open', 'unknown')
    ).toBe('upstream_unavailable')
  })

  it('keeps every stage-specific reason untouched', () => {
    expect(
      ledgerReasonCodeForCaptureFailure('parse_failed', 'parse_validate_manifest', 'blocked_403')
    ).toBe('parse_failed')
    expect(
      ledgerReasonCodeForCaptureFailure('raw_persistence_failed', 'raw_persistence', 'timeout')
    ).toBe('raw_persistence_failed')
    expect(
      ledgerReasonCodeForCaptureFailure('unknown_failure', 'parse_validate_manifest', 'timeout')
    ).toBe('unknown_failure')
  })
})
