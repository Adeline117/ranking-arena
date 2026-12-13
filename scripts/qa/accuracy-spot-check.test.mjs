import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FIELDS,
  PLATFORM_CATALOG,
  ageHours,
  classifyFetchError,
  classifyField,
  classifyTrader,
  drawdownMagnitude,
  executionOrder,
  lookbackHoursFor,
  normaliseExchange,
  normalisePublished,
  recentRange,
  renderMarkdown,
  sampleIndexes,
  sampleTraders,
  summariseCombo,
  toNumber,
  traderVerdict,
} from './accuracy-spot-check-core.mjs'

// ── Sampler ──

test('a board no larger than the sample is checked whole', () => {
  assert.deepEqual(sampleIndexes(0, 20), [])
  assert.deepEqual(sampleIndexes(3, 20), [0, 1, 2])
  assert.deepEqual(sampleIndexes(20, 20).length, 20)
})

test('the sample is the top five plus one row from each equal stratum of the rest', () => {
  const picked = sampleIndexes(500, 20)
  assert.equal(picked.length, 20)
  assert.deepEqual(picked.slice(0, 5), [0, 1, 2, 3, 4])
  // 15 strata of width 33 over rows 5..499: exactly one pick in each.
  const width = 495 / 15
  picked.slice(5).forEach((index, stratum) => {
    assert.ok(index >= 5 + Math.floor(stratum * width), `row ${index} below stratum ${stratum}`)
    assert.ok(index < 5 + (stratum + 1) * width, `row ${index} above stratum ${stratum}`)
  })
  assert.ok(picked.at(-1) >= 467, 'the last stratum reaches the tail of the board')
})

test('sampling is deterministic per seed and moves with the seed', () => {
  assert.deepEqual(sampleIndexes(500, 20, { seed: 7 }), sampleIndexes(500, 20, { seed: 7 }))
  assert.notDeepEqual(sampleIndexes(500, 20, { seed: 7 }), sampleIndexes(500, 20, { seed: 8 }))
  assert.deepEqual(sampleIndexes(500, 20, { seed: 8 }).slice(0, 5), [0, 1, 2, 3, 4])
})

test('picks are unique, ascending, in range, for awkward sizes', () => {
  for (const [total, size, top] of [
    [21, 20, 5],
    [22, 6, 2],
    [1000, 3, 5],
    [7, 6, 1],
  ]) {
    const picked = sampleIndexes(total, size, { top })
    assert.equal(new Set(picked).size, picked.length)
    assert.deepEqual(
      [...picked].sort((a, b) => a - b),
      picked
    )
    assert.ok(picked.every((index) => index >= 0 && index < total))
    assert.ok(picked.length <= size)
  }
  assert.deepEqual(sampleIndexes(1000, 3, { top: 5 }), [0, 1, 2])
  assert.throws(() => sampleIndexes(10, 0), TypeError)
  assert.throws(() => sampleIndexes(-1, 5), TypeError)
})

test('sampleTraders keeps the row and records its 1-based board position', () => {
  const board = Array.from({ length: 50 }, (_, i) => ({ trader_key: `t${i}`, roi: i }))
  const sample = sampleTraders(board, 6, { top: 2 })
  assert.deepEqual(
    sample.slice(0, 2).map((row) => row.board_position),
    [1, 2]
  )
  for (const row of sample) assert.equal(row.trader_key, `t${row.board_position - 1}`)
})

test('execution order keeps rank 1 first and is a seeded permutation of the rest', () => {
  const sample = Array.from({ length: 10 }, (_, i) => ({ trader_key: `t${i}` }))
  const ordered = executionOrder(sample, 952)
  assert.equal(ordered[0].trader_key, 't0')
  assert.deepEqual(
    ordered.map((row) => row.trader_key).sort(),
    sample.map((row) => row.trader_key).sort()
  )
  assert.deepEqual(executionOrder(sample, 952), ordered)
  assert.notDeepEqual(ordered, sample, 'the tail is not left for last')
  assert.deepEqual(executionOrder([], 1), [])
})

// ── Unit normalisation ──

test('toNumber accepts finite numbers and numeric strings only', () => {
  assert.equal(toNumber(12.5), 12.5)
  assert.equal(toNumber('-3.25'), -3.25)
  assert.equal(toNumber(0), 0)
  for (const junk of [null, undefined, '', '  ', 'abc', NaN, Infinity, {}, []]) {
    assert.equal(toNumber(junk), null)
  }
})

test('drawdown is compared as the size of the loss, whatever its sign', () => {
  assert.equal(drawdownMagnitude(-12.5), 12.5)
  assert.equal(drawdownMagnitude('12.5'), 12.5)
  assert.equal(drawdownMagnitude(null), null)
})

test('both sides normalise to the same field names and percent units', () => {
  assert.deepEqual(
    normalisePublished({ roi: '245.3949', pnl: 112658.92, win_rate: 87.1, max_drawdown: 5.87 }),
    { roi: 245.3949, pnl: 112658.92, win_rate: 87.1, max_drawdown: 5.87 }
  )
  assert.deepEqual(normaliseExchange({ roi: 245.39, pnl: 112700, winRate: 87.1, mdd: -5.87 }), {
    roi: 245.39,
    pnl: 112700,
    win_rate: 87.1,
    max_drawdown: 5.87,
  })
  assert.deepEqual(normaliseExchange(undefined), {
    roi: null,
    pnl: null,
    win_rate: null,
    max_drawdown: null,
  })
})

test('normalisation never rescales: a fraction left by a parser stays a fraction and is caught', () => {
  // The exchange says 0.4521 (fraction) and the parser forgot the ×100.
  const fields = classifyTrader({ roi: 45.21, pnl: 100 }, { roi: 0.4521, pnl: 100 })
  assert.equal(fields.roi.status, 'mismatch')
  assert.equal(fields.roi.kind, 'unit_x100')
  assert.equal(fields.pnl.status, 'match')
})

// ── Classifier ──

test('match: inside 2% relative, or inside the absolute floor near zero', () => {
  assert.equal(classifyField('roi', 100, 101.9).status, 'match')
  assert.equal(classifyField('pnl', 50_000, 50_900).status, 'match')
  assert.equal(
    classifyField('roi', 0.1, -0.3).status,
    'match',
    '0.4pp apart, under the 0.5pp floor'
  )
  assert.equal(classifyField('pnl', 0.4, -0.5).status, 'match')
  assert.equal(classifyField('win_rate', 60, 60.9).status, 'match')
})

test('drift: beyond tolerance but within 25%, or small in absolute terms', () => {
  const drift = classifyField('roi', 100, 110)
  assert.equal(drift.status, 'drift')
  assert.ok(Math.abs(drift.rel - 10 / 110) < 1e-12)
  assert.equal(
    classifyField('pnl', 3, -4).status,
    'drift',
    'a few units around zero is not a sign error'
  )
  assert.equal(classifyField('roi', 2, -2).status, 'drift')
})

test('mismatch: sign is called out', () => {
  const outcome = classifyField('roi', 42, -40)
  assert.equal(outcome.status, 'mismatch')
  assert.equal(outcome.kind, 'sign')
  assert.equal(classifyField('pnl', -5_000, 5_100).kind, 'sign')
})

test('mismatch: a ×100 unit error is called out in both directions', () => {
  assert.equal(classifyField('roi', 4521, 45.21).kind, 'unit_x100')
  assert.equal(classifyField('roi', 45.21, 4521).kind, 'unit_x100')
  assert.equal(classifyField('win_rate', 0.62, 62).status, 'mismatch')
  assert.equal(classifyField('max_drawdown', 1200, 12).kind, 'unit_x100')
  assert.equal(classifyField('roi', 4521, 45.21).status, 'mismatch')
})

test('mismatch: order of magnitude and large gaps are separate kinds', () => {
  assert.equal(classifyField('pnl', 1_000, 15_000).kind, 'magnitude')
  assert.equal(classifyField('pnl', 1_000, 1_000_000).kind, 'magnitude')
  assert.equal(classifyField('roi', 100, 160).kind, 'large_gap')
  assert.equal(classifyField('roi', 0, 80).kind, 'large_gap', 'zero against a real value')
})

test('missing on one side is neither a match nor a mismatch', () => {
  assert.equal(classifyField('roi', null, 5).status, 'missing_ours')
  assert.equal(classifyField('roi', 5, null).status, 'missing_exchange')
  assert.equal(classifyField('roi', null, undefined).status, 'both_missing')
  assert.throws(() => classifyField('sharpe', 1, 1), TypeError)
})

test('a gap the exchange series itself covered is drift, and says why', () => {
  // Our 11973 was read while the exchange's daily points went 12894 → 6270 → 2800.
  const outcome = classifyField('pnl', 11_973, 2_800, { min: 2_800, max: 12_894 })
  assert.equal(outcome.status, 'drift')
  assert.equal(outcome.explained_by, 'exchange_series')
  // Without the series the same pair is a mismatch.
  assert.equal(classifyField('pnl', 11_973, 2_800).status, 'mismatch')
  // A sign flip the series went through (peak 241 → −84) is drift too.
  assert.equal(classifyField('pnl', 265.82, -84.3, { min: -84.3, max: 241.63 }).status, 'drift')
})

test('the series never excuses a value it did not come near', () => {
  const unit = classifyField('roi', 4521, 45.21, { min: 40, max: 50 })
  assert.equal(unit.status, 'mismatch')
  assert.equal(unit.kind, 'unit_x100')
  const sign = classifyField('pnl', -9_000, 9_100, { min: 8_800, max: 9_300 })
  assert.equal(sign.kind, 'sign')
  assert.equal(classifyField('roi', 300, 100, { min: 95, max: 110 }).kind, 'large_gap')
})

test('recentRange covers the lookback and always the two newest points', () => {
  const day = (d, value) => ({ ts: `2026-12-0${d}T00:00:00.000Z`, value })
  const points = [day(1, 10), day(2, 50), day(3, 20), day(4, 25), day(5, 30)]
  assert.deepEqual(recentRange(points, 48), { min: 20, max: 30, points: 3 })
  assert.deepEqual(recentRange(points, 1), { min: 25, max: 30, points: 2 })
  assert.deepEqual(recentRange(points, 24 * 30), { min: 10, max: 50, points: 5 })
  assert.equal(recentRange([], 48), null)
  assert.equal(recentRange(undefined, 48), null)
  assert.equal(recentRange([{ ts: 'nonsense', value: 1 }], 48), null)
  assert.equal(lookbackHoursFor(6), 48)
  assert.equal(lookbackHoursFor(40), 64)
  assert.equal(lookbackHoursFor(null), 48)
})

test('classifyTrader judges all four fields and the verdict is the worse of roi and pnl', () => {
  const fields = classifyTrader(
    { roi: 100, pnl: 5_000, win_rate: 60, max_drawdown: 10 },
    { roi: 100.5, pnl: 5_600, winRate: null, mdd: -10.2 }
  )
  assert.deepEqual(Object.keys(fields), [...FIELDS])
  assert.equal(fields.roi.status, 'match')
  assert.equal(fields.pnl.status, 'drift')
  assert.equal(fields.win_rate.status, 'missing_exchange')
  assert.equal(fields.max_drawdown.status, 'match')
  assert.equal(traderVerdict(fields), 'drift')
  assert.equal(traderVerdict(classifyTrader({ roi: 1 }, { pnl: 1 })), 'missing')
})

test('ageHours is the gap between the published stamp and the exchange read', () => {
  assert.equal(ageHours('2026-12-04T21:00:00Z', '2026-12-05T03:30:00Z'), 6.5)
  assert.equal(ageHours(null, '2026-12-05T03:30:00Z'), null)
})

test('failed exchange reads are named by cause', () => {
  const blocked = Object.assign(new Error('[ingest] blocked upstream (403): https://x'), {
    name: 'BlockedUpstreamError',
    status: 403,
  })
  assert.deepEqual(classifyFetchError(blocked), {
    kind: 'blocked',
    reason: 'HTTP 403 without a browser session',
  })
  assert.equal(
    classifyFetchError(Object.assign(new Error('session.capture'), { name: 'NeedsBrowserError' }))
      .kind,
    'needs_browser'
  )
  assert.equal(
    classifyFetchError(new Error('[bitget] CFD trader abc has no portfolio_id in traders.meta'))
      .kind,
    'needs_routing'
  )
  assert.equal(
    classifyFetchError(new Error('[binance_web3] profile surface not supported')).kind,
    'no_profile'
  )
  assert.equal(
    classifyFetchError(Object.assign(new Error('x'), { name: 'UpstreamGoneError', status: 404 }))
      .kind,
    'not_found'
  )
  assert.equal(
    classifyFetchError(Object.assign(new Error('x'), { name: 'TimeoutError' })).kind,
    'timeout'
  )
  assert.equal(
    classifyFetchError(Object.assign(new Error('x'), { name: 'RequestBudgetError' })).kind,
    'budget'
  )
  assert.equal(classifyFetchError(new Error('[ingest] replay 429 for https://x')).kind, 'blocked')
  assert.equal(classifyFetchError(new Error('unexpected shape')).kind, 'error')
})

// ── Tabulation ──

test('a source × window summary counts traders once and lists the worst first', () => {
  const results = [
    {
      trader_key: 'a',
      board_position: 1,
      age_hours: 6,
      fields: classifyTrader({ roi: 10, pnl: 100 }, { roi: 10, pnl: 100 }),
    },
    {
      trader_key: 'b',
      board_position: 2,
      age_hours: 6,
      fields: classifyTrader({ roi: 10, pnl: 100 }, { roi: 11.5, pnl: 100 }),
    },
    {
      trader_key: 'c',
      board_position: 3,
      age_hours: 6,
      fields: classifyTrader({ roi: 4521, pnl: 100 }, { roi: 45.21, pnl: 100 }),
    },
    {
      trader_key: 'd',
      board_position: 4,
      age_hours: 6,
      fields: classifyTrader({ roi: 50, pnl: 900 }, { roi: -48, pnl: 900 }),
    },
    {
      trader_key: 'e',
      board_position: 5,
      unverified: { kind: 'blocked', reason: 'HTTP 403 without a browser session' },
    },
    {
      trader_key: 'f',
      board_position: 6,
      unverified: { kind: 'budget', reason: 'request budget spent' },
    },
    {
      trader_key: 'g',
      board_position: 7,
      age_hours: 6,
      fields: classifyTrader({}, { roi: 1, pnl: 1 }),
    },
  ]
  const summary = summariseCombo('example', '30d', results)
  assert.equal(summary.sampled, 7)
  assert.equal(summary.compared, 4)
  assert.equal(summary.match, 1)
  assert.equal(summary.drift, 1)
  assert.equal(summary.mismatch, 2)
  assert.equal(summary.missing, 1)
  assert.equal(summary.unverified, 1)
  assert.equal(summary.not_attempted, 1)
  assert.deepEqual(summary.unverified_reasons, { 'HTTP 403 without a browser session': 1 })
  assert.deepEqual(
    {
      compared: summary.fields.roi.compared,
      match: summary.fields.roi.match,
      missing_ours: summary.fields.roi.missing_ours,
    },
    { compared: 4, match: 1, missing_ours: 1 }
  )
  assert.equal(summary.fields.pnl.match, 4)
  assert.deepEqual(
    summary.worst.map((row) => [row.trader_key, row.kind]),
    [
      ['d', 'sign'],
      ['c', 'unit_x100'],
      ['b', null],
    ]
  )

  const markdown = renderMarkdown([summary])
  assert.match(
    markdown,
    /\| example \| 30d \| 7 \| 4 \| 1 \| 1 \| 2 \| 1 \| 1 \| 1 \| 25\.0% \| 100\.0% \|/
  )
  assert.match(markdown, /`d`.*\*\*符号相反\*\*/)
  assert.match(markdown, /`c`.*\*\*单位差 100 倍\*\*/)
  assert.match(markdown, /HTTP 403 without a browser session/)
})

test('every catalog platform is unique and names an adapter', () => {
  const platforms = PLATFORM_CATALOG.map((entry) => entry.platform)
  assert.equal(new Set(platforms).size, platforms.length)
  for (const entry of PLATFORM_CATALOG) {
    assert.ok(entry.adapter && entry.slug && entry.productType, entry.platform)
  }
  const byPlatform = Object.fromEntries(
    PLATFORM_CATALOG.map((entry) => [entry.platform, entry.slug])
  )
  assert.equal(byPlatform.gateio, 'gate_futures')
  assert.equal(byPlatform.bybit, 'bybit_copytrade')
  assert.equal(byPlatform.blofin, 'blofin_futures')
})
