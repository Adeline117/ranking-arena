import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOARD_SOURCE_GAP_MS,
  BOARD_TIMING_MAX_AGE_MINUTES,
  PLATFORM_CATALOG,
  WINDOWS,
  ageHours,
  ageMinutes,
  publishedRowTime,
  derivedPeriodsByPlatform,
  alignBoards,
  boardCaptureFacts,
  boardMembership,
  boardReadComplete,
  boardReadToEnd,
  boardRequestGapMs,
  boardRowStats,
  boardWindowSupported,
  classifyBoardTrader,
  classifyTrader,
  renderMarkdown,
  summariseCombo,
} from './accuracy-spot-check-core.mjs'

const published = (trader_key, roi, pnl) => ({ trader_key, roi, pnl, updated_at: null })
const exchange = (exchangeTraderId, headlineRoi, headlinePnl, extra = {}) => ({
  exchangeTraderId,
  headlineRoi,
  headlinePnl,
  headlineWinRate: null,
  ...extra,
})

// ── Catalog ──

test('board mode is offered only for replayable boards, in their native windows', () => {
  const windows = Object.fromEntries(
    PLATFORM_CATALOG.filter((entry) => entry.boardWindows).map((entry) => [
      entry.platform,
      entry.boardWindows,
    ])
  )
  assert.deepEqual(windows, {
    binance_web3: ['7d', '30d', '90d'],
    bitget_futures: ['7d', '30d', '90d'],
    bitget_spot: ['7d', '30d', '90d'],
    bitget_cfd: ['7d', '30d', '90d'],
    htx_futures: ['90d'],
    htx_spot: ['90d'],
    kucoin: ['30d'],
    mexc: ['7d'],
  })
  for (const list of Object.values(windows)) {
    for (const window of list) assert.ok(WINDOWS.includes(window), window)
  }
  const entry = (platform) => PLATFORM_CATALOG.find((e) => e.platform === platform)
  assert.equal(boardWindowSupported(entry('kucoin'), '30d'), true)
  assert.equal(boardWindowSupported(entry('kucoin'), '7d'), false)
  // lbank and phemex read their board from a real page (session.capture).
  assert.equal(boardWindowSupported(entry('lbank'), '30d'), false)
  assert.equal(boardWindowSupported(entry('phemex'), '30d'), false)
  assert.equal(boardWindowSupported(undefined, '30d'), false)
})

test("board requests keep the source's own pace, never less than the tool floor", () => {
  assert.equal(BOARD_SOURCE_GAP_MS, 2500)
  for (const entry of PLATFORM_CATALOG.filter((e) => e.boardWindows)) {
    assert.equal(entry.boardGapMs, 2500, entry.platform)
    assert.equal(boardRequestGapMs(entry, 1100), 2500, entry.platform)
  }
  assert.equal(boardRequestGapMs({ boardGapMs: 500 }, 1100), 1100)
  assert.equal(boardRequestGapMs({ boardGapMs: 2500 }, 4000), 4000)
  assert.equal(boardRequestGapMs({}, 1100), 1100)
  assert.equal(boardRequestGapMs(undefined, 1100), 1100)
})

// ── Alignment ──

test('boards are joined on the trader id and members of one board only are counted apart', () => {
  const ours = [published('a', 10, 100), published('b', 20, 200), published('gone', 5, 50)]
  const theirs = [exchange('b', 20, 200), exchange('new', 1, 1), exchange('a', 10, 100)]
  const alignment = alignBoards(ours, theirs)
  assert.deepEqual(
    alignment.pairs.map((pair) => [
      pair.published.trader_key,
      pair.published.board_position,
      pair.exchange.exchangeTraderId,
    ]),
    [
      ['a', 1, 'a'],
      ['b', 2, 'b'],
    ]
  )
  assert.deepEqual(alignment.onlyPublished, ['gone'])
  assert.deepEqual(alignment.onlyExchange, ['new'])
  assert.equal(alignment.publishedTraders, 3)
  assert.equal(alignment.exchangeTraders, 3)
  assert.equal(alignment.exchangeDuplicates, 0)
})

test('ids are compared as exact strings: no case folding, numbers match their string form', () => {
  const alignment = alignBoards(
    [published('0xAbC', 1, 1), published('42', 2, 2)],
    [exchange('0xabc', 1, 1), exchange(42, 2, 2)]
  )
  assert.deepEqual(
    alignment.pairs.map((pair) => pair.published.trader_key),
    ['42']
  )
  assert.deepEqual(alignment.onlyPublished, ['0xAbC'])
  assert.deepEqual(alignment.onlyExchange, ['0xabc'])
})

test('a repeated id keeps its first row; rows without an id are ignored', () => {
  const alignment = alignBoards(
    [published('a', 10, 100), published('a', 99, 999), published('', 1, 1)],
    [exchange('a', 10, 100), exchange('a', -5, -5), exchange('', 3, 3), exchange(null, 3, 3)]
  )
  assert.equal(alignment.pairs.length, 1)
  assert.equal(alignment.pairs[0].published.roi, 10)
  assert.equal(alignment.pairs[0].exchange.headlineRoi, 10)
  assert.equal(alignment.exchangeDuplicates, 1)
  assert.equal(alignment.publishedTraders, 1)
  assert.equal(alignment.exchangeTraders, 1)
})

test('empty boards align to nothing', () => {
  const alignment = alignBoards([], [])
  assert.deepEqual(alignment.pairs, [])
  assert.deepEqual(alignment.onlyPublished, [])
  assert.deepEqual(alignment.onlyExchange, [])
})

// ── Row → comparison units ──

test('a board row is judged by the same rules and tolerances as a profile block', () => {
  const row = exchange('a', 245.39, 112700, { headlineWinRate: 87.1, headlineMdd: -5.87 })
  assert.deepEqual(boardRowStats(row), { roi: 245.39, pnl: 112700, winRate: 87.1, mdd: -5.87 })
  const fields = classifyTrader(
    { roi: 245.4, pnl: 112700, win_rate: 87.1, max_drawdown: 5.87 },
    boardRowStats(row)
  )
  assert.deepEqual(
    Object.values(fields).map((field) => field.status),
    ['match', 'match', 'match', 'match']
  )
  // A ×100 unit error on the board side is still a mismatch, not rescaled.
  assert.equal(
    classifyTrader({ roi: 45.21, pnl: 1 }, boardRowStats(exchange('a', 0.4521, 1))).roi.kind,
    'unit_x100'
  )
  // No exchange series in board mode: a large gap is never "explained".
  const gap = classifyTrader({ roi: 100, pnl: 1 }, boardRowStats(exchange('a', 20, 1))).roi
  assert.equal(gap.status, 'mismatch')
  assert.equal(gap.explained_by, undefined)
})

test('columns the board does not carry are missing on the exchange side, not zero', () => {
  assert.deepEqual(boardRowStats({ exchangeTraderId: 'a' }), {
    roi: null,
    pnl: null,
    winRate: null,
    mdd: null,
  })
  const fields = classifyTrader(
    { roi: 1, pnl: 1, win_rate: 50 },
    boardRowStats(exchange('a', 1, 1))
  )
  assert.equal(fields.win_rate.status, 'missing_exchange')
  assert.equal(fields.max_drawdown.status, 'both_missing')
})

// ── Time gap ──

test('the board-mode age limit is 30 minutes', () => {
  assert.equal(BOARD_TIMING_MAX_AGE_MINUTES, 30)
})

test('a large gap on a published row older than the limit is undetermined, not a mismatch', () => {
  // htx_futures 90D, 2026-12-15: positions closed after our read flipped the sign.
  const ours = { roi: -5.13, pnl: -239.9, win_rate: 60 }
  const theirs = exchange('a', 5.82, 272.37, { headlineWinRate: 61 })
  const old = classifyBoardTrader(ours, theirs, 144)
  assert.equal(old.roi.status, 'timing_undetermined')
  assert.equal(old.roi.gap_kind, 'sign')
  assert.equal(old.roi.kind, undefined)
  assert.equal(old.pnl.status, 'timing_undetermined')
  assert.equal(old.win_rate.status, 'match')
  // large_gap and magnitude are excused the same way.
  assert.equal(
    classifyBoardTrader({ roi: 100, pnl: 1 }, exchange('a', 20, 1), 36).roi.gap_kind,
    'large_gap'
  )
  assert.equal(
    classifyBoardTrader({ roi: 99.32, pnl: 1 }, exchange('a', 5.26, 1), 156).roi.gap_kind,
    'magnitude'
  )
})

test('within the age limit the profile-mode rules apply unchanged', () => {
  const ours = { roi: -5.13, pnl: -239.9 }
  const theirs = exchange('a', 5.82, 272.37)
  for (const age of [0, 15, 30]) {
    const fresh = classifyBoardTrader(ours, theirs, age)
    assert.deepEqual(fresh, classifyTrader(ours, boardRowStats(theirs)), String(age))
    assert.equal(fresh.roi.status, 'mismatch')
    assert.equal(fresh.roi.kind, 'sign')
  }
  // Just past the limit.
  assert.equal(classifyBoardTrader(ours, theirs, 30.02).roi.status, 'timing_undetermined')
})

test('the age limit is compared on exact minutes, not on the rounded hours shown', () => {
  const ours = { roi: -5.13, pnl: -239.9 }
  const theirs = exchange('a', 5.82, 272.37)
  const read = '2026-12-15T10:00:00.000Z'
  const at = (updated) => classifyBoardTrader(ours, theirs, ageMinutes(updated, read)).roi.status
  // 30 minutes exactly: within the limit, judged.
  assert.equal(ageMinutes('2026-12-15T09:30:00.000Z', read), 30)
  assert.equal(at('2026-12-15T09:30:00.000Z'), 'mismatch')
  // 30 minutes and 1 second: past it.
  assert.equal(at('2026-12-15T09:29:59.000Z'), 'timing_undetermined')
  // 32 minutes shows as 0.5 h; the rounded figure must not decide.
  assert.equal(ageHours('2026-12-15T09:28:00.000Z', read), 0.5)
  assert.equal(at('2026-12-15T09:28:00.000Z'), 'timing_undetermined')
  // 27 minutes shows as 0.5 h too (rounded up) and is within the limit.
  assert.equal(ageHours('2026-12-15T09:33:00.000Z', read), 0.5)
  assert.equal(at('2026-12-15T09:33:00.000Z'), 'mismatch')
  assert.equal(ageMinutes(null, read), null)
  assert.equal(at(null), 'timing_undetermined')
})

test('an unknown age cannot be shown to be within the limit', () => {
  const fields = classifyBoardTrader({ roi: 100, pnl: 1 }, exchange('a', 20, 1), null)
  assert.equal(fields.roi.status, 'timing_undetermined')
})

test('a ×100 unit error is never excused by age; match and drift are never changed', () => {
  const unit = classifyBoardTrader({ roi: 45.21, pnl: 1 }, exchange('a', 0.4521, 1), 720)
  assert.equal(unit.roi.status, 'mismatch')
  assert.equal(unit.roi.kind, 'unit_x100')
  const drift = classifyBoardTrader({ roi: 10, pnl: 100 }, exchange('a', 11.5, 100), 720)
  assert.equal(drift.roi.status, 'drift')
  assert.equal(drift.pnl.status, 'match')
})

test('profile mode is untouched: an old profile gap is still a mismatch', () => {
  const fields = classifyTrader({ roi: -5.13, pnl: -239.9 }, { roi: 5.82, pnl: 272.37 })
  assert.equal(fields.roi.status, 'mismatch')
  const summary = summariseCombo('p', '30d', [
    { trader_key: 'a', board_position: 1, age_hours: 5, fields },
  ])
  assert.equal(summary.mismatch, 1)
  assert.equal('timing_undetermined' in summary, false)
  assert.equal('timing_undetermined' in summary.fields.roi, false)
})

test('undetermined gaps are counted apart: not compared, not match, not mismatch', () => {
  const row = (key, ours, theirs, age) => ({
    trader_key: key,
    board_position: 1,
    age_hours: age,
    fields: classifyBoardTrader(ours, theirs, age * 60),
  })
  const summary = summariseCombo(
    'boardsrc',
    '90d',
    [
      row('ok', { roi: 10, pnl: 100 }, exchange('ok', 10, 100), 2),
      row(
        'late',
        { roi: -5, pnl: -240, win_rate: 10, max_drawdown: 5 },
        exchange('late', 6, 272, { headlineWinRate: 80, headlineMdd: 60 }),
        2
      ),
      row('fresh', { roi: -5, pnl: -240 }, exchange('fresh', 6, 272), 0.2),
      row('unit', { roi: 45.21, pnl: 100 }, exchange('unit', 0.4521, 100), 2),
    ],
    { mode: 'board', board: null }
  )
  assert.equal(summary.sampled, 4)
  assert.equal(summary.compared, 3)
  assert.equal(summary.match, 1)
  assert.equal(summary.mismatch, 2)
  assert.equal(summary.timing_undetermined, 1)
  assert.deepEqual(
    {
      compared: summary.fields.roi.compared,
      match: summary.fields.roi.match,
      mismatch: summary.fields.roi.mismatch,
      timing: summary.fields.roi.timing_undetermined,
    },
    { compared: 3, match: 1, mismatch: 2, timing: 1 }
  )
  const markdown = renderMarkdown([summary])
  assert.match(
    markdown,
    /\| boardsrc \| 90d \| — \| 3 \| 1 \| 0 \| 2 \| 1 \| 0 \| 0 \| 0 \| 1 \/ 0 \/ 2 \/ 1 \|/
  )
  assert.match(markdown, /`late`.*时间差未判定（\*\*符号相反\*\*）/)
  assert.match(markdown, /`fresh`.*不一致：\*\*符号相反\*\*/)
  // Win rate and drawdown gaps set aside show in the other-fields table too.
  assert.equal(summary.fields.win_rate.timing_undetermined, 1)
  assert.equal(summary.fields.max_drawdown.timing_undetermined, 1)
  const rest = markdown.slice(markdown.indexOf('### 其余字段'))
  assert.match(rest, /\| 胜率 时间差未判定 \| 最大回撤 时间差未判定 \|/)
  assert.match(
    rest,
    /\| boardsrc \| 90d \| 整榜 \| 0 \/ 0 \/ 0 \/ 0 \| 0 \/ 0 \/ 0 \/ 0 \| 1 \| 1 \|/
  )
  // Mismatches are listed before undetermined gaps.
  assert.ok(markdown.indexOf('`fresh`') < markdown.indexOf('`late`'))
})

// ── Membership and mode marking ──

test('only natural capture endings count as a board read to its end', () => {
  for (const reason of ['reported_population_reached', 'reported_page_count_reached', 'short_page'])
    assert.equal(boardReadToEnd(reason), true, reason)
  for (const reason of ['caller_limit', 'safety_limit', 'upstream_error', 'unknown', undefined])
    assert.equal(boardReadToEnd(reason), false, String(reason))
})

test('an empty or short page short of the reported total is not a board read whole', () => {
  // Reviewer's case: 5,416 reported, two pages of 30, then an empty page.
  const throttled = boardReadComplete({
    terminationReason: 'empty_page',
    sourceRows: 60,
    reportedTotal: 5416,
  })
  assert.equal(throttled.complete, false)
  assert.match(throttled.reason, /empty_page after 60 rows.*reports 5416/)
  assert.equal(
    boardReadComplete({ terminationReason: 'short_page', sourceRows: 60, reportedTotal: 5416 })
      .complete,
    false
  )
  // The membership that follows: 840 unread published traders are unknown, not "only published".
  const ours = Array.from({ length: 900 }, (_, i) => published(`t${i}`, 1, 1))
  const theirs = Array.from({ length: 60 }, (_, i) => exchange(`t${i}`, 1, 1))
  const membership = boardMembership(alignBoards(ours, theirs), {
    exchangeComplete: throttled.complete,
    publishedComplete: true,
    terminationReason: 'empty_page',
    stopReason: throttled.reason,
  })
  assert.equal(membership.on_both, 60)
  assert.equal(membership.only_published, null)
  assert.equal(membership.exchange_complete, false)
})

test('a natural ending that reaches the reported total, or has none to contradict, is whole', () => {
  assert.deepEqual(
    boardReadComplete({ terminationReason: 'empty_page', sourceRows: 5416, reportedTotal: 5416 }),
    { complete: true, reason: null }
  )
  // Rows read twice while the board moved still reach the total.
  assert.equal(
    boardReadComplete({ terminationReason: 'short_page', sourceRows: 107, reportedTotal: 105 })
      .complete,
    true
  )
  // binance_web3 reports a page count, not a row total.
  assert.equal(
    boardReadComplete({
      terminationReason: 'reported_page_count_reached',
      sourceRows: 480,
      pagesRead: 20,
      reportedPageCount: 20,
    }).complete,
    true
  )
  assert.equal(
    boardReadComplete({ terminationReason: 'empty_page', pagesRead: 3, reportedPageCount: 20 })
      .complete,
    false
  )
  // An explicit cursor exhaustion needs no total.
  assert.equal(boardReadComplete({ terminationReason: 'cursor_exhausted' }).complete, true)
  assert.equal(
    boardReadComplete({ terminationReason: 'empty_page', sourceRows: null, reportedTotal: 10 })
      .complete,
    false
  )
})

test('a natural ending with no total or page count to check it against is unknown, not whole', () => {
  for (const reason of ['empty_page', 'short_page', 'reported_page_count_reached']) {
    const read = boardReadComplete({ terminationReason: reason, sourceRows: 60, pagesRead: 3 })
    assert.equal(read.complete, null, reason)
    assert.match(read.reason, /no total to check/)
  }
  const membership = boardMembership(alignBoards([published('a', 1, 1)], [exchange('a', 1, 1)]), {
    exchangeComplete: null,
    publishedComplete: true,
    stopReason: 'no total',
  })
  assert.equal(membership.exchange_complete, null)
  assert.equal(membership.only_published, null)
  const markdown = renderMarkdown([
    summariseCombo('boardsrc', '7d', [], { mode: 'board', board: membership }),
  ])
  assert.match(
    markdown,
    /\| boardsrc \| 7d \| 1 \| 1 \| 1 \| 未知（未读完） \| 0 \| 未知（no total） \| 是 \|/
  )
})

test('capture facts: the row total is read from the drift block when the per-page report is cleared', () => {
  const page = (rows, population, payload = {}) => ({
    httpStatus: 200,
    sourceRowCount: rows,
    rawPage: { payload },
    sourceReports: {
      population:
        population === null ? { state: 'not_reported' } : { state: 'reported', value: population },
      page_count: { state: 'not_reported' },
    },
  })
  // Total mode: per-page report.
  assert.deepEqual(
    boardCaptureFacts({
      terminationReason: 'short_page',
      sourcePages: [page(100, 105), page(5, 105)],
    }),
    {
      terminationReason: 'short_page',
      sourceRows: 105,
      pagesRead: 2,
      reportedTotal: 105,
      reportedPageCount: null,
    }
  )
  // reported_total_drift: per-page report cleared, total kept in completeness.
  const drift = boardCaptureFacts({
    terminationReason: 'empty_page',
    sourcePages: [page(30, null), page(30, null), page(0, null)],
    completeness: {
      declaration: { end_signal: { kind: 'short_page' } },
      board_version: {
        kind: 'reported_total_drift',
        reported_totals: { min: 5416, max: 5416, last: 5416 },
      },
    },
  })
  assert.equal(drift.reportedTotal, 5416)
  assert.equal(drift.sourceRows, 60)
  assert.equal(boardReadComplete(drift).complete, false)
  // Declared page-count end signal: read from the last answered page.
  const paged = boardCaptureFacts({
    terminationReason: 'reported_page_count_reached',
    sourcePages: [page(25, null), page(23, null, { data: { pages: 2 } })],
    completeness: {
      declaration: { end_signal: { kind: 'page_count', path: ['data', 'pages'] } },
      board_version: { kind: 'first_page_reread', reread: null },
    },
  })
  assert.equal(paged.reportedPageCount, 2)
  assert.equal(boardReadComplete(paged).complete, true)
  // A refused page is not an answered page; no totals anywhere: unknown.
  const bare = boardCaptureFacts({
    terminationReason: 'empty_page',
    sourcePages: [page(30, null), { ...page(0, null), httpStatus: 403 }],
  })
  assert.equal(bare.pagesRead, 1)
  assert.equal(boardReadComplete(bare).complete, null)
  assert.equal(boardCaptureFacts(undefined).sourceRows, 0)
})

test('a capped, failed or degenerate capture is never whole, whatever it read', () => {
  for (const reason of ['caller_limit', 'safety_limit', 'upstream_error', 'degenerate_page', null])
    assert.equal(
      boardReadComplete({ terminationReason: reason, sourceRows: 10, reportedTotal: 10 }).complete,
      false,
      String(reason)
    )
  assert.equal(boardReadComplete().complete, false)
})

test('bitget_futures is marked partial: its finished read covers only non-zero rows', () => {
  const entry = PLATFORM_CATALOG.find((e) => e.platform === 'bitget_futures')
  assert.ok(entry.boardPartial)
  const read = boardReadComplete({
    terminationReason: 'cursor_exhausted',
    sourceRows: 3000,
    partialCoverage: entry.boardPartial,
  })
  assert.deepEqual(read, { complete: false, reason: entry.boardPartial })
  assert.deepEqual(
    PLATFORM_CATALOG.filter((e) => e.boardPartial).map((e) => e.platform),
    ['bitget_futures']
  )
})

test('the membership block counts each side and says whether each board was read whole', () => {
  const alignment = alignBoards(
    [published('a', 1, 1), published('b', 1, 1), published('c', 1, 1)],
    [exchange('a', 1, 1), exchange('z', 1, 1), exchange('a', 1, 1)]
  )
  assert.deepEqual(
    boardMembership(alignment, {
      exchangeComplete: true,
      publishedComplete: true,
      terminationReason: 'short_page',
    }),
    {
      published_traders: 3,
      exchange_traders: 2,
      on_both: 1,
      only_published: 2,
      only_exchange: 1,
      exchange_duplicate_rows: 1,
      exchange_complete: true,
      published_complete: true,
      exchange_termination: 'short_page',
      exchange_stop_reason: null,
    }
  )
})

test('a side that was not read whole makes the other side\'s "only" count unknown', () => {
  const alignment = alignBoards(
    [published('a', 1, 1), published('b', 1, 1), published('c', 1, 1)],
    [exchange('a', 1, 1), exchange('z', 1, 1)]
  )
  const state = { terminationReason: 'caller_limit', stopReason: 'page cap reached' }
  // Exchange board capped: b and c may just be unread, so "only published" is unknown.
  const capped = boardMembership(alignment, {
    ...state,
    exchangeComplete: false,
    publishedComplete: true,
  })
  assert.equal(capped.only_published, null)
  assert.equal(capped.only_exchange, 1)
  // Published board cut by --depth: z may just be below the cut.
  const cut = boardMembership(alignment, {
    ...state,
    exchangeComplete: true,
    publishedComplete: false,
  })
  assert.equal(cut.only_published, 2)
  assert.equal(cut.only_exchange, null)
})

test('an exchange board with no row read does not turn the published board into "only published"', () => {
  const membership = boardMembership(
    alignBoards([published('a', 1, 1), published('b', 1, 1)], []),
    { exchangeComplete: false, publishedComplete: true, stopReason: 'HTTP 403' }
  )
  assert.equal(membership.published_traders, 2)
  assert.equal(membership.exchange_traders, 0)
  assert.equal(membership.on_both, 0)
  assert.equal(membership.only_published, null)
  assert.equal(membership.only_exchange, 0)
})

function boardSummary() {
  const alignment = alignBoards(
    [published('a', 10, 100), published('b', 10, 100), published('gone', 1, 1)],
    [exchange('a', 10, 100), exchange('b', 14, 100), exchange('new', 1, 1)]
  )
  const results = alignment.pairs.map((pair) => ({
    trader_key: pair.published.trader_key,
    board_position: pair.published.board_position,
    age_hours: 3,
    fields: classifyTrader(pair.published, boardRowStats(pair.exchange)),
  }))
  return summariseCombo('boardsrc', '30d', results, {
    mode: 'board',
    board: boardMembership(alignment, {
      exchangeComplete: true,
      publishedComplete: true,
      terminationReason: 'short_page',
    }),
  })
}

test('every summary names its mode; profile is the default and carries no board block', () => {
  const profile = summariseCombo('profilesrc', '30d', [])
  assert.equal(profile.mode, 'profile')
  assert.equal('board' in profile, false)

  const board = boardSummary()
  assert.equal(board.mode, 'board')
  assert.equal(board.sampled, 2)
  assert.equal(board.compared, 2)
  assert.equal(board.match, 1)
  assert.equal(board.drift, 1)
  assert.equal(board.board.only_published, 1)
  assert.equal(board.board.only_exchange, 1)
  assert.equal(board.fields.roi.drift_explained_by_series, 0)

  assert.throws(() => summariseCombo('x', '30d', [], { mode: 'whole' }), /unknown mode/)
})

test('markdown keeps the two modes in separate tables', () => {
  const profile = summariseCombo('profilesrc', '30d', [
    {
      trader_key: 'p',
      board_position: 1,
      age_hours: 1,
      fields: classifyTrader({ roi: 10, pnl: 100 }, { roi: 10, pnl: 100 }),
    },
  ])
  const markdown = renderMarkdown([profile, boardSummary()])
  const profileAt = markdown.indexOf('### 逐人详情比对')
  const boardAt = markdown.indexOf('### 整榜比对')
  const restAt = markdown.indexOf('### 其余字段')
  assert.ok(profileAt >= 0 && boardAt > profileAt && restAt > boardAt)
  const profileSection = markdown.slice(profileAt, boardAt)
  const boardSection = markdown.slice(boardAt, restAt)
  assert.match(profileSection, /\| profilesrc \| 30d \| 1 \| 1 \| 1 \| 0 \| 0 \|/)
  assert.doesNotMatch(profileSection, /boardsrc/)
  assert.doesNotMatch(boardSection, /profilesrc/)
  // Membership row: published 3, exchange 3, both 2, only ours 1, only theirs 1.
  assert.match(boardSection, /\| boardsrc \| 30d \| 3 \| 3 \| 2 \| 1 \| 1 \| 是 \| 是 \|/)
  assert.match(boardSection, /\| boardsrc \| 30d \| 2 \| 2 \| 1 \| 1 \| 0 \|/)
  assert.match(boardSection, /不与逐人详情模式的合并/)
  assert.doesNotMatch(markdown, /合计/)
})

test('tables that hold rows of both modes name the mode on every row', () => {
  const profile = summariseCombo('profilesrc', '30d', [
    {
      trader_key: 'p',
      board_position: 1,
      age_hours: 1,
      fields: classifyTrader(
        { roi: 10, pnl: 100, win_rate: 50 },
        { roi: 14, pnl: 100, winRate: 50 }
      ),
    },
    { trader_key: 'q', board_position: 2, unverified: { kind: 'blocked', reason: 'HTTP 403' } },
  ])
  const board = boardSummary()
  board.unverified_reasons = { 'exchange board is not ranked over 30d': 3 }
  const markdown = renderMarkdown([profile, board])
  const rest = markdown.slice(markdown.indexOf('### 其余字段'))
  assert.match(rest, /\| 来源 \| 周期 \| 模式 \| 胜率/)
  assert.match(
    rest,
    /\| profilesrc \| 30d \| 逐人详情 \| 1 \/ 1 \/ 0 \/ 0 \| 0 \/ 0 \/ 0 \/ 0 \| — \| — \|/
  )
  assert.match(rest, /\| boardsrc \| 30d \| 整榜 \| 0 \/ 0 \/ 0 \/ 0 \|/)
  assert.match(rest, /\| 来源 \| 周期 \| 模式 \| 交易员 \|/)
  assert.match(rest, /\| profilesrc \| 30d \| 逐人详情 \| `p` \|/)
  assert.match(rest, /\| boardsrc \| 30d \| 整榜 \| `b` \|/)
  assert.match(rest, /\| 来源 \| 周期 \| 模式 \| 条数 \| 原因 \|/)
  assert.match(rest, /\| profilesrc \| 30d \| 逐人详情 \| 1 \| HTTP 403 \|/)
  assert.match(rest, /\| boardsrc \| 30d \| 整榜 \| 3 \| exchange board is not ranked over 30d \|/)
  // Every data row of the three tables carries a mode.
  for (const line of rest.split('\n')) {
    if (/^\| (profilesrc|boardsrc) /.test(line)) assert.match(line, /\| (逐人详情|整榜) \|/, line)
  }
})

test('a board that was not read whole says so, and its "only" columns read unknown', () => {
  const summary = summariseCombo('boardsrc', '7d', [], {
    mode: 'board',
    board: boardMembership(alignBoards([published('a', 1, 1)], []), {
      exchangeComplete: false,
      publishedComplete: false,
      terminationReason: 'caller_limit',
      stopReason: 'page cap reached',
    }),
  })
  assert.equal(summary.board.only_published, null)
  assert.equal(summary.board.only_exchange, null)
  const markdown = renderMarkdown([summary])
  assert.match(
    markdown,
    /\| boardsrc \| 7d \| 1 \| 0 \| 0 \| 未知（未读完） \| 未知（未读完） \| 否（page cap reached） \| 否 \|/
  )
  assert.doesNotMatch(markdown, /只在一边榜上的人数单列，是榜单成员变动/)
})

test('a run with board-mode sources only has no empty profile table', () => {
  const markdown = renderMarkdown([boardSummary()])
  assert.ok(markdown.startsWith('### 整榜比对'))
  assert.doesNotMatch(markdown, /逐人详情比对/)
})

test('without a board-mode source the markdown is unchanged: no mode headings', () => {
  const markdown = renderMarkdown([summariseCombo('profilesrc', '30d', [])])
  assert.doesNotMatch(markdown, /逐人详情比对|整榜比对/)
  assert.doesNotMatch(markdown, /模式/)
  assert.ok(markdown.startsWith('| 来源 | 周期 | 抽样 |'))
})

test('the age of a published row is taken from its own data time when it has one (#1199)', () => {
  const read = '2026-12-15T10:00:00.000Z'
  const board = '2026-12-15T07:03:21.549Z'
  // A derived-board row: the board watermark says 3 h, the data is 26 h old.
  const derived = { updated_at: board, data_as_of: '2026-12-14T08:00:00.000Z' }
  assert.deepEqual(publishedRowTime(derived, null, true), {
    at: '2026-12-14T08:00:00.000Z',
    basis: 'row',
  })
  assert.equal(ageHours(publishedRowTime(derived, null, true).at, read), 26)
  // No own time yet, or an unreadable one: the source watermark, and it says so.
  assert.deepEqual(publishedRowTime({ updated_at: board }, null, true), {
    at: board,
    basis: 'source',
  })
  assert.deepEqual(publishedRowTime({ updated_at: board, data_as_of: null }, null, true), {
    at: board,
    basis: 'source',
  })
  assert.deepEqual(publishedRowTime({ updated_at: board, data_as_of: 'not a time' }, null, true), {
    at: board,
    basis: 'source',
  })
  assert.deepEqual(publishedRowTime({}, null, true), { at: null, basis: 'unknown' })
  assert.equal(ageHours(publishedRowTime({}, null, true).at, read), null)
})

test('a data time later than the watermark or the read, or not a full instant, is not used (review of #1281)', () => {
  const read = '2026-12-15T10:00:00.000Z'
  const board = '2026-12-15T07:00:00.000Z'
  const source = { at: board, basis: 'source' }
  assert.deepEqual(
    publishedRowTime({ updated_at: board, data_as_of: '2026-12-15T11:00:00.000Z' }, read, true),
    source
  )
  assert.deepEqual(
    publishedRowTime({ updated_at: board, data_as_of: '2026-12-15T08:00:00.000Z' }, read, true),
    source
  )
  assert.deepEqual(publishedRowTime({ updated_at: board, data_as_of: '2026' }, read, true), source)
  assert.deepEqual(
    publishedRowTime({ updated_at: board, data_as_of: '2026-12-14' }, read, true),
    source
  )
  // Equal to the watermark (a native-board row) is fine.
  assert.deepEqual(publishedRowTime({ updated_at: board, data_as_of: board }, read, true), {
    at: board,
    basis: 'row',
  })
  // No watermark: still bounded by the read.
  assert.deepEqual(publishedRowTime({ data_as_of: '2026-12-15T10:30:00.000Z' }, read, true), {
    at: null,
    basis: 'unknown',
  })
})

test('the summary counts the age basis and marks watermark ages as lower bounds only when mixed', () => {
  const field = (status) => ({ roi: { status, ours: 1, exchange: 2, rel: 0.5, kind: 'large_gap' } })
  const fields = (status) => ({
    ...field(status),
    pnl: { status: 'match' },
    win_rate: { status: 'both_missing' },
    max_drawdown: { status: 'both_missing' },
  })
  const mixed = summariseCombo('mexc', '30d', [
    {
      trader_key: 'a',
      board_position: 1,
      age_hours: 26,
      age_basis: 'row',
      fields: fields('drift'),
    },
    {
      trader_key: 'b',
      board_position: 2,
      age_hours: 3,
      age_basis: 'source',
      fields: fields('drift'),
    },
  ])
  assert.deepEqual(mixed.age_basis, { row: 1, source: 1, unknown: 0 })
  const md = renderMarkdown([mixed])
  assert.match(md, /\| ≥3 \|/)
  assert.match(md, /\| 26 \|/)
  const plain = summariseCombo('mexc', '30d', [
    {
      trader_key: 'b',
      board_position: 2,
      age_hours: 3,
      age_basis: 'source',
      fields: fields('drift'),
    },
  ])
  assert.doesNotMatch(renderMarkdown([plain]), /≥/)
  // Mixed across the table: a watermark-only summary next to a row-time one.
  const other = summariseCombo('okx_futures', '7d', [
    {
      trader_key: 'c',
      board_position: 1,
      age_hours: 26,
      age_basis: 'row',
      fields: fields('drift'),
    },
  ])
  assert.match(renderMarkdown([plain, other]), /\| ≥3 \|/)
})

test('on a native period the board watermark dates the row, whatever its data_as_of (#1199)', () => {
  const board = '2026-12-16T01:12:00.000Z'
  const row = { updated_at: board, data_as_of: '2026-12-15T10:30:00.000Z' }
  assert.deepEqual(publishedRowTime(row, '2026-12-16T03:00:00.000Z', false), {
    at: board,
    basis: 'source',
  })
  assert.deepEqual(publishedRowTime(row, '2026-12-16T03:00:00.000Z', null), {
    at: board,
    basis: 'source',
  })
  assert.deepEqual(publishedRowTime(row, '2026-12-16T03:00:00.000Z', true), {
    at: '2026-12-15T10:30:00.000Z',
    basis: 'row',
  })
})

test('derived periods are read from the public capabilities by public name', () => {
  const map = derivedPeriodsByPlatform({
    mexc_futures: {
      publicSource: 'mexc',
      timeframes: { 7: 'native', 30: 'derived', 90: 'derived' },
    },
    btcc_futures: {
      publicSource: 'btcc',
      timeframes: { 7: 'derived', 30: 'native', 90: 'derived' },
    },
    blofin_futures: {
      publicSource: 'blofin',
      timeframes: { 7: 'native', 30: 'native', 90: 'native' },
    },
    unknown_slug: { publicSource: null, timeframes: { 7: 'derived' } },
    a_bot: { publicSource: 'bots', timeframes: { 7: 'native' } },
    b_bot: { publicSource: 'bots', timeframes: { 7: 'derived' } },
  })
  assert.deepEqual([...map.get('mexc')].sort(), ['30', '90'])
  assert.deepEqual([...map.get('btcc')].sort(), ['7', '90'])
  assert.equal(map.has('blofin'), false)
  assert.deepEqual([...map.get('bots')], ['7'])
  assert.equal(map.size, 3)
  assert.equal(derivedPeriodsByPlatform({}).size, 0)
  assert.equal(derivedPeriodsByPlatform(null).size, 0)
})
