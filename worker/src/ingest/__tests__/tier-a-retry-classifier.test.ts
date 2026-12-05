import { classifyTierAFailure } from '../tier-a-retry-classifier'

function named(name: string, message: string, extra: Record<string, unknown> = {}): Error {
  const error = new Error(message)
  error.name = name
  Object.assign(error, extra)
  return error
}

/** Shape of a per-window failure in processTierA: a wrapper with the cause. */
function windowFailure(cause: unknown, timeframe = 90): Error {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return new Error(`[tier-a] bingx ${timeframe}d failed: ${detail}`, { cause })
}

/** Shape of the job-level aggregate in processTierA. */
function windowsAggregate(errors: Error[]): AggregateError {
  return new AggregateError(errors, `[tier-a] bingx: ${errors.length}/3 native windows failed`)
}

const TRUST_GATE_SHIFT =
  'acquisition trust gate FAILED: acquisition=complete, population=unknown, source_run=42, ' +
  'exhaustion=[duplicate rows 31 > declared 0; end signal reported_total_pages does not hold: ' +
  'termination=empty_page, pages=24, last page rows=0, page size=50]'

describe('classifyTierAFailure', () => {
  describe('transient infrastructure failures re-run', () => {
    it.each([
      ['DB connect timeout', new Error('timeout exceeded when trying to connect')],
      ['EAUTHTIMEOUT', new Error('(EAUTHTIMEOUT) timeout while waiting for message')],
      ['capture timeout', new Error('[ingest] capture timeout (okx_spot)')],
      [
        'statement timeout (SQLSTATE 57014)',
        Object.assign(new Error('canceling statement due to statement timeout'), {
          code: '57014',
        }),
      ],
      [
        'lock not available (SQLSTATE 55P03)',
        Object.assign(new Error('could not obtain lock'), { code: '55P03' }),
      ],
      ['lock timeout', new Error('lock timeout while publishing')],
      ['connection reset', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
      ['stalled job (worker restart)', new Error('job stalled more than allowable limit')],
      ['page deadline', named('PageFetchDeadlineError', 'page fetch deadline exceeded')],
      [
        'upstream 502',
        named('LeaderboardCaptureUpstreamError', 'leaderboard capture upstream 502', {
          status: 502,
        }),
      ],
      ['replay 503', new Error('[ingest] replay 503 for https://example.test/board')],
    ])('%s', (_label, error) => {
      expect(classifyTierAFailure(windowsAggregate([windowFailure(error)]))).toEqual({
        retryable: true,
        classes: ['transient'],
      })
    })

    it('an upstream failure without a canonical response is classified by its cause', () => {
      const error = named(
        'LeaderboardCaptureUpstreamError',
        'leaderboard capture failed before a canonical response',
        { status: null, cause: new Error('[ingest] capture timeout (xt)') }
      )
      expect(classifyTierAFailure(error).retryable).toBe(true)
    })
  })

  describe('board recomputed mid-capture re-runs', () => {
    it.each([
      ['duplicates + end signal', TRUST_GATE_SHIFT],
      [
        'reported total drifted',
        'acquisition trust gate FAILED: acquisition=complete, population=unknown, source_run=7, ' +
          'exhaustion=[reported_total_drift does not hold: min=980, max=1060, last=1060, spread=80, ' +
          'distinct=990, gap to last=70, duplicate=3, allowance=10]',
      ],
      [
        'first page re-read differs',
        'acquisition trust gate FAILED: acquisition=complete, population=unknown, source_run=7, ' +
          'exhaustion=[first page re-read differs (http 200)]',
      ],
    ])('%s', (_label, message) => {
      expect(classifyTierAFailure(windowFailure(new Error(message)))).toEqual({
        retryable: true,
        classes: ['board_shift'],
      })
    })

    it('a mix of board shift and transient failures across windows re-runs', () => {
      const error = windowsAggregate([
        windowFailure(new Error(TRUST_GATE_SHIFT), 90),
        windowFailure(new Error('timeout exceeded when trying to connect'), 30),
      ])
      expect(classifyTierAFailure(error)).toEqual({
        retryable: true,
        classes: ['board_shift', 'transient'],
      })
    })
  })

  describe('never re-runs', () => {
    it.each([
      [
        'count gate (held/shift)',
        new Error('count check FAILED: actual=812 baseline=1900 — snapshot 9 recorded'),
        'count_gated',
      ],
      [
        '403 from the capture',
        named('LeaderboardCaptureUpstreamError', 'leaderboard capture upstream 403 for x', {
          status: 403,
        }),
        'blocked',
      ],
      [
        '429 rate limited',
        named('BlockedUpstreamError', '[ingest] blocked upstream (429): x', { status: 429 }),
        'blocked',
      ],
      ['blocked message only', new Error('[ingest] blocked upstream (403): x'), 'blocked'],
      ['circuit open', named('CircuitOpenError', '[ingest] circuit open for bingx'), 'blocked'],
      [
        'parser failure',
        new TypeError('[tier-a] captured parser page is not bound'),
        'deterministic',
      ],
      [
        'structural trust-gate failure',
        new Error(
          'acquisition trust gate FAILED: acquisition=complete, population=unknown, source_run=1, ' +
            'exhaustion=[rejected rows 3; duplicate rows 2 > declared 0]'
        ),
        'deterministic',
      ],
      [
        'trust gate without completeness block',
        new Error(
          'acquisition trust gate FAILED: acquisition=partial, population=unknown, source_run=1, ' +
            'capture=[termination=page_cap]'
        ),
        'deterministic',
      ],
      ['unknown error', new Error('something nobody has seen before'), 'deterministic'],
      ['404 gone', named('UpstreamGoneError', '[ingest] replay 404 for x'), 'deterministic'],
    ])('%s', (_label, error, cls) => {
      expect(classifyTierAFailure(windowsAggregate([windowFailure(error)]))).toEqual({
        retryable: false,
        classes: [cls],
      })
    })

    it('one non-retryable window vetoes the re-run of a round with transient windows', () => {
      const error = windowsAggregate([
        windowFailure(new Error('timeout exceeded when trying to connect'), 7),
        windowFailure(named('BlockedUpstreamError', '[ingest] blocked upstream (403): x'), 30),
      ])
      expect(classifyTierAFailure(error)).toEqual({
        retryable: false,
        classes: ['transient', 'blocked'],
      })
    })

    it('a count-gated window vetoes the re-run even beside a board shift', () => {
      const error = windowsAggregate([
        windowFailure(new Error(TRUST_GATE_SHIFT), 90),
        windowFailure(new Error('count check FAILED: actual=1 baseline=2'), 30),
      ])
      expect(classifyTierAFailure(error).retryable).toBe(false)
    })

    it('a lost execution authority is not re-run', () => {
      const error = Object.assign(named('SourceJobExecutionError', 'ownership lost'), {
        code: 'ownership_lost',
      })
      expect(classifyTierAFailure(error)).toEqual({ retryable: false, classes: ['authority'] })
    })

    it('an empty or missing error is not re-run', () => {
      expect(classifyTierAFailure(undefined).retryable).toBe(false)
      expect(classifyTierAFailure(new AggregateError([], 'empty')).retryable).toBe(false)
    })
  })
})
